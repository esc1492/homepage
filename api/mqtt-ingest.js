// MQTT 배치 수신 — 라즈베리파이가 POST 한 JSON 을 검증해 Supabase 에 upsert 합니다.
//
// Pi 는 Supabase 자격증명 없이 공유 시크릿(x-ingest-token)만 가집니다.
// 같은 (topic, recorded_at_ms) 는 `resolution=ignore-duplicates` 로 조용히 무시되어
// 재전송·재시도에 안전합니다.

import { SUPABASE_URL } from "../server/config.mjs";
import { errorJson, HttpError, json, methodNotAllowed } from "../server/http.mjs";
import { parseBatch, verifyIngestToken } from "../server/mqtt-core.mjs";

const MAX_BODY_BYTES = 4 * 1024 * 1024;

export const config = { maxDuration: 30 };

async function insertRows(rows) {
  const serviceKey = process.env.SUPABASE_SERVICE_ROLE_KEY;
  if (!serviceKey) {
    throw new HttpError(500, "SUPABASE_SERVICE_ROLE_KEY 가 설정되지 않았습니다.");
  }

  const url =
    `${SUPABASE_URL}/rest/v1/mqtt_messages` +
    "?on_conflict=topic,recorded_at_ms";

  let res;
  try {
    const headers = {
      apikey: serviceKey,
      "content-type": "application/json",
      Prefer: "resolution=ignore-duplicates,return=minimal",
    };
    // 레거시 service_role 키(JWT)는 Authorization 도 함께 보냅니다.
    // 새 Secret key(sb_secret_…)는 apikey 헤더만으로 인증합니다.
    if (!serviceKey.startsWith("sb_secret_")) {
      headers.Authorization = `Bearer ${serviceKey}`;
    }

    res = await fetch(url, {
      method: "POST",
      headers,
      body: JSON.stringify(rows),
    });
  } catch {
    throw new HttpError(502, "Supabase 에 연결하지 못했습니다.");
  }

  if (!res.ok) {
    const detail = await res.text().catch(() => "");
    throw new HttpError(
      502,
      `Supabase 저장 실패 (HTTP ${res.status})${detail ? `: ${detail.slice(0, 200)}` : ""}`,
    );
  }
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

    const parsed = parseBatch(body);
    if (!parsed.ok) return json({ error: parsed.error }, 400);

    try {
      await insertRows(parsed.rows);
      return json({ ok: true, received: parsed.rows.length });
    } catch (error) {
      return errorJson(error);
    }
  },
};
