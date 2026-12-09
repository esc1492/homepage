/* MQTT 대시보드 — Supabase Realtime 기반
 *
 * Pi 로컬 대시보드(esc1492/mqtt-dashboard)의 프론트를 옮겼습니다.
 * 차이점:
 *  - SSE `/events` 대신 Supabase `postgres_changes` INSERT 구독
 *  - 차트 집계는 `/api/series` 대신 RPC `mqtt_series`
 *  - 브로커 연결 대신 "마지막 수신" 신선도로 Pi 상태를 표시
 */
"use strict";

var SUPABASE_URL = "https://oggzgullnohqehthewuw.supabase.co";
var SUPABASE_KEY = "sb_publishable_XVSK5Evl0W64_7h-XLZ1cQ_rnzo3qMC";

var MAX_ROWS = 300;
var COUNT_REFRESH_MS = 30000;
var CHART_REFRESH_MS = 15000;
var FRESHNESS_TICK_MS = 5000;
var FRESH_GOOD_S = 30;
var FRESH_BAD_S = 120;

var els = {
  gate: document.getElementById("gate"),
  root: document.getElementById("viz-root"),
  subtitle: document.getElementById("subtitle"),
  livePill: document.getElementById("live-pill"),
  liveText: document.getElementById("live-text"),
  total: document.getElementById("kpi-total"),
  topics: document.getElementById("kpi-topics"),
  topicsSub: document.getElementById("kpi-topics-sub"),
  last: document.getElementById("kpi-last"),
  lastSub: document.getElementById("kpi-last-sub"),
  pi: document.getElementById("kpi-pi"),
  piText: document.getElementById("kpi-pi-text"),
  piSub: document.getElementById("kpi-pi-sub"),
  grid: document.getElementById("topic-grid"),
  topicEmpty: document.getElementById("topic-empty"),
  body: document.getElementById("events-body"),
  foot: document.getElementById("foot-info"),
  pauseBtn: document.getElementById("pause-btn"),
  clearBtn: document.getElementById("clear-btn"),
  themeBtn: document.getElementById("theme-btn"),
  toast: document.getElementById("toast"),
};

var state = {
  latest: new Map(), // topic -> record
  recent: [], // 최신순
  seen: new Set(), // id 중복 방지
  lastEpoch: null,
  lastReceivedEpoch: null,
  lastSource: null,
  lastSentAt: null,
  total: 0,
  paused: false,
  dirty: false,
  started: false,
  client: null,
  channel: null,
};

var relayCommands = new Map(); // "device/relay" -> 최신 명령 행
var sendingCommands = new Set(); // 요청 전송 중인 "device/relay"
var commandChannel = null;

/* ------------------------------- 포매팅 helpers ------------------------------ */

function fmtTime(epoch) {
  if (!epoch) return "—";
  return new Date(epoch * 1000).toLocaleTimeString("ko-KR", { hour12: false });
}

function fmtMetric(value) {
  return value.toLocaleString("ko-KR", { maximumFractionDigits: 2 });
}

function fmtAge(seconds) {
  if (!Number.isFinite(seconds) || seconds < 0) return "—";
  if (seconds < 60) return Math.round(seconds) + "초 전";
  if (seconds < 3600) return Math.round(seconds / 60) + "분 전";
  return Math.round(seconds / 3600) + "시간 전";
}

/* --------------------------------- 상태 표시 -------------------------------- */

function setLive(ok) {
  els.livePill.dataset.state = ok ? "good" : "bad";
  els.liveText.textContent = ok ? "실시간 연결됨" : "연결 끊김 (재시도 중)";
}

var toastTimer = null;

function showToast(message) {
  if (!els.toast) return;
  els.toast.textContent = message;
  els.toast.classList.remove("hidden");
  clearTimeout(toastTimer);
  toastTimer = setTimeout(function () {
    els.toast.classList.add("hidden");
  }, 4000);
}

/* --------------------------------- 행 → 레코드 -------------------------------- */

function parseJson(text) {
  try {
    return JSON.parse(text);
  } catch {
    return null;
  }
}

// Pi → ESP32 명령 토픽(esp32-s3/relay/1/set)은 센서 데이터가 아닙니다.
// Pi 는 이미 무시하지만, 규칙 적용 전에 저장된 행이 mqtt_latest 에 남을 수 있습니다.
function isCommandTopic(topic) {
  return typeof topic === "string" && /\/relay\/[^/]+\/set$/.test(topic);
}

function toRecord(row) {
  return {
    id: row.id,
    topic: row.topic,
    device: row.device,
    metric: row.metric,
    kind: row.kind,
    value: row.value,
    unit: row.unit,
    payload: row.payload,
    ts_epoch: Number(row.recorded_at_ms) / 1000,
    received_epoch: Date.parse(row.received_at) / 1000,
    json: parseJson(row.payload),
    source: row.source,
    sent_at: row.sent_at,
  };
}

/* ---------------------------------- KPI ---------------------------------- */

function renderKpis() {
  els.total.textContent = Number(state.total || 0).toLocaleString("ko-KR");
  els.topics.textContent = state.latest.size.toLocaleString("ko-KR");

  var devices = new Set();
  state.latest.forEach(function (rec) {
    devices.add(rec.device);
  });
  els.topicsSub.textContent = devices.size
    ? devices.size + "개 디바이스"
    : "아직 없음";

  els.last.textContent = state.lastEpoch ? fmtTime(state.lastEpoch) : "—";
  els.lastSub.textContent = state.lastEpoch
    ? fmtAge(Date.now() / 1000 - state.lastEpoch) + " 기록"
    : "아직 없음";

  if (!state.lastReceivedEpoch) {
    els.pi.dataset.state = "pending";
    els.piText.textContent = "확인 중…";
    els.piSub.textContent = "—";
  } else {
    var age = Math.max(0, Date.now() / 1000 - state.lastReceivedEpoch);
    els.piSub.textContent =
      (state.lastSource ? state.lastSource + " · " : "") + fmtAge(age);
    if (age <= FRESH_GOOD_S) {
      els.pi.dataset.state = "good";
      els.piText.textContent = "정상";
    } else if (age <= FRESH_BAD_S) {
      els.pi.dataset.state = "pending";
      els.piText.textContent = "지연";
    } else {
      els.pi.dataset.state = "bad";
      els.piText.textContent = "수신 없음";
    }
  }

  if (state.lastSource) {
    els.subtitle.textContent =
      "Pi " +
      state.lastSource +
      (state.lastSentAt
        ? " · 마지막 전송 " + fmtTime(Date.parse(state.lastSentAt) / 1000)
        : "");
  }
}

/* ---------------------------------- 카드 ---------------------------------- */

var METRIC_INFO = {
  temperature: { label: "온도", unit: "°C", order: 0 },
  temp: { label: "온도", unit: "°C", order: 0 },
  humidity: { label: "습도", unit: "%", order: 1 },
  hum: { label: "습도", unit: "%", order: 1 },
  pressure: { label: "기압", unit: "hPa", order: 2 },
  rssi: { label: "신호 세기", unit: "dBm", order: 3 },
  co2: { label: "CO₂", unit: "ppm", order: 4 },
  battery: { label: "배터리", unit: "%", order: 5 },
  voltage: { label: "전압", unit: "V", order: 6 },
  "relay/1": { label: "릴레이 1", unit: "", order: 7 },
  "relay/2": { label: "릴레이 2", unit: "", order: 8 },
};

function isStateOn(rec) {
  var text = String(rec.payload || "").trim().toLowerCase();
  if (text === "on" || text === "1" || text === "true") return true;
  if (typeof rec.value === "number") return rec.value !== 0;
  return false;
}

/* ------------------------------ 릴레이 명령 ------------------------------ */

var COMMAND_LABELS = {
  pending: "명령 대기",
  sent: "전달 중",
  acked: "완료",
  failed: "실패",
  expired: "만료",
};

// 늦게 도착한 이벤트가 완료 상태를 되돌리지 않도록 상태 순위를 둡니다.
var COMMAND_RANK = { pending: 0, sent: 1, acked: 2, failed: 2, expired: 2 };

function relayOf(metric) {
  if (typeof metric !== "string" || !metric.startsWith("relay/")) return null;
  var relay = metric.slice("relay/".length);
  return /^[1-9][0-9]?$/.test(relay) ? relay : null;
}

function relayKey(device, relay) {
  return device + "/" + relay;
}

// Pi 가 오프라인이면 sent 상태로 남으므로, 일정 시간이 지나면 버튼을 다시 엽니다.
var COMMAND_ACTIVE_MS = 45000;
var COMMAND_STATUS_MS = 90000;

function isCommandActive(cmd) {
  if (!cmd || (cmd.status !== "pending" && cmd.status !== "sent")) return false;
  var at = Date.parse(cmd.requested_at || "");
  return !Number.isFinite(at) || Date.now() - at < COMMAND_ACTIVE_MS;
}

function isCommandRecent(cmd) {
  if (!cmd) return false;
  if (isCommandActive(cmd)) return true;
  var at = Date.parse(cmd.acked_at || cmd.requested_at || "");
  return Number.isFinite(at) && Date.now() - at < COMMAND_STATUS_MS;
}

function noteCommand(row) {
  if (!row || !row.device || row.relay === undefined || row.relay === null) return;

  var key = relayKey(row.device, String(row.relay));
  var current = relayCommands.get(key);

  if (current && current.id === row.id) {
    if ((COMMAND_RANK[row.status] || 0) < (COMMAND_RANK[current.status] || 0)) {
      return;
    }
  }

  relayCommands.set(key, row);
  scheduleRender();
}

async function sendRelayCommand(device, relay, action) {
  if (!state.client) return;

  var key = relayKey(device, relay);
  if (sendingCommands.has(key) || isCommandActive(relayCommands.get(key))) return;

  sendingCommands.add(key);
  scheduleRender();

  try {
    var res = await state.client
      .from("relay_commands")
      .insert({ device: device, relay: String(relay), action: action })
      .select()
      .single();

    if (res.error) {
      showToast("명령을 보내지 못했습니다: " + res.error.message);
      return;
    }

    noteCommand(res.data);
    showToast("릴레이 " + relay + " " + action + " 명령을 보냈습니다.");
  } catch (error) {
    showToast("명령을 보내지 못했습니다.");
  } finally {
    sendingCommands.delete(key);
    scheduleRender();
  }
}

function buildDeviceCard(device, metrics) {
  var card = document.createElement("article");
  card.className = "topic-card device-card";

  var head = document.createElement("header");
  var name = document.createElement("h3");
  name.className = "device-name";
  name.textContent = device;
  head.append(name);
  card.appendChild(head);

  var grid = document.createElement("div");
  grid.className = "metric-grid";

  var items = [...metrics.entries()].sort(function (a, b) {
    var oa = (METRIC_INFO[a[0]] || { order: 99 }).order;
    var ob = (METRIC_INFO[b[0]] || { order: 99 }).order;
    return oa - ob || a[0].localeCompare(b[0]);
  });

  items.forEach(function (entry) {
    var metric = entry[0];
    var rec = entry[1];
    var info = METRIC_INFO[metric] || { label: metric, unit: rec.unit || "" };

    var tile = document.createElement("div");
    tile.className = "metric";

    var label = document.createElement("span");
    label.className = "metric-label";
    label.textContent = info.label;

    var valueEl = document.createElement("span");
    valueEl.className = "metric-value";

    if (rec.kind === "state") {
      var stateEl = document.createElement("span");
      stateEl.className = "state";
      stateEl.textContent = String(rec.payload || "—").toUpperCase();
      valueEl.appendChild(stateEl);
      tile.classList.add(isStateOn(rec) ? "state-on" : "state-off");
    } else {
      var num = document.createElement("span");
      num.className = "num";
      num.textContent = fmtMetric(rec.value);
      valueEl.appendChild(num);

      var unitText = info.unit || rec.unit;
      if (unitText) {
        var unit = document.createElement("span");
        unit.className = "unit";
        unit.textContent = unitText;
        valueEl.appendChild(unit);
      }
    }

    var topicEl = document.createElement("span");
    topicEl.className = "metric-topic";
    topicEl.textContent = rec.topic;

    tile.append(label, valueEl, topicEl);

    var relay = relayOf(metric);
    if (relay && rec.device) {
      var key = relayKey(rec.device, relay);
      var command = relayCommands.get(key);
      var busy = isCommandActive(command) || sendingCommands.has(key);

      var actions = document.createElement("div");
      actions.className = "relay-actions";

      ["ON", "OFF"].forEach(function (action) {
        var button = document.createElement("button");
        button.type = "button";
        button.className = "relay-btn";
        button.textContent = action;
        button.disabled = busy;
        button.setAttribute(
          "aria-label",
          "릴레이 " + relay + " " + action + " 명령 보내기",
        );
        button.addEventListener("click", function () {
          sendRelayCommand(rec.device, relay, action);
        });
        actions.appendChild(button);
      });

      if (isCommandRecent(command)) {
        var statusEl = document.createElement("span");
        statusEl.className = "relay-status";
        statusEl.dataset.state = command.status;
        statusEl.textContent = COMMAND_LABELS[command.status] || command.status;
        actions.appendChild(statusEl);
      }

      tile.classList.add("metric-relay");
      tile.appendChild(actions);
    }

    grid.appendChild(tile);
  });

  card.appendChild(grid);

  var foot = document.createElement("footer");
  var summary = document.createElement("span");
  summary.textContent = "토픽 " + metrics.size + "개";
  foot.appendChild(summary);
  card.appendChild(foot);

  return card;
}

function renderCards() {
  var devices = new Map();

  state.latest.forEach(function (rec) {
    var metrics = devices.get(rec.device);
    if (!metrics) {
      metrics = new Map();
      devices.set(rec.device, metrics);
    }
    metrics.set(rec.metric, rec);
  });

  if (devices.size === 0) {
    els.grid.replaceChildren(els.topicEmpty);
    els.topicEmpty.hidden = false;
    return;
  }

  var frag = document.createDocumentFragment();
  [...devices.keys()].sort().forEach(function (device) {
    frag.appendChild(buildDeviceCard(device, devices.get(device)));
  });
  els.grid.replaceChildren(frag);
}

/* ---------------------------------- 표 ---------------------------------- */

function summarize(rec) {
  if (rec.json !== null && rec.json !== undefined) {
    try {
      return typeof rec.json === "string" ? rec.json : JSON.stringify(rec.json);
    } catch {
      return rec.payload;
    }
  }
  return rec.payload;
}

function buildRow(rec) {
  var tr = document.createElement("tr");

  var tdTime = document.createElement("td");
  tdTime.className = "time";
  tdTime.textContent = fmtTime(rec.ts_epoch);

  var tdTopic = document.createElement("td");
  tdTopic.className = "topic";
  tdTopic.textContent = rec.topic;

  var tdPayload = document.createElement("td");
  tdPayload.className = "payload";
  var full = summarize(rec);
  tdPayload.textContent = full.length > 180 ? full.slice(0, 177) + "…" : full;
  tdPayload.title = full;

  tr.append(tdTime, tdTopic, tdPayload);
  return tr;
}

function addEventRow(rec) {
  var empty = els.body.querySelector(".empty-row");
  if (empty) empty.remove();

  els.body.prepend(buildRow(rec));
  while (els.body.children.length > MAX_ROWS) {
    els.body.lastElementChild.remove();
  }
}

function rebuildTable() {
  var frag = document.createDocumentFragment();
  if (state.recent.length === 0) {
    var tr = document.createElement("tr");
    tr.className = "empty-row";
    var td = document.createElement("td");
    td.colSpan = 3;
    td.textContent = "수신 대기 중…";
    tr.appendChild(td);
    frag.appendChild(tr);
  } else {
    state.recent.slice(0, MAX_ROWS).forEach(function (rec) {
      frag.appendChild(buildRow(rec));
    });
  }
  els.body.replaceChildren(frag);
}

/* -------------------------------- 렌더 스케줄 ------------------------------- */

var renderQueued = false;

function scheduleRender() {
  if (renderQueued || state.paused) return;
  renderQueued = true;
  requestAnimationFrame(function () {
    renderQueued = false;
    if (state.paused) return;
    renderCards();
    renderKpis();
  });
}

function renderAll() {
  renderCards();
  renderKpis();
  rebuildTable();
}

/* ------------------------------- 레코드 반영 ------------------------------- */

function noteRecord(rec) {
  if (isCommandTopic(rec.topic)) return;

  var current = state.latest.get(rec.topic);
  if (!current || rec.ts_epoch >= current.ts_epoch) {
    state.latest.set(rec.topic, rec);
  }

  if (!state.lastEpoch || rec.ts_epoch > state.lastEpoch) {
    state.lastEpoch = rec.ts_epoch;
  }
  if (!state.lastReceivedEpoch || rec.received_epoch > state.lastReceivedEpoch) {
    state.lastReceivedEpoch = rec.received_epoch;
    state.lastSource = rec.source;
    state.lastSentAt = rec.sent_at;
  }
}

function applyRecord(rec) {
  if (!rec || rec.id === null || rec.id === undefined) return;
  if (isCommandTopic(rec.topic)) return;

  var isNew = !state.seen.has(rec.id);
  state.seen.add(rec.id);
  noteRecord(rec);

  if (!isNew) return;

  state.recent.unshift(rec);
  if (state.recent.length > MAX_ROWS) {
    var dropped = state.recent.pop();
    if (dropped) state.seen.delete(dropped.id);
  }

  if (state.paused) {
    state.dirty = true;
    return;
  }
  addEventRow(rec);
  scheduleRender();
}

function seedHistory(records) {
  if (!records.length) return;

  records.forEach(function (rec) {
    if (!rec || rec.id === null || rec.id === undefined) return;
    state.seen.add(rec.id);
    noteRecord(rec);
  });

  var byId = new Map();
  state.recent.forEach(function (rec) {
    byId.set(rec.id, rec);
  });
  records.forEach(function (rec) {
    byId.set(rec.id, rec);
  });
  state.recent = [...byId.values()]
    .sort(function (a, b) {
      return b.ts_epoch - a.ts_epoch || b.id - a.id;
    })
    .slice(0, MAX_ROWS);
  state.seen = new Set(state.recent.map(function (rec) { return rec.id; }));
}

/* -------------------------------- 추이 차트 ------------------------------- */

var SVG_NS = "http://www.w3.org/2000/svg";
var CHART_W = 760;
var CHART_H = 280;
var CHART_M = { top: 14, right: 16, bottom: 28, left: 46 };
var CHART_POINTS = 120;
var CHART_RANGES = [
  { seconds: 3600, label: "1시간" },
  { seconds: 21600, label: "6시간" },
  { seconds: 86400, label: "24시간" },
];
var CHART_METRICS = [
  { key: "temperature", title: "온도", unit: "°C" },
  { key: "humidity", title: "습도", unit: "%" },
];

var chartState = {
  rangeSeconds: CHART_RANGES[0].seconds,
  series: { temperature: [], humidity: [] },
  latest: { temperature: null, humidity: null },
  loading: false,
};

function svgEl(tag, attrs) {
  var el = document.createElementNS(SVG_NS, tag);
  Object.entries(attrs || {}).forEach(function (entry) {
    el.setAttribute(entry[0], String(entry[1]));
  });
  return el;
}

function fmtClock(epoch) {
  return new Date(epoch * 1000).toLocaleTimeString("ko-KR", {
    hour12: false,
    hour: "2-digit",
    minute: "2-digit",
  });
}

function fmtAxis(value) {
  if (Math.abs(value) >= 100) return value.toFixed(0);
  return value.toFixed(1).replace(/\.0$/, "");
}

async function refreshCharts() {
  if (!state.client || chartState.loading) return;
  chartState.loading = true;

  try {
    var until = Date.now();
    var sinceMs = until - chartState.rangeSeconds * 1000;

    await Promise.all(
      CHART_METRICS.map(async function (metric) {
        var topics = [];
        state.latest.forEach(function (rec) {
          if (rec.metric === metric.key) {
            topics.push({ topic: rec.topic, device: rec.device });
          }
        });

        var series = [];
        for (var i = 0; i < topics.length; i += 1) {
          var t = topics[i];
          var res = await state.client.rpc("mqtt_series", {
            p_topic: t.topic,
            p_since: new Date(sinceMs).toISOString(),
            p_until: new Date(until).toISOString(),
            p_points: CHART_POINTS,
          });
          if (res.error) continue;

          var points = (res.data || [])
            .map(function (p) {
              return {
                t: Date.parse(p.t) / 1000,
                avg: p.avg_value,
                min: p.min_value,
                max: p.max_value,
                n: p.n,
              };
            })
            .filter(function (p) {
              return Number.isFinite(p.t);
            });

          series.push({ topic: t.topic, device: t.device, points: points });
        }

        chartState.series[metric.key] = series;

        var newest = null;
        series.forEach(function (s) {
          var last = s.points[s.points.length - 1];
          if (last && Number.isFinite(last.avg)) {
            if (!newest || last.t > newest.t) newest = last;
          }
        });
        chartState.latest[metric.key] = newest ? newest.avg : null;

        renderChart(metric, series, sinceMs / 1000, until / 1000);
      }),
    );
  } finally {
    chartState.loading = false;
  }
}

function renderChart(metric, series, since, until) {
  var box = document.querySelector('[data-chart="' + metric.key + '"]');
  if (!box) return;

  var latestEl = document.getElementById("chart-latest-" + metric.key);
  var latestValue = chartState.latest[metric.key];
  if (latestEl) {
    latestEl.textContent =
      latestValue === null || latestValue === undefined
        ? "—"
        : fmtMetric(latestValue) + " " + metric.unit;
  }

  box.replaceChildren();

  var hasData = series.some(function (s) {
    return s.points.some(function (p) {
      return Number.isFinite(p.avg);
    });
  });
  if (!hasData) {
    var empty = document.createElement("p");
    empty.className = "chart-empty";
    empty.textContent = "선택한 범위에 저장된 데이터가 없습니다.";
    box.appendChild(empty);
    return;
  }

  if (series.length > 1) {
    var legend = document.createElement("div");
    legend.className = "chart-legend";
    series.forEach(function (s, index) {
      var item = document.createElement("span");
      item.className = "legend-item";
      var swatch = document.createElement("span");
      swatch.className = "legend-swatch";
      swatch.style.background = "var(--series-" + (index + 1) + ")";
      var name = document.createElement("span");
      name.textContent = s.device || s.topic;
      item.append(swatch, name);
      legend.appendChild(item);
    });
    box.appendChild(legend);
  }

  var lo = Infinity;
  var hi = -Infinity;
  series.forEach(function (s) {
    s.points.forEach(function (p) {
      [p.min, p.avg, p.max].forEach(function (v) {
        if (Number.isFinite(v)) {
          lo = Math.min(lo, v);
          hi = Math.max(hi, v);
        }
      });
    });
  });
  if (!Number.isFinite(lo) || !Number.isFinite(hi)) {
    lo = 0;
    hi = 1;
  }
  if (hi - lo < 1e-6) {
    var pad = Math.max(1, Math.abs(hi) * 0.05);
    lo -= pad;
    hi += pad;
  } else {
    var padding = (hi - lo) * 0.12;
    lo -= padding;
    hi += padding;
  }

  var W = CHART_W;
  var H = CHART_H;
  var top = CHART_M.top;
  var right = CHART_M.right;
  var bottom = CHART_M.bottom;
  var left = CHART_M.left;
  var plotW = W - left - right;
  var plotH = H - top - bottom;
  var span = Math.max(until - since, 1e-6);
  var x = function (t) {
    return left + ((t - since) / span) * plotW;
  };
  var y = function (v) {
    return top + (1 - (v - lo) / (hi - lo)) * plotH;
  };

  var svg = svgEl("svg", {
    viewBox: "0 0 " + W + " " + H,
    class: "chart-svg",
    role: "img",
    "aria-label": metric.title + " 추이 차트",
  });

  for (var i = 0; i <= 4; i += 1) {
    var value = lo + ((hi - lo) * i) / 4;
    var yy = y(value);
    svg.appendChild(
      svgEl("line", {
        x1: left,
        x2: W - right,
        y1: yy,
        y2: yy,
        class: "chart-grid",
      }),
    );
    var label = svgEl("text", {
      x: left - 8,
      y: yy + 3,
      class: "chart-axis",
      "text-anchor": "end",
    });
    label.textContent = fmtAxis(value);
    svg.appendChild(label);
  }

  for (var j = 0; j <= 4; j += 1) {
    var t = since + (span * j) / 4;
    var xLabel = svgEl("text", {
      x: x(t),
      y: H - 8,
      class: "chart-axis",
      "text-anchor": j === 0 ? "start" : j === 4 ? "end" : "middle",
    });
    xLabel.textContent = fmtClock(t);
    svg.appendChild(xLabel);
  }

  series.forEach(function (s, index) {
    var color = "var(--series-" + (index + 1) + ")";
    var valid = s.points.filter(function (p) {
      return (
        Number.isFinite(p.avg) &&
        Number.isFinite(p.min) &&
        Number.isFinite(p.max)
      );
    });
    if (valid.length === 0) return;

    var band = "M" + x(valid[0].t).toFixed(2) + "," + y(valid[0].max).toFixed(2);
    valid.forEach(function (p) {
      band += "L" + x(p.t).toFixed(2) + "," + y(p.max).toFixed(2);
    });
    for (var k = valid.length - 1; k >= 0; k -= 1) {
      band += "L" + x(valid[k].t).toFixed(2) + "," + y(valid[k].min).toFixed(2);
    }
    band += "Z";
    var bandEl = svgEl("path", { d: band, class: "chart-band" });
    bandEl.style.fill = color;
    svg.appendChild(bandEl);

    var line = "M" + x(valid[0].t).toFixed(2) + "," + y(valid[0].avg).toFixed(2);
    for (var m = 1; m < valid.length; m += 1) {
      line +=
        "L" + x(valid[m].t).toFixed(2) + "," + y(valid[m].avg).toFixed(2);
    }
    var lineEl = svgEl("path", { d: line, class: "chart-line" });
    lineEl.style.stroke = color;
    svg.appendChild(lineEl);

    var last = valid[valid.length - 1];
    var dot = svgEl("circle", {
      cx: x(last.t),
      cy: y(last.avg),
      r: 3,
      class: "chart-dot",
    });
    dot.style.fill = color;
    svg.appendChild(dot);
  });

  var cross = svgEl("line", {
    y1: top,
    y2: top + plotH,
    class: "chart-cross",
    visibility: "hidden",
  });
  svg.appendChild(cross);

  var overlay = svgEl("rect", {
    x: left,
    y: top,
    width: plotW,
    height: plotH,
    class: "chart-overlay",
    fill: "transparent",
  });
  svg.appendChild(overlay);

  var tip = document.createElement("div");
  tip.className = "chart-tip";
  tip.hidden = true;

  function pickNearest(points, target) {
    var best = null;
    var bestDiff = Infinity;
    points.forEach(function (p) {
      if (!Number.isFinite(p.avg)) return;
      var diff = Math.abs(p.t - target);
      if (diff < bestDiff) {
        bestDiff = diff;
        best = p;
      }
    });
    return best;
  }

  overlay.addEventListener("pointermove", function (event) {
    var rect = svg.getBoundingClientRect();
    if (!rect.width) return;
    var px = ((event.clientX - rect.left) / rect.width) * W;
    if (px < left || px > left + plotW) return;

    var target = since + ((px - left) / plotW) * span;
    cross.setAttribute("visibility", "visible");
    cross.setAttribute("x1", String(px));
    cross.setAttribute("x2", String(px));

    tip.replaceChildren();
    var time = document.createElement("div");
    time.className = "tip-time";
    time.textContent = fmtTime(target);
    tip.appendChild(time);

    var rows = 0;
    series.forEach(function (s, index) {
      var p = pickNearest(s.points, target);
      if (!p) return;
      var row = document.createElement("div");
      row.className = "tip-row";
      var swatch = document.createElement("span");
      swatch.className = "tip-swatch";
      swatch.style.background = "var(--series-" + (index + 1) + ")";
      var text = document.createElement("span");
      text.textContent =
        (s.device || s.topic) + " " + fmtMetric(p.avg) + " " + metric.unit;
      row.append(swatch, text);
      tip.appendChild(row);
      rows += 1;
    });

    if (rows === 0) {
      tip.hidden = true;
      return;
    }

    tip.hidden = false;
    tip.style.left = Math.min(88, Math.max(2, (px / W) * 100)) + "%";
  });

  overlay.addEventListener("pointerleave", function () {
    cross.setAttribute("visibility", "hidden");
    tip.hidden = true;
  });

  box.appendChild(svg);
  box.appendChild(tip);
}

document.querySelectorAll(".chip[data-range]").forEach(function (chip) {
  chip.addEventListener("click", function () {
    chartState.rangeSeconds = Number(chip.dataset.range);
    document.querySelectorAll(".chip[data-range]").forEach(function (other) {
      other.setAttribute("aria-pressed", String(other === chip));
    });
    var range = CHART_RANGES.find(function (item) {
      return item.seconds === chartState.rangeSeconds;
    });
    var label = document.getElementById("range-label");
    if (label && range) label.textContent = range.label;
    refreshCharts();
  });
});

/* ------------------------------- 데이터 로드 ------------------------------- */

async function loadInitial() {
  if (!state.client) return;

  try {
    var results = await Promise.all([
      state.client.from("mqtt_latest").select("*"),
      state.client
        .from("mqtt_messages")
        .select("*")
        .order("recorded_at_ms", { ascending: false })
        .limit(MAX_ROWS),
      state.client
        .from("mqtt_messages")
        .select("id", { count: "exact", head: true }),
      state.client
        .from("relay_commands")
        .select("*")
        .order("requested_at", { ascending: false })
        .limit(20),
    ]);

    var latestRows = (results[0].data || []).filter(function (row) {
      return !isCommandTopic(row.topic);
    });
    var historyRows = (results[1].data || []).filter(function (row) {
      return !isCommandTopic(row.topic);
    });
    var count = results[2].count;
    var commandRows = results[3].data || [];

    latestRows.forEach(function (row) {
      noteRecord(toRecord(row));
    });
    seedHistory(historyRows.map(toRecord));
    commandRows.forEach(noteCommand);
    if (typeof count === "number") state.total = count;

    renderAll();
    refreshCharts();
  } catch (error) {
    showToast("초기 데이터를 불러오지 못했습니다.");
  }
}

async function refreshCount() {
  if (!state.client || document.hidden) return;
  var res = await state.client
    .from("mqtt_messages")
    .select("id", { count: "exact", head: true });
  if (!res.error && typeof res.count === "number") {
    state.total = res.count;
    renderKpis();
  }
}

/* -------------------------------- 실시간 구독 ------------------------------- */

function subscribe() {
  if (!state.client || state.channel) return;

  state.channel = state.client
    .channel("mqtt-messages-live")
    .on(
      "postgres_changes",
      { event: "INSERT", schema: "public", table: "mqtt_messages" },
      function (payload) {
        if (payload && payload.new) applyRecord(toRecord(payload.new));
      },
    )
    .subscribe(function (status) {
      if (status === "SUBSCRIBED") setLive(true);
      else if (status === "CHANNEL_ERROR" || status === "TIMED_OUT") {
        setLive(false);
        showToast("실시간 연결에 문제가 있습니다. 재시도 중…");
      } else if (status === "CLOSED") setLive(false);
    });
}

function subscribeCommands() {
  if (!state.client || commandChannel) return;

  commandChannel = state.client
    .channel("mqtt-relay-commands")
    .on(
      "postgres_changes",
      { event: "*", schema: "public", table: "relay_commands" },
      function (payload) {
        if (payload && payload.new) noteCommand(payload.new);

        if (
          payload &&
          payload.eventType === "UPDATE" &&
          payload.new &&
          (payload.new.status === "acked" || payload.new.status === "failed")
        ) {
          var ok = payload.new.status === "acked";
          showToast(
            "릴레이 " +
              payload.new.relay +
              (ok ? " 명령 완료" : " 명령 실패") +
              (payload.new.detail ? " (" + payload.new.detail + ")" : ""),
          );
        }
      },
    )
    .subscribe();
}

/* --------------------------------- 시작/정지 -------------------------------- */

var timers = [];

function start() {
  if (state.started) return;
  state.client = window.session.getClient();
  if (!state.client) return;

  state.started = true;
  els.gate.classList.add("hidden");
  els.root.classList.remove("hidden");

  setLive(false);
  subscribe();
  subscribeCommands();
  loadInitial();

  timers.push(setInterval(refreshCount, COUNT_REFRESH_MS));
  timers.push(
    setInterval(function () {
      if (!document.hidden && !state.paused) refreshCharts();
    }, CHART_REFRESH_MS),
  );
  timers.push(setInterval(renderKpis, FRESHNESS_TICK_MS));
}

function stop() {
  if (!state.started) return;
  state.started = false;

  if (state.channel && state.client) {
    state.client.removeChannel(state.channel);
  }
  state.channel = null;

  if (commandChannel && state.client) {
    state.client.removeChannel(commandChannel);
  }
  commandChannel = null;
  relayCommands.clear();
  sendingCommands.clear();

  state.client = null;

  timers.forEach(clearInterval);
  timers = [];

  state.latest.clear();
  state.recent = [];
  state.seen.clear();
  state.lastEpoch = null;
  state.lastReceivedEpoch = null;
  state.lastSource = null;
  state.lastSentAt = null;
  state.total = 0;

  els.root.classList.add("hidden");
  els.gate.classList.remove("hidden");
}

/* --------------------------------- 컨트롤 --------------------------------- */

els.pauseBtn.addEventListener("click", function () {
  state.paused = !state.paused;
  els.pauseBtn.setAttribute("aria-pressed", String(state.paused));
  els.pauseBtn.textContent = state.paused ? "재개" : "일시정지";
  if (!state.paused) {
    renderAll();
    state.dirty = false;
  }
});

els.clearBtn.addEventListener("click", function () {
  state.recent = [];
  state.seen.clear();
  rebuildTable();
});

/* ---------------------------------- 테마 ---------------------------------- */

function applyTheme(mode) {
  if (mode === "light" || mode === "dark") {
    document.documentElement.dataset.theme = mode;
  } else {
    delete document.documentElement.dataset.theme;
  }
  els.themeBtn.textContent =
    mode === "dark" ? "☀" : mode === "light" ? "☾" : "◐";
}

var theme = "auto";
try {
  theme = localStorage.getItem("mqtt-dashboard-theme") || "auto";
} catch {
  // 사생활 보호 모드 등에서 localStorage 가 막힐 수 있습니다.
}
applyTheme(theme);

els.themeBtn.addEventListener("click", function () {
  theme = theme === "auto" ? "light" : theme === "light" ? "dark" : "auto";
  try {
    localStorage.setItem("mqtt-dashboard-theme", theme);
  } catch {
    // 저장이 막혀도 테마 전환 자체는 동작합니다.
  }
  applyTheme(theme);
});

/* ---------------------------------- 시작 ---------------------------------- */

window.addEventListener("DOMContentLoaded", function () {
  els.foot.textContent = "최근 " + MAX_ROWS + "건 표시 · Supabase Realtime INSERT 구독";

  window.session
    .init({ url: SUPABASE_URL, key: SUPABASE_KEY })
    .then(function (session) {
      if (window.siteNav) window.siteNav.setLoggedIn(!!session);
      if (session) start();
      else els.gate.classList.remove("hidden");
    })
    .catch(function () {
      els.gate.classList.remove("hidden");
      showToast("Supabase 초기화에 실패했습니다.");
    });

  window.session.onChange(function (snapshot) {
    if (window.siteNav) window.siteNav.setLoggedIn(snapshot.loggedIn);
    if (snapshot.loggedIn && !state.started) start();
    if (!snapshot.loggedIn && state.started) stop();
  });
});
