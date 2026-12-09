// 릴레이 명령 ack — Pi 가 실행 결과(실제 상태)를 보고합니다.
//
// acked: ESP32 상태 토픽이 기대값으로 회신됨
// failed: 발행 실패·상태 불일치·회신 없음
// expired: 받을 때 이미 만료됨
//
// 같은 ack 이 재전송되어도 결과가 같으므로 idempotent 합니다.

import { SUPABASE_URL } from "../../server/config.mjs";
import { errorJson, HttpError, json, methodNotAllowed } from "../../server/http.mjs";
import { verifyIngestToken } from "../../server/mqtt-core.mjs";
import { parseAck } from "../../server/relay-core.mjs";

const MAX_BODY_BYTES = 16 * 1024;

export const config = { maxDuration: 10 };

async function postgrest(path, { method, body, prefer }) {
  const serviceKey = process.env.SUPABASE_SERVICE_ROLE_KEY;
  if (!serviceKey) {
    throw new HttpError(500, "SUPABASE_SERVICE_ROLE_KEY 가 설정되지 않았습니다.");
  }

  const headers = {
    apikey: serviceKey,
    "content-type": "application/json",
  };
  // 레거시 service_role 키(JWT)는 Authorization 도 함께 보냅니다.
  // 새 Secret key(sb_secret_…)는 apikey 헤더만으로 인증합니다.
  if (!serviceKey.startsWith("sb_secret_")) {
    headers.Authorization = `Bearer ${serviceKey}`;
  }
  if (prefer) headers.Prefer = prefer;

  let res;
  try {
    res = await fetch(`${SUPABASE_URL}/rest/v1/${path}`, {
      method,
      headers,
      body: JSON.stringify(body),
    });
  } catch {
    throw new HttpError(502, "Supabase 에 연결하지 못했습니다.");
  }

  if (!res.ok) {
    const detail = await res.text().catch(() => "");
    throw new HttpError(
      502,
      `Supabase 요청 실패 (HTTP ${res.status})${detail ? `: ${detail.slice(0, 200)}` : ""}`,
    );
  }
  return res;
}

export default {
  async fetch(request) {
    if (request.method !== "POST") return methodNotAllowed();

    const expected = process.env.MQTT_INGEST_TOKEN;
    if (!expected) {
      return json({ error: "MQTT_INGEST_TOKEN 이 설정되지 않았습니다." }, 500);
    }
    if (!verifyIngestToken(request.headers.get("x-ingest-token"), expected)) {
      return json({ error: "Unauthorized" }, 401);
    }

    let body;
    try {
      const text = await request.text();
      if (text.length > MAX_BODY_BYTES) {
        return json({ error: "본문이 너무 큽니다." }, 413);
      }
      body = JSON.parse(text);
    } catch {
      return json({ error: "JSON 본문을 해석하지 못했습니다." }, 400);
    }

    const parsed = parseAck(body);
    if (!parsed.ok) return json({ error: parsed.error }, 400);

    try {
      const res = await postgrest(
        `relay_commands?id=eq.${encodeURIComponent(parsed.ack.id)}&select=id`,
        {
          method: "PATCH",
          body: {
            status: parsed.ack.status,
            acked_at: new Date().toISOString(),
            result_state: parsed.ack.result_state,
            detail: parsed.ack.detail,
          },
          prefer: "return=representation",
        },
      );

      const rows = await res.json();
      return json({ ok: true, updated: Array.isArray(rows) ? rows.length : 0 });
    } catch (error) {
      return errorJson(error);
    }
  },
};
