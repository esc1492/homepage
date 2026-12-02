import test from "node:test";
import assert from "node:assert/strict";

import {
  MAX_BATCH_MESSAGES,
  SUPPORTED_SCHEMA_VERSION,
  parseBatch,
  verifyIngestToken,
} from "./mqtt-core.mjs";

const BASE = {
  schema_version: 1,
  source: "raspberrypi5",
  sent_at: "2026-12-02T21:19:20+09:00",
};

function batch(messages, overrides = {}) {
  return { ...BASE, messages, ...overrides };
}

const TEMP = {
  device: "esp32-s3",
  topic: "esp32-s3/temperature",
  metric: "temperature",
  kind: "measurement",
  value: 25.4,
  unit: "°C",
  payload: "25.4",
  recorded_at: "2026-12-02T21:19:12+09:00",
  recorded_at_ms: 1796213952000,
};

const RELAY = {
  device: "esp32-s3",
  topic: "esp32-s3/relay/1",
  metric: "relay/1",
  kind: "state",
  value: null,
  unit: null,
  payload: "OFF",
  recorded_at: "2026-12-02T19:14:09+09:00",
  recorded_at_ms: 1796206449000,
};

test("실제 계약 예시를 행 배열로 바꾼다", () => {
  const result = parseBatch(batch([TEMP, RELAY]));
  assert.equal(result.ok, true);
  assert.equal(result.rows.length, 2);

  const [temp, relay] = result.rows;
  assert.deepEqual(temp, {
    schema_version: SUPPORTED_SCHEMA_VERSION,
    source: "raspberrypi5",
    sent_at: "2026-12-02T12:19:20.000Z",
    device: "esp32-s3",
    topic: "esp32-s3/temperature",
    metric: "temperature",
    kind: "measurement",
    value: 25.4,
    unit: "°C",
    payload: "25.4",
    recorded_at: "2026-12-02T12:19:12.000Z",
    recorded_at_ms: 1796213952000,
  });
  assert.equal(relay.kind, "state");
  assert.equal(relay.value, null);
  assert.equal(relay.metric, "relay/1");
});

test("device·metric 이 없어도 topic 에서 계산한다", () => {
  const { device, metric, ...withoutDerived } = TEMP;
  const result = parseBatch(batch([withoutDerived]));
  assert.equal(result.ok, true);
  assert.equal(result.rows[0].device, device);
  assert.equal(result.rows[0].metric, metric);
});

test("device·metric 이 topic 과 다르면 거부한다", () => {
  assert.equal(parseBatch(batch([{ ...TEMP, device: "other" }])).ok, false);
  assert.match(
    parseBatch(batch([{ ...TEMP, metric: "humidity" }])).error,
    /metric/,
  );
});

test("같은 배치의 중복 (topic, recorded_at_ms) 은 하나만 남긴다", () => {
  const result = parseBatch(batch([TEMP, { ...TEMP, payload: "25.5" }]));
  assert.equal(result.ok, true);
  assert.equal(result.rows.length, 1);
  assert.equal(result.rows[0].payload, "25.4");
});

test("schema_version 검사", () => {
  assert.equal(parseBatch(batch([TEMP], { schema_version: 2 })).ok, false);
  assert.equal(parseBatch({ ...batch([TEMP]), schema_version: 1 }).ok, true);
  assert.equal(parseBatch(batch([TEMP], { schema_version: "1" })).ok, false);
});

test("source·sent_at 검사", () => {
  assert.equal(parseBatch(batch([TEMP], { source: "" })).ok, false);
  assert.equal(parseBatch(batch([TEMP], { sent_at: "not-a-date" })).ok, false);
  assert.equal(parseBatch(batch([TEMP], { sent_at: undefined })).ok, false);
});

test("messages 배열 검사", () => {
  assert.equal(parseBatch(batch([])).ok, false);
  assert.equal(parseBatch(batch("nope")).ok, false);
  assert.equal(
    parseBatch(batch(Array.from({ length: MAX_BATCH_MESSAGES + 1 }, () => TEMP))).ok,
    false,
  );
});

test("kind·value 검사", () => {
  assert.equal(parseBatch(batch([{ ...TEMP, kind: "other" }])).ok, false);
  assert.equal(parseBatch(batch([{ ...TEMP, value: null }])).ok, false);
  assert.equal(parseBatch(batch([{ ...TEMP, value: Infinity }])).ok, false);
  assert.equal(parseBatch(batch([{ ...RELAY, value: 1 }])).ok, false);
});

test("payload·unit 검사", () => {
  assert.equal(parseBatch(batch([{ ...TEMP, payload: 25.4 }])).ok, false);
  assert.equal(parseBatch(batch([{ ...TEMP, unit: 1 }])).ok, false);
  assert.equal(parseBatch(batch([{ ...RELAY, unit: undefined }])).ok, true);
});

test("recorded_at·recorded_at_ms 검사", () => {
  assert.equal(parseBatch(batch([{ ...TEMP, recorded_at: "x" }])).ok, false);
  assert.equal(parseBatch(batch([{ ...TEMP, recorded_at_ms: 1.5 }])).ok, false);
  assert.equal(parseBatch(batch([{ ...TEMP, recorded_at_ms: 0 }])).ok, false);
});

test("topic 형식 검사", () => {
  assert.equal(parseBatch(batch([{ ...TEMP, topic: "" }])).ok, false);
  assert.equal(parseBatch(batch([{ ...TEMP, topic: "esp32-s3" }])).ok, false);
  assert.equal(parseBatch(batch([{ ...TEMP, topic: "esp32-s3/" }])).ok, false);
});

test("본문이 객체가 아니면 거부한다", () => {
  assert.equal(parseBatch(null).ok, false);
  assert.equal(parseBatch([]).ok, false);
  assert.equal(parseBatch("{}").ok, false);
});

test("verifyIngestToken 은 정확히 일치할 때만 통과한다", () => {
  assert.equal(verifyIngestToken("secret", "secret"), true);
  assert.equal(verifyIngestToken("secreT", "secret"), false);
  assert.equal(verifyIngestToken("short", "secret"), false);
  assert.equal(verifyIngestToken(null, "secret"), false);
  assert.equal(verifyIngestToken("secret", ""), false);
  assert.equal(verifyIngestToken("secret", undefined), false);
});
