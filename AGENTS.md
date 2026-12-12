# AGENTS

Always use polite/formal Korean (존댓말, 하십시오체). **사용자를 부를 때는 "동완님"을 씁니다.**

이 파일은 Claude 외 에이전트용 **요약**입니다. 상세·최근 결정의 정본은 `CLAUDE.md` 이며,
둘이 어긋나면 `CLAUDE.md` 를 우선합니다.

## What this repo is

Korean personal start page (`index.html`) + Vercel 로 서빙되는 앱 11종:

- 앨범 `/album` · 게시판 `/board`
- 게임 5종 `/tetris` · `/arkanoid` · `/minesweeper` · `/sudoku` · `/lode-runner`
- 챗봇 `/chat` · OCR `/ocr` · VOCA `/voca` · MQTT `/mqtt`

- 정적 홈페이지: `index.html` (~1450 lines, pure HTML/CSS/JS, 빌드 없음)
- **빌드 산출물을 커밋하는 앱 5곳**: `moment/`→`album/`, `board-src/`→`board/`,
  `tetris-src/`→`tetris/`, `arkanoid-src/`→`arkanoid/`, `minesweeper-src/`→`minesweeper/`
- **소스 = 서빙(빌드 없음)**: `sudoku/`, `lode-runner/`, `mqtt/`, `chat/`, `ocr/`, `voca/index.html`
- Vercel Functions: `api/*.js` 6개 진입점 + 공유 seam `server/`
- Streamlit 판(`*_streamlit.py`·`chatbot_app.py`·`ocr_app.py`·`voca/*.py`)은 **보관용**이며 서빙하지 않습니다

## Key commands

```sh
# 루트 테스트 — shared/ · server/ · sudoku/ · lode-runner/ 의 순수 로직
npm test

# 정적 페이지 로컬 확인 (repo 루트에서)
python3 -m http.server 8080   # /index.html · /chat/ · /ocr/ · /voca/ · /sudoku/ · /lode-runner/ · /mqtt/

# 빌드 5곳 — 소스를 고치면 산출물을 재빌드해 커밋합니다
cd moment && npm run build                    # album/ 갱신 (Vite)
cd board-src && npm test && npm run build     # board/ 갱신 (Vite)
cd tetris-src && npm test && npm run build    # tetris/ 갱신 (Next, 31개)
cd arkanoid-src && npm test && npm run build  # arkanoid/ 갱신 (Next, 47개)
cd minesweeper-src && npm test && npm run build  # minesweeper/ 갱신 (Next, 17개)

# 개발 서버 — base/basePath 때문에 주소에 앱 이름이 붙습니다
cd board-src && npm run dev        # http://localhost:5173/board/
cd moment && npm run dev
cd tetris-src && npm run dev       # http://localhost:3000/tetris
cd arkanoid-src && npm run dev     # http://localhost:3000/arkanoid
cd minesweeper-src && npm run dev  # http://localhost:3000/minesweeper

# Vercel 함수 로컬 확인
vercel dev
```

정적 페이지에는 테스트·linter·빌드가 없습니다. 게임 3종(Next)·`board-src`·`moment` 는 각자
`npm test` 를 가지며, 루트 `npm test` 는 위 4개 디렉터리의 순수 로직 테스트를 돌립니다.

## Architecture

### Main page (`index.html`, ~1450 lines)
- Vanilla HTML/CSS/JS — no framework, no build
- CSS custom properties for design tokens (light theme, warm ivory — `DESIGN.md`)
- Responsive: 메인+사이드바 2열 → 1열 at 768px
- Cards: Weather | Personal Todos | Family Todos
- **주식/뉴스 카드 제거됨** — `data.json` 미사용 (레거시)

### Shared modules (`shared/`)
- `sitenav.mjs` — 서브 페이지 9곳의 상단 내비게이션 (홈 `.nav` 는 별도 변형이라 제외)
- `session.mjs` — 5개 페이지(`index`·`chat`·`ocr`·`voca`·`mqtt`)의 Supabase 부트스트랩·세션·토큰 주입·`localStorage.loggedIn`
- `game-audio.mjs` — 테트리스·알카노이드 효과음 (테마곡 포함)
- Next 3곳은 `scripts/sync-shared.mjs` 가 build 전에 `shared/` 를 각 프로젝트로 복사합니다 (복사본은 gitignore)

### Auth (Supabase email/password)
- Supabase Auth 이메일/비밀번호 로그인 — 고정 이메일 `dwkim1492@gmail.com`
- supabase-js v2 CDN 로드, `index.html` 에 `SUPABASE_URL`/`SUPABASE_KEY` 인라인 (publishable key 는 노출 허용)
- 가족 할일: 로그인 후 Supabase `todos` 테이블 사용 (RLS: authenticated)
- 세션 상태는 `shared/session.mjs` 가 소유하며, index 는 `applyAuthState` 로 `isAuthed` 표시만 합니다

### Data pipeline (레거시 — 프론트 미사용)
```
fetch.py (stdlib only) → data.json
```
- `index.html` 이 `data.json` 을 소비하지 않습니다 (주식/뉴스 카드 제거). `fetch.py` 는 보관/재개발용
- `data.json` 은 커밋하지 않습니다 (`.gitignore`). `fetch.py` 는 `urllib`·`json`·`re`·`html` 만 사용
- 주기 갱신 워크플로(`.github/workflows/update-stocks.yml`)는 제거됐습니다

### Album SPA (`moment/` → `album/`)
- **빌드가 있는 5곳 중 하나**. Vite + React 19 + react-router 7 + @supabase/supabase-js v2
- `moment/vite.config.js`: `base: "/album/"`, `build.outDir: "../album"`, `emptyOutDir: true`
- 소스 수정 후 **반드시** `cd moment && npm run build` → `album/` 재생성 → 커밋 (Vercel 은 빌드하지 않음)
- 홈페이지와 **같은 Supabase 프로젝트**를 쓰며, 같은 origin 이라 로그인 세션이 자동 공유됩니다

### Board SPA (`board-src/` → `board/`)
- Vite + React. `base: "/board/"`, 산출물은 `board/` 로 커밋. 소스 수정 후 재빌드 필수
- 수정 전 `.claude/rules/apps/board.md` 를 읽으십시오 (상단 내비는 `shared/` 사본)

## 보관용 Streamlit 앱 (미사용 — 서빙은 Vercel)

과거에 Streamlit 으로 서빙했던 앱들입니다. 지금은 Vercel(정적 UI + `api/*.js`)이 서빙하며,
`*_streamlit.py`·`chatbot_app.py`·`ocr_app.py`·`voca/*.py` 는 **보관용**입니다.
과거 패턴은 `st.set_page_config()` + 커스텀 CSS + `components.v1.html(GAME_HTML, height=...)` 였고,
효과음은 base64 data URI 로 넣었습니다. 현재 오디오는 `shared/game-audio.mjs` 와 각 게임의
`audio/` 자산을 씁니다.

## Existing apps

| Path | What |
|------|------|
| `index.html` | Main start page (~1450 lines, vanilla) |
| `moment/` → `album/` | 앨범 — 사진 게시판 SPA. 소스 `moment/`, 서빙 `album/` (`/album`) |
| `board-src/` → `board/` | 게시판 — velog 스타일 SPA. 소스 `board-src/`, 서빙 `board/` (`/board`) |
| `tetris-src/` → `tetris/` | 테트리스 — Next.js 정적 export (`/tetris`) |
| `arkanoid-src/` → `arkanoid/` | 알카노이드 — Next.js 정적 export (`/arkanoid`) |
| `minesweeper-src/` → `minesweeper/` | 지뢰찾기 — Next.js 정적 export (`/minesweeper`) |
| `sudoku/` | 스도쿠 — 정적 UI + 순수 로직 `sudoku/core.mjs` (`/sudoku`) |
| `lode-runner/` | 로드 러너 — 정적 UI + `lode-runner/core.mjs` + `levels/levels.json` (`/lode-runner`) |
| `chat/` + `api/chat.js` | 챗봇(미키) — Vercel 함수 + 정적 UI (`/chat`) |
| `ocr/` + `api/ocr.js` | OCR 텍스트 추출 (Naver Clova OCR + 번역) (`/ocr`) |
| `voca/index.html` + `api/voca.js` | 영단어 학습 (Google Sheets 편집 + DeepSeek 추출) (`/voca`) |
| `mqtt/` + `api/mqtt-ingest.js` | MQTT 센서 대시보드 — Vercel 함수 + 정적 UI + Supabase Realtime (`/mqtt`) |
| `tetris_streamlit.py` | 테트리스 Streamlit 판 — **보관용** |
| `arkanoid_streamlit.py` | 알카노이드 Streamlit 판 — **보관용** |
| `chatbot_app.py` | 챗봇 Streamlit 판 — **보관용** |
| `ocr_app.py` | OCR Streamlit 판 — **보관용** |
| `voca/*.py` | VOCA Streamlit 판 — **보관용** |

## Vercel Functions

서버 함수 진입점은 **여섯**입니다 — `api/chat.js`·`api/ocr.js`·`api/voca.js`·
`api/mqtt-ingest.js`·`api/mqtt-commands.js`·`api/mqtt-commands/ack.js`.
공통 관심사(인증·HTTP·config·순수 core)는 `server/` 에 있습니다 (`docs/adr/0005-server-seam.md`).

- `vercel.json` 은 `framework: null` + `outputDirectory: "."` 인 정적 배포지만, **`api/` 는 함께 빌드**됩니다
- 라우팅: 파일마다 별도 함수 (예: `api/chat.js` → `/api/chat`, `api/mqtt-commands/ack.js` → `/api/mqtt-commands/ack`)
- 인증: `chat`·`ocr`·`voca` 는 Supabase 토큰(`Authorization: Bearer`)을 검증하고,
  `mqtt-ingest`·`mqtt-commands` 는 `X-Ingest-Token` 을 검증합니다
- `voca` 는 시트 **쓰기** 권한 때문에 이메일·스프레드시트 ID 허용목록을 한 겹 더 둡니다 (미설정 시 전부 거부)
- 형식: `export default { async fetch(request) {...} }`
- `.vercelignore` 의 `*.py` 는 **하위 모든 디렉터리에 적용**되므로 파이썬으로 함수를 쓰면 조용히 누락됩니다
- MQTT: `MQTT_INGEST_TOKEN`·`SUPABASE_SERVICE_ROLE_KEY` 환경변수가 필요하며, 변경 후 Redeploy 해야 합니다

### Routing / deployment notes
- `vercel.json` 의 `rewrites` 가 `/앱`·`/앱/*` → `/앱/index` 로 보냅니다. **destination 에 `.html` 금지**
  (`cleanUrls: true` 때문에 매칭되지 않아 404)
- 새 Next.js 소스 폴더를 만들면 `.vercelignore` 제외 목록에 반드시 넣으십시오 (빠지면 소스가 그대로 서빙됨)
- Vercel CLI 배포는 git 이 아니라 로컬 작업 트리를 업로드합니다 (untracked 파일 주의)

## Server

```sh
python3 server.py              # 정적 파일 서버, :8080
./start.sh                     # 위와 같음 (start/stop)
./start.sh --stop              # :8080 종료
```

## Config files
- `.streamlit/config.toml` — headless mode, XSRF off (보관용 Streamlit 앱용)
- `.devcontainer/devcontainer.json` — Codespaces, `python3 server.py` 를 :8080 에서 실행
- `.env.local` (gitignored) — `NEXT_PUBLIC_*` 예약용이며 정적 사이트는 사용하지 않습니다
- `.vercelignore` — 빌드 소스·테스트·문서 제외. `shared/` 는 제외하지 마십시오

## Memory
- `memory/user_preferences.md` — 커뮤니케이션 선호 (호칭, 존댓말)
- `memory/MEMORY.md` — memory index
