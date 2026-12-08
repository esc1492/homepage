---
paths:
  - "board-src/**"
  - "board/**"
---

# 게시판 — `/board`

> 루트 `CLAUDE.md` 의 해당 절을 그대로 옮긴 상세 문서입니다. `paths` 에 매칭되는 파일을
> 열 때만 로드됩니다. 요약 카드는 루트 `CLAUDE.md` 에 있습니다.


velog 스타일 글 게시판입니다. 앨범(사진 피드)과 **별도 앱**이고 데이터도 분리되어 있습니다 (2026-11-06 추가).

- **소스**: `board-src/` (Vite + React 19 + react-router 7 + react-markdown)
- **서빙**: `board/` — 빌드 산출물. Vercel은 빌드하지 않으므로 **이 폴더가 실제 배포본**
- **경로**: `https://homepage-dwkim.vercel.app/board` (바로가기 드롭다운 **앨범 바로 아래 '게시판'**, `data-link="/board"` → 새 탭)
- **테이블**: `board_posts(id, user_id, username, title, body, tags text[], created_at, updated_at)` + RLS 4개(SELECT 전체 / INSERT·UPDATE·DELETE 작성자). SQL 은 `moment/supabase_setup.sql` 6절
- **인증**: 앨범과 같은 Supabase 프로젝트·세션. 로그인 전에는 AuthPage 만 보여줍니다. 같은 오리진이라 홈페이지 로그인과 세션이 공유됩니다
- **상단 내비게이션**: 앨범과 같은 SiteNav **복사본**(`board-src/src/components/SiteNav.jsx` + `index.css`)을 씁니다 — 햄버거가 바로가기 메뉴를 엽니다 (2026-11-09 추가). 공유 module(`shared/sitenav.mjs`)이 아니므로, 메뉴를 고치면 **`shared/`·`moment/`·`board-src/` 세 곳**을 함께 봐야 합니다
- **문 아이콘은 앱을 닫습니다** (`window.close()` → 실패 시 `/`). 이 앱은 내부 라우트가 있어 화면 이동마다 히스토리가 쌓이므로 `history.back()` 으로는 앱이 닫히지 않고 **목록→글→목록을 되짚어 가기만 합니다** (2026-11-09 실제 발생 → 수정). 앨범도 같은 처리입니다
- **에디터**: `board-src/src/components/MarkdownEditor.jsx` — 마크다운 툴바·미리보기·이미지 다중 업로드. `MarkdownView` 로 본문을 렌더합니다 (앨범 앱과 코드가 같지만 **복사본**이므로 한쪽을 고치면 다른 쪽도 확인하십시오)
- **개행**: `MarkdownView` 의 `remarkPlugins={[remarkGfm, remarkBreaks]}` 에서 `remark-breaks` 가 **한 번 누른 엔터를 `<br>`** 로 렌더합니다. 마크다운 규격 기본값은 soft break 라 미리보기·본문에서 줄이 붙어 나옵니다 (2026-11-06 실제 발생 → 수정). 앨범 `MarkdownView` 도 같은 설정입니다
- **이전·다음 글**: 글 상세 하단의 두 카드(← 이전 포스트 / 다음 포스트 →). `fetchAdjacentBoardPosts` 가
  `created_at` 기준으로 **이전 = 더 오래된 글, 다음 = 더 최근 글**을 각각 limit 1 로 조회합니다(2026-11-10).
  목록이 최신순이라 "이전 글"이 목록에서 아래쪽 항목입니다. 480px 이하에서는 두 카드를 세로로 쌓습니다.
  인접 글 조회가 실패해도 본문 표시는 막지 않고 카드만 생략합니다
- 이미지는 앨범과 같은 `photos` 버킷의 `${userId}/board/` 아래에 올리고, HEIC 는 `lib/heic.js` 가 JPEG 로 바꿉니다
- 라우트는 `basename="/board"` 아래라 `vercel.json` 의 `/board/:path*` rewrite 로 새로고침이 됩니다

## ⚠️ 에디터 — 커서·스크롤·이미지 삽입 (2026-12-08)

`MarkdownEditor.jsx` 의 선택 복원 effect 와 이미지 업로드 삽입 규칙입니다. 앨범
(`moment/src/components/MarkdownEditor.jsx`)에 **같은 코드의 복사본**이 있으므로 두 파일을 함께
고쳐야 합니다.

- ⚠️ **선택 복원은 `focus({ preventScroll: true })` 뒤에 `setSelectionRange`** 입니다. textarea 가
  blur 된 상태에서 값을 바꾸면 커서가 잠시 문서 끝으로 가고, 이어지는 `focus()` 가 그 위치로
  스크롤해 편집 상자가 맨 아래로 뛰었습니다 (커밋 `803eced`). `setSelectionRange` 는 커서만 옮기고
  **스크롤은 되돌리지 않습니다** (Chrome). 포커스 순서를 바꾸지 않고 스크롤만 막은 이유는 iOS
  사파리에서 `focus()` 가 미리 잡아 둔 선택을 덮어쓸 수 있어서입니다.
- 이 증상은 **편집 상자 높이를 넘는 긴 글에서만** 보입니다 — 짧은 글로 재현하면 "재현 안 됨"으로
  오판합니다. Chromium/Blink 에서 재현되고 WebKit 에서는 재현되지 않았습니다.
- **이미지 삽입 위치**: 업로드 중 본문이 바뀌었으면 **최신 커서**, 본문이 그대로면 **파일 선택기
  직전 위치**. 항상 최신 커서를 쓰면 파일 선택기가 커서를 흔들었을 때 엉뚱한 곳에 들어갑니다
  (커밋 `3b2e634`).
- 업로드 중 입력은 막지 않습니다 — 삽입 시점에 본문·커서를 다시 읽으므로 유실되지 않습니다.

## ⚠️ 빌드 산출물을 커밋하므로 소스 수정 시 재빌드 필수

```sh
cd board-src && npm test      # 순수 로직 단위 테스트 16개 (markdownEdit · markdown)
cd board-src && npm run build # → repo 루트 board/ 갱신 (vite.config.js의 outDir)
```

**`board/`을 커밋하지 않으면 배포본이 소스와 어긋납니다.** Supabase 키는 `board-src/.env.local` 에서 빌드 시 번들에 인라인됩니다(`moment/.env.local` 과 같은 값).
