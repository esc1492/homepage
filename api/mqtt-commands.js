// 릴레이 명령 pull — 라즈베리파이가 2초마다 호출합니다.
//
// Pi 는 Supabase 자격증명 없이 공유 시크릿(x-ingest-token)만 가집니다.
// 이 함수가 서비스 롤로 `relay_commands` 의 pending 행을 읽는 대신,
// PATCH 로 status 를 sent 로 선점해 반환합니다. 같은 행을 두 번 실행하지 않도록
// `status=eq.pending` 조건이 붙어 있어 동시 호출에도 안전합니다.

import { SUPABASE_URL } from "../server/config.mjs";
import { errorJson, HttpError, json, methodNotAllowed } from "../server/http.mjs";
import { verifyIngestToken } from "../server/mqtt-core.mjs";
import { normalizeDevice } from "../server/relay-core.mjs";

const DEFAULT_DEVICE = "esp32-s3";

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
    if (request.method !== "GET") return methodNotAllowed();

    const expected = process.env.MQTT_INGEST_TOKEN;
    if (!expected) {
      return json({ error: "MQTT_INGEST_TOKEN 이 설정되지 않았습니다." }, 500);
    }
    if (!verifyIngestToken(request.headers.get("x-ingest-token"), expected)) {
      return json({ error: "Unauthorized" }, 401);
    }

    const device = normalizeDevice(
      new URL(request.url).searchParams.get("device") || DEFAULT_DEVICE,
    );
    if (!device) {
      return json({ error: "device 가 올바르지 않습니다." }, 400);
    }

    const scope = `device=eq.${encodeURIComponent(device)}`;

    try {
      const now = new Date().toISOString();

      // 오래 남은 pending 은 실행하지 않고 만료 처리합니다.
      await postgrest(
        `relay_commands?${scope}&status=eq.pending&expires_at=lt.${encodeURIComponent(now)}`,
        { method: "PATCH", body: { status: "expired" }, prefer: "return=minimal" },
      );

      // pending → sent 로 원자적 선점. 반환된 행만 Pi 가 실행합니다.
      const res = await postgrest(
        `relay_commands?${scope}&status=eq.pending` +
          `&expires_at=gt.${encodeURIComponent(now)}` +
          "&select=id,device,relay,action,requested_at,expires_at",
        {
          method: "PATCH",
          body: { status: "sent", claimed_at: now },
          prefer: "return=representation",
        },
      );

      const rows = await res.json();
      return json({ commands: Array.isArray(rows) ? rows : [] });
    } catch (error) {
      return errorJson(error);
    }
  },
};
