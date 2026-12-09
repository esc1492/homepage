---
paths:
  - "mqtt/**"
  - "api/mqtt-ingest.js"
  - "server/mqtt-core*"
---

# MQTT 대시보드 — `/mqtt`

> 루트 `CLAUDE.md` 의 해당 절을 그대로 옮긴 상세 문서입니다. `paths` 에 매칭되는 파일을
> 열 때만 로드됩니다. 요약 카드는 루트 `CLAUDE.md` 에 있습니다.

라즈베리파이(Pi)가 MQTT 브로커에서 받은 ESP32-S3 센서 메시지를 **배치 JSON**으로 POST하면,
Vercel 함수가 Supabase 에 저장하고 `/mqtt` 정적 페이지가 Realtime 으로 즉시 표시합니다.
Pi 로컬 대시보드(`esc1492/mqtt-dashboard`, Flask + SSE + SQLite)의 프론트를 Supabase Realtime 으로
포팅한 것입니다 (2026-12-02).

## 데이터 흐름

```text
ESP32-S3 ──publish──▶ mosquitto (Pi) ──subscribe──▶ Pi 포워더
                                                      │ POST 배치 JSON + x-ingest-token
                                                      ▼
                                        /api/mqtt-ingest (Vercel Function)
                                                      │ 검증: server/mqtt-core.mjs
                                                      ▼
                                        Supabase mqtt_messages
                                                      │ Realtime INSERT
                                                      ▼
                                        /mqtt (정적 UI, 로그인 필요)
```

## 파일

```text
mqtt/
  index.html        # 대시보드 마크업 (SiteNav + 로그인 게이트)
  app.js            # Supabase Realtime 구독·카드·KPI·SVG 차트·기록 표
  style.css         # Pi 대시보드 스타일 이식 (표면색만 parchment 로 조정)
api/mqtt-ingest.js  # 배치 수신 → PostgREST upsert
server/mqtt-core.mjs      # 순수 검증·정규화 (네트워크 없음)
server/mqtt-core.test.mjs # node --test (13개)
```

## 배치 계약 (schema_version 1)

```json
{
  "schema_version": 1,
  "source": "raspberrypi5",
  "sent_at": "2026-12-02T21:19:20+09:00",
  "messages": [
    {
      "device": "esp32-s3",
      "topic": "esp32-s3/temperature",
      "metric": "temperature",
      "kind": "measurement",
      "value": 25.4,
      "unit": "°C",
      "payload": "25.4",
      "recorded_at": "2026-12-02T21:19:12+09:00",
      "recorded_at_ms": 1796213952000
    },
    {
      "device": "esp32-s3", "topic": "esp32-s3/relay/1", "metric": "relay/1",
      "kind": "state", "value": null, "unit": null, "payload": "OFF",
      "recorded_at": "2026-12-02T19:14:09+09:00", "recorded_at_ms": 1796206449000
    }
  ]
}
```

- `device`·`metric` 는 **topic 에서 다시 계산해 검증**합니다. 계약에 적힌 값과 다르면 400.
- `kind="measurement"` 는 `value` 가 유한한 숫자여야 하고, `state` 는 `value: null`.
- 한 배치 최대 **500건**. 중복 `(topic, recorded_at_ms)` 는 코드에서 먼저 제거하고,
  DB 에서도 `unique` + `resolution=ignore-duplicates` 로 재전송에 안전합니다.
- ⚠️ **중복 키는 `recorded_at` 이 아니라 `recorded_at_ms`** 입니다. `recorded_at` 은 초 단위라
  같은 초에 두 메시지가 오면 하나가 조용히 버려집니다.

## 엔드포인트

```text
POST /api/mqtt-ingest
Content-Type: application/json
X-Ingest-Token: <MQTT_INGEST_TOKEN>

200 {"ok":true,"received":3}
400 형식 오류 · 401 토큰 불일치 · 405 GET 등 · 413 본문 초과 · 502 Supabase 실패
```

- Pi 는 Supabase 자격증명 없이 **공유 시크릿 하나**만 가집니다.
- 환경변수: `MQTT_INGEST_TOKEN`(필수) · `SUPABASE_SERVICE_ROLE_KEY`(필수)
- 새 Secret key(`sb_secret_…`)는 `apikey` 헤더로만 인증하고, 레거시 `service_role` JWT 는
  `Authorization: Bearer` 도 함께 보냅니다 (`api/mqtt-ingest.js` 의 분기).
- ⚠️ **Vercel 환경변수는 기존 배포에 소급되지 않습니다.** 추가/변경 후 Redeploy 가 필요합니다.

## Supabase

마이그레이션: `create_mqtt_messages_table`, `fix_mqtt_series_bucket_time`.

- `mqtt_messages(id, schema_version, source, sent_at, device, topic, metric, kind, value, unit,
  payload, recorded_at, recorded_at_ms, received_at)` — `unique (topic, recorded_at_ms)`
- `mqtt_latest` — `distinct on (topic) … order by recorded_at_ms desc` 뷰.
  `security_invoker = true` 라 조회자 RLS 가 적용됩니다.
- `mqtt_series(p_topic, p_since, p_until, p_points)` — 차트용 시간 버킷 avg/min/max.
  ⚠️ `t = p_since + bucket * (span / points) * interval '1 second'` 여야 합니다.
  초기 구현이 `bucket * interval '1 second'` 로 잘못 계산해 점이 전부 범위 시작에 몰렸습니다
  (2026-12-02 수정).
- RLS: `authenticated` 만 SELECT. INSERT 는 service role(함수)만. publication `supabase_realtime`
  에 테이블 등록.

## 대시보드 동작

- 로그인 게이트는 `shared/session.mjs` 재사용 — 인증 없으면 `#gate` 만 보입니다.
- `mqtt_latest`·최근 300행·count 로 초기화하고, `postgres_changes` INSERT 구독으로 갱신합니다.
- 카드는 `device` 별 묶음. `kind="state"` 는 `payload`("ON"/"OFF")를 상태 칩으로 그립니다.
- KPI 의 "Pi 상태"는 브로커 연결이 아니라 **마지막 수신 신선도**(30초 정상 / 120초 지연)입니다.
- 차트는 `metric` 이 `temperature`·`humidity` 인 토픽을 찾아 `mqtt_series` 를 호출하고
  15초마다 갱신합니다. 두 차트는 단위가 달라 y축을 공유하지 않습니다.

## 함정

- ⚠️ **자산 경로는 절대 경로**(`/mqtt/style.css`·`/mqtt/app.js`)입니다. `/mqtt`(슬래시 없음)로
  열면 상대 경로가 루트로 풀려 404 가 되고, CSS 가 없어 `hidden` 이 동작하지 않으며 스크립트도
  실행되지 않아 "데이터를 불러오는 중…" 상태로 멈춥니다 (2026-12-02 실제 발생 → `0eeca22`).
  로드 러너와 같은 이유입니다.
- 로컬 정적 서버에는 Vercel rewrite 가 없으므로 `/mqtt/`(슬래시 포함)로 엽니다.
- 로컬과 프로덕션은 오리진이 달라 Supabase 세션이 공유되지 않습니다. 로컬에서 한 번 로그인해야
  대시보드가 보입니다 (`/index.html` → 로그인 → `/mqtt/`).
- "저장된 메시지" 수는 30초마다 head count 로 갱신하고, 나머지 KPI 는 5초마다 다시 그립니다.
- 본문은 Vercel 함수 한도(4.5MB) 안에서만 받습니다. 배치 500건 제한과 함께 방어합니다.

## 릴레이 명령 (홈페이지 → Pi → ESP32)

`/mqtt` 페이지에서 ON/OFF를 누르면 Supabase `relay_commands` 에 pending 행이 생기고,
Pi(`commands.py`)가 2초마다 `/api/mqtt-commands` 로 당겨가 MQTT로 발행합니다.
Pi 는 Supabase 자격증명 없이 `MQTT_INGEST_TOKEN` 하나만 사용합니다.

```text
/mqtt 토글 ──INSERT(RLS own)──▶ relay_commands (pending)
                                      ▲
Pi ──GET /api/mqtt-commands───────────┘  pending → sent 선점
   └─ publish esp32-s3/relay/1/set "ON"
      ESP32 상태 회신 확인 → POST /api/mqtt-commands/ack
                                      │
/mqtt ◀── Realtime INSERT/UPDATE ─────┘
```

- 마이그레이션: `docs/migrations/2026-12-09-relay-commands.sql`
  (`relay_commands` 테이블 + RLS + Realtime publication).
- `GET /api/mqtt-commands?device=esp32-s3` — `x-ingest-token` 검증 후, 만료된 pending 을
  `expired` 로 정리하고 남은 pending 을 `sent` 로 선점(PATCH, `status=eq.pending`)해 반환합니다.
  조건부 PATCH 라 동시 호출에도 같은 명령을 두 번 반환하지 않습니다.
- `POST /api/mqtt-commands/ack` — `{id, status: acked|failed|expired, result_state, detail}`.
  같은 ack 재전송에 안전(idempotent)합니다.
- 형식 검증은 `server/relay-core.mjs`(순수, 네트워크 없음), 테스트는
  `server/relay-core.test.mjs`.
- 페이지: 로그인 사용자만 INSERT/자신의 행 SELECT(RLS). 명령이 pending/sent 인 동안
  버튼을 비활성화하고 상태를 표시하며, Realtime UPDATE 로 acked/failed 토스트를 띄웁니다.
  테이블이 아직 없어도 초기 조회는 `data || []` 로 조용히 무시됩니다.
- Pi 쪽은 `MQTT_COMMAND_URL` 설정 후 `sudo systemctl restart mqtt-dashboard`.
  토큰은 `MQTT_EXPORT_TOKEN` 을 재사용하고, ack URL 기본값은 `<url>/ack` 입니다.

## 검증

```bash
node --test server/mqtt-core.test.mjs      # 13개
npm test                                   # 루트 전체 (server/*.test.mjs 포함)

# 수신 확인 (토큰은 Vercel 환경변수에서 꺼내 쓰고, 셸 기록에 남기지 않도록 주의)
curl -s -X POST https://homepage-dwkim.vercel.app/api/mqtt-ingest \
  -H 'content-type: application/json' -H "x-ingest-token: $TOKEN" \
  --data-binary @batch.json
```

- 핸들러 내부(네트워크)는 `globalThis.fetch` 를 가로채는 일회성 하네스로 확인한 뒤 지웁니다
  (검증 당시 401/400/405/200/502 와 PostgREST URL·헤더·본문 형태를 확인).
- 실제 Pi 데이터는 `select count(*) from mqtt_messages` 와 `mqtt_latest` 로 확인합니다.
- 검증 데이터를 넣었다면 `source` 를 구분해 두고 **반드시 삭제**하십시오.
