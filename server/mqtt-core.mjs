/**
 * MQTT 배치 계약 검증·정규화 — 네트워크를 모르는 순수 module.
 *
 * 라즈베리파이가 보내는 배치(schema_version 1)를 검증해
 * Supabase `mqtt_messages` upsert 용 행 배열로 바꿉니다.
 * `device`·`metric` 은 topic 에서 다시 계산해, 계약에 적힌 값과 다르면 거부합니다.
 */

export const SUPPORTED_SCHEMA_VERSION = 1;
export const MAX_BATCH_MESSAGES = 500;

function fail(error) {
  return { ok: false, error };
}

function isPlainObject(value) {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

/** ISO 8601 문자열을 UTC ISO 로 정규화합니다. 해석할 수 없으면 null. */
function toIso(value) {
  if (typeof value !== "string" || !value.trim()) return null;
  const ms = Date.parse(value);
  if (!Number.isFinite(ms)) return null;
  return new Date(ms).toISOString();
}

/**
 * 공유 시크릿 비교. 길이가 다르면 곧바로 false 입니다.
 * 타이밍 차이는 길이(헤더 존재 여부) 수준으로만 남습니다.
 */
export function verifyIngestToken(provided, expected) {
  if (typeof expected !== "string" || expected.length === 0) return false;
  if (typeof provided !== "string" || provided.length !== expected.length) return false;

  let diff = 0;
  for (let i = 0; i < expected.length; i += 1) {
    diff |= provided.charCodeAt(i) ^ expected.charCodeAt(i);
  }
  return diff === 0;
}

function normalizeMessage(message, source, sentAt, index) {
  const where = `messages[${index}]`;

  if (!isPlainObject(message)) return { error: `${where} 가 객체가 아닙니다.` };

  const topic = typeof message.topic === "string" ? message.topic.trim() : "";
  if (!topic) return { error: `${where}.topic 이 비어 있습니다.` };

  const slash = topic.indexOf("/");
  if (slash <= 0 || slash === topic.length - 1) {
    return { error: `${where}.topic 은 '<device>/<metric>' 형식이어야 합니다.` };
  }
  const device = topic.slice(0, slash);
  const metric = topic.slice(slash + 1);

  if (message.device !== undefined && message.device !== device) {
    return { error: `${where}.device 가 topic 과 다릅니다.` };
  }
  if (message.metric !== undefined && message.metric !== metric) {
    return { error: `${where}.metric 이 topic 과 다릅니다.` };
  }

  if (message.kind !== "measurement" && message.kind !== "state") {
    return { error: `${where}.kind 는 measurement 또는 state 여야 합니다.` };
  }
  if (typeof message.payload !== "string") {
    return { error: `${where}.payload 는 문자열이어야 합니다.` };
  }
  if (
    message.unit !== null &&
    message.unit !== undefined &&
    typeof message.unit !== "string"
  ) {
    return { error: `${where}.unit 은 문자열 또는 null 이어야 합니다.` };
  }

  const recordedAt = toIso(message.recorded_at);
  if (!recordedAt) {
    return { error: `${where}.recorded_at 이 올바른 ISO 8601 시각이 아닙니다.` };
  }
  if (!Number.isInteger(message.recorded_at_ms) || message.recorded_at_ms <= 0) {
    return { error: `${where}.recorded_at_ms 는 양의 정수여야 합니다.` };
  }

  let value = null;
  if (message.kind === "measurement") {
    if (typeof message.value !== "number" || !Number.isFinite(message.value)) {
      return { error: `${where}.value 는 measurement 일 때 유한한 숫자여야 합니다.` };
    }
    value = message.value;
  } else if (message.value !== null && message.value !== undefined) {
    return { error: `${where}.value 는 state 일 때 null 이어야 합니다.` };
  }

  return {
    row: {
      schema_version: SUPPORTED_SCHEMA_VERSION,
      source,
      sent_at: sentAt,
      device,
      topic,
      metric,
      kind: message.kind,
      value,
      unit: message.unit ?? null,
      payload: message.payload,
      recorded_at: recordedAt,
      recorded_at_ms: message.recorded_at_ms,
    },
  };
}

/**
 * 배치 본문을 검증합니다.
 * @returns {{ok: true, rows: object[]} | {ok: false, error: string}}
 */
export function parseBatch(input) {
  if (!isPlainObject(input)) return fail("본문이 JSON 객체가 아닙니다.");

  if (input.schema_version !== SUPPORTED_SCHEMA_VERSION) {
    return fail(
      `지원하지 않는 schema_version 입니다. (기대: ${SUPPORTED_SCHEMA_VERSION})`,
    );
  }

  if (typeof input.source !== "string" || !input.source.trim()) {
    return fail("source 가 비어 있습니다.");
  }
  const source = input.source.trim();

  const sentAt = toIso(input.sent_at);
  if (!sentAt) return fail("sent_at 이 올바른 ISO 8601 시각이 아닙니다.");

  if (!Array.isArray(input.messages) || input.messages.length === 0) {
    return fail("messages 가 비어 있습니다.");
  }
  if (input.messages.length > MAX_BATCH_MESSAGES) {
    return fail(`messages 가 너무 많습니다. (최대 ${MAX_BATCH_MESSAGES})`);
  }

  const rows = [];
  const seen = new Set();

  for (let i = 0; i < input.messages.length; i += 1) {
    const normalized = normalizeMessage(input.messages[i], source, sentAt, i);
    if (normalized.error) return fail(normalized.error);

    // 한 배치 안의 중복 (topic, recorded_at_ms) 은 첫 번째만 남깁니다.
    const key = `${normalized.row.topic}\u0000${normalized.row.recorded_at_ms}`;
    if (seen.has(key)) continue;
    seen.add(key);
    rows.push(normalized.row);
  }

  return { ok: true, rows };
}
