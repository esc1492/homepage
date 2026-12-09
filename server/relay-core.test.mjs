import test from "node:test";
import assert from "node:assert/strict";

import {
  COMMAND_ACTIONS,
  COMMAND_STATUSES,
  commandTopic,
  normalizeAction,
  normalizeDevice,
  normalizeRelay,
  parseAck,
} from "./relay-core.mjs";

test("normalizeDevice", () => {
  assert.equal(normalizeDevice("esp32-s3"), "esp32-s3");
  assert.equal(normalizeDevice("  esp32-s3  "), "esp32-s3");
  assert.equal(normalizeDevice("ESP32-S3"), null, "대문자는 거부");
  assert.equal(normalizeDevice("esp32/s3"), null, "슬래시는 거부");
  assert.equal(normalizeDevice(""), null);
  assert.equal(normalizeDevice(null), null);
});

test("normalizeRelay", () => {
  assert.equal(normalizeRelay("1"), "1");
  assert.equal(normalizeRelay(2), "2");
  assert.equal(normalizeRelay(" 3 "), "3");
  assert.equal(normalizeRelay("03"), null, "앞자리 0 은 거부");
  assert.equal(normalizeRelay("0"), null);
  assert.equal(normalizeRelay("-1"), null);
  assert.equal(normalizeRelay("1.5"), null);
  assert.equal(normalizeRelay("1/set"), null);
});

test("normalizeAction", () => {
  assert.equal(normalizeAction("on"), "ON");
  assert.equal(normalizeAction(" OFF "), "OFF");
  assert.equal(normalizeAction("TOGGLE"), null);
  assert.deepEqual(COMMAND_ACTIONS, ["ON", "OFF"]);
});

test("commandTopic", () => {
  assert.equal(commandTopic("esp32-s3", "1"), "esp32-s3/relay/1/set");
});

test("parseAck - 정상", () => {
  const parsed = parseAck({
    id: "3f0c9a4e-7d2b-4c1e-9a8f-1b2c3d4e5f60",
    status: "acked",
    result_state: "on",
    detail: " confirmed ",
  });
  assert.equal(parsed.ok, true);
  assert.deepEqual(parsed.ack, {
    id: "3f0c9a4e-7d2b-4c1e-9a8f-1b2c3d4e5f60",
    status: "acked",
    result_state: "ON",
    detail: "confirmed",
  });
});

test("parseAck - 실패 상태는 result_state 없이 허용", () => {
  const parsed = parseAck({
    id: "3f0c9a4e-7d2b-4c1e-9a8f-1b2c3d4e5f60",
    status: "failed",
    detail: "no state confirmation",
  });
  assert.equal(parsed.ok, true);
  assert.equal(parsed.ack.result_state, null);
});

test("parseAck - 잘못된 입력 거부", () => {
  const id = "3f0c9a4e-7d2b-4c1e-9a8f-1b2c3d4e5f60";
  assert.equal(parseAck(null).ok, false);
  assert.equal(parseAck({ status: "acked" }).ok, false, "id 없음");
  assert.equal(parseAck({ id: "nope", status: "acked" }).ok, false, "UUID 아님");
  assert.equal(parseAck({ id, status: "pending" }).ok, false, "ack 불가 상태");
  assert.equal(parseAck({ id, status: "acked", result_state: "OPEN" }).ok, false);
  assert.equal(parseAck({ id, status: "acked", detail: 123 }).ok, false);
});

test("상태 목록", () => {
  assert.deepEqual(COMMAND_STATUSES, [
    "pending",
    "sent",
    "acked",
    "failed",
    "expired",
  ]);
});
