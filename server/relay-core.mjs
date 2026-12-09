/**
 * 릴레이 명령 검증 — 네트워크를 모르는 순수 module.
 *
 * Pi 가 2초마다 `/api/mqtt-commands` 로 명령을 당겨가고, 실행 결과를
 * `/api/mqtt-commands/ack` 로 보고합니다. 이 module 은 그 입출력의 형식만
 * 검증하며 Supabase·fetch 에 의존하지 않습니다.
 */

export const COMMAND_ACTIONS = ["ON", "OFF"];
export const COMMAND_STATUSES = ["pending", "sent", "acked", "failed", "expired"];
export const ACK_STATUSES = ["acked", "failed", "expired"];

const DEVICE_PATTERN = /^[a-z0-9][a-z0-9._-]{0,63}$/;
const RELAY_PATTERN = /^[1-9][0-9]?$/;
const UUID_PATTERN =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function isPlainObject(value) {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

/** MQTT topic 첫 세그먼트로 쓸 수 있는 device 이름. */
export function normalizeDevice(value) {
  if (typeof value !== "string") return null;
  const device = value.trim();
  return DEVICE_PATTERN.test(device) ? device : null;
}

/** `relay/1` 의 1 처럼 1 이상의 정수 문자열만 허용합니다. */
export function normalizeRelay(value) {
  const relay =
    typeof value === "number" ? String(value) : typeof value === "string" ? value : null;
  if (relay === null) return null;
  const trimmed = relay.trim();
  return RELAY_PATTERN.test(trimmed) ? trimmed : null;
}

export function normalizeAction(value) {
  if (typeof value !== "string") return null;
  const action = value.trim().toUpperCase();
  return COMMAND_ACTIONS.includes(action) ? action : null;
}

export function commandTopic(device, relay) {
  return `${device}/relay/${relay}/set`;
}

export function isUuid(value) {
  return typeof value === "string" && UUID_PATTERN.test(value);
}

/**
 * Pi 가 보내는 ack 본문을 검증합니다.
 * @returns {{ok: true, ack: object} | {ok: false, error: string}}
 */
export function parseAck(input) {
  if (!isPlainObject(input)) {
    return { ok: false, error: "본문이 JSON 객체가 아닙니다." };
  }
  if (!isUuid(input.id)) {
    return { ok: false, error: "id 가 올바른 UUID 가 아닙니다." };
  }
  if (!ACK_STATUSES.includes(input.status)) {
    return {
      ok: false,
      error: "status 는 acked, failed, expired 중 하나여야 합니다.",
    };
  }

  let resultState = null;
  if (input.result_state !== undefined && input.result_state !== null) {
    resultState = normalizeAction(input.result_state);
    if (!resultState) {
      return { ok: false, error: "result_state 는 ON, OFF 또는 null 입니다." };
    }
  }

  let detail = null;
  if (input.detail !== undefined && input.detail !== null) {
    if (typeof input.detail !== "string") {
      return { ok: false, error: "detail 은 문자열이어야 합니다." };
    }
    detail = input.detail.trim().slice(0, 500) || null;
  }

  return {
    ok: true,
    ack: {
      id: input.id.toLowerCase(),
      status: input.status,
      result_state: resultState,
      detail,
    },
  };
}
