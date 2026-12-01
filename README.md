# Ryff-FE

## 자동화 운영 가이드

찍은 영상 → 릴스 완성 → 인스타 게시까지 사람 손을 최소로 쓰는 흐름입니다.

```
폰(텔레그램 봇 / /admin/m)  ─┐
PC(/admin/shortform-studio) ─┴→ 대기열(한 번에 1개) → 렌더링 → 게시 방식에 따라
                                                     ├ 확인 후 게시: 미리보기 + 본문 수정 → 버튼으로 게시/예약
                                                     ├ 바로 게시
                                                     └ 다음 시간대 예약 → 스케줄러가 시간 되면 게시
                                                   게시 후 6시간마다 성과 수집 → 다음 본문 프롬프트에 반영
```

### 1. 인스타 계정 연결

1. 인스타 계정을 **비즈니스/크리에이터**로 바꾸고 (Facebook 로그인 방식이면) 페이스북 페이지와 연결
2. Meta 개발자 앱 생성 → `instagram_content_publish`, `instagram_basic`(또는 `instagram_business_basic`), 성과 수집용 `instagram_manage_insights` 권한
3. 장기 액세스 토큰과 인스타 계정 ID(숫자) 발급
4. `/admin/instagram` → 계정 추가 (토큰으로 실제 조회해서 확인 후 저장)
   - 또는 `.env.local`에 `INSTAGRAM_ACCESS_TOKEN`, `INSTAGRAM_USER_ID`를 넣으면 첫 실행 때 "기본 계정"으로 들어감
   - 매장별로 계정을 여러 개 등록하고 업로드할 때 고를 수 있음

토큰은 `storage/instagram/accounts.json`(git 제외, 권한 600)에 저장되고 하루 한 번 자동 갱신됩니다.
- Instagram 로그인 토큰: 자동으로 60일 연장
- Facebook 로그인 토큰: `INSTAGRAM_APP_ID`, `INSTAGRAM_APP_SECRET`이 있어야 갱신. 페이지 토큰처럼 만료가 없는 토큰이면 갱신 불필요

### 2. 게시 방식

업로드할 때(스튜디오·모바일·텔레그램) 고르고, 안 고르면 `INSTAGRAM_AUTO_PUBLISH` 기본값을 따릅니다.

| 값 | 동작 |
|---|---|
| `manual` (기본) | 완성 후 사람이 본문 확인·수정하고 게시/예약 |
| `now` | 완성되자마자 게시 |
| `slot` | `INSTAGRAM_PUBLISH_SLOTS`(기본 `12:00,18:30`) 중 다음 시간대에 예약 |

본문의 `(상세 주소 입력)`, `(영업 시간 및 휴무일)` 자리는 게시할 때 입력한 주소·영업시간으로 채워지고, 값이 없으면 그 줄이 빠집니다.

### 3. 폰에서 올리기

**텔레그램 봇**
1. @BotFather에서 봇 생성 → `TELEGRAM_BOT_TOKEN`
2. 서버를 켜고 봇에게 `/id` → 나온 채팅 ID를 `TELEGRAM_ALLOWED_CHAT_IDS`에 넣고 서버 재시작 (등록 안 된 채팅은 사용 불가)
3. 영상을 보내면 끝. 여러 개를 앨범으로 보내면 합쳐짐. 캡션에 `주소: ...`, `게시: 바로` 등을 적으면 반영 (`/help`)
4. 완성되면 영상 + 본문 + [바로 게시] [예약] [본문 수정] 버튼이 옴
- 텔레그램 클라우드 봇은 **20MB 넘는 영상을 받을 수 없음**. 일반 영상으로 보내면 텔레그램이 압축해줌. 원본이 필요하면 `/admin/m` 사용 (또는 로컬 Bot API 서버를 띄우고 `TELEGRAM_API_BASE` 설정)

**모바일 웹 (`/admin/m`)**
- 폰 브라우저로 로그인 → 홈 화면에 추가하면 앱처럼 쓸 수 있음
- 안드로이드: 홈 화면에 추가한 뒤 갤러리에서 영상 공유 → "Ryff 업로드" 선택하면 바로 채워짐 (iOS는 공유 대상 미지원 → 화면에서 고르기)
- 업로드 진행률, 렌더링 진행 상황, 완성 후 본문 수정·게시까지 폰에서 가능
- HTTPS가 필요하므로 아래 터널로 접속

### 빠르게 만들기 (`/admin`, 관리자 첫 화면)

자막·썸네일 등을 처음부터 직접 정하려면 **세세하게 만들기**(`/admin/shortform-studio`)를 쓴다.

여러 가게에서 찍은 영상을 길이·개수 상관없이 섞어서 전부 넣고 **알아서 나눠서 만들기**를 누르면:
1. 영상마다 장면 몇 장을 뽑아 Gemini가 간판·인테리어·메뉴·그릇을 보고 같은 가게끼리 묶음 (촬영 위치·시간은 참고)
2. 가게 수만큼 작업이 생겨 대기열로 (10개 넣었는데 3곳이면 결과물 3개)
3. AI 분류가 안 되면 촬영 위치·시간으로 나누고, 그것도 없으면 멈추고 [다시 분류] 버튼을 보여줌 (한 덩어리로 합치지 않음)

결과마다 완성본과 **컷편집본(자막·나레이션·워터마크 없는 영상)** 을 받을 수 있습니다. (스튜디오·모바일·텔레그램 동일)

### 안전장치

- **관리자 알림**(텔레그램 `TELEGRAM_ADMIN_CHAT_IDS`, 없으면 허용 채팅 전체): 영상 제작 실패, 예약 게시 실패, 토큰 갱신 실패·만료 임박, 고객 승인/수정 요청, 자동 게시 중단
- **게시 전 릴스 규격 검사**: 길이 3초~15분, 300MB, H.264/HEVC + AAC, 23~60fps 등. 안 맞으면 자동 게시를 멈추고 알림
- **고객 확인 링크** (`/review/<토큰>`, 로그인 불필요): 사장님이 영상·본문을 보고 승인/수정 요청. 승인 전에는 예약 시간이 와도 게시 안 함. 링크 전체 주소를 만들려면 `PUBLIC_BASE_URL` 설정
- **계정별 최적 시간대**: 게시 3일 지난 릴스가 8개 이상 쌓이면 조회수 좋은 시간대로 예약
- **자동 정리** (하루 한 번): 원본·중간 파일 7일, 완성본·컷편집본은 게시 후 30일(미게시 90일), 게시 끝난 Blob 사본 1일. 예약·고객 확인 중인 작업은 제외. `RYFF_AUTO_CLEANUP=off`로 끌 수 있고, 관리 화면에서 미리보기·즉시 실행
- 동시 제작 개수: `RYFF_QUEUE_CONCURRENCY` (기본 1, 8GB 맥 권장)
- 테스트: `npm test`

### 4. 이 맥을 서버로 쓰기

```bash
npm run build
./scripts/install-launchd.sh     # 로그인 시 자동 실행 + 죽으면 재시작 + 잠자기 방지
./scripts/deploy.sh              # 코드 바꾼 뒤: 빌드 + 재시작
./scripts/uninstall-launchd.sh   # 자동 실행 해제
tail -f storage/logs/server.log  # 로그
```

외부(폰)에서 접속하려면 Cloudflare Tunnel 권장 (포트 개방·고정 IP 불필요, HTTPS 자동):

```bash
brew install cloudflared
cloudflared tunnel login
cloudflared tunnel create ryff
cloudflared tunnel route dns ryff admin.<도메인>
cloudflared tunnel run --url http://localhost:4000 ryff   # 상시 실행은: sudo cloudflared service install
```

- 작업은 대기열로 한 번에 하나씩 렌더링됩니다. 서버가 재시작돼도 대기 중이던 작업은 이어서 처리되고, 렌더링 중이던 1개만 실패로 표시됩니다.
- 운영 모드에서는 새로 만든 결과물(`/ryff-jobs/*`)을 `/api/files/ryff-jobs`가 서빙합니다.
- 결과물 URL(`/ryff-jobs/<작업ID>/...`)은 로그인 없이 열립니다. 작업 ID가 추측하기 어려운 랜덤 값이라 링크를 아는 사람만 볼 수 있습니다.

### 환경변수 모음 (`.env.local`)

```
# AI (Gemini)
GEMINI_API_KEY=
GEMINI_MODEL=                    # 선택: 기본 gemini-flash-latest (모델이 막히면 여기서 교체)

# 인스타
INSTAGRAM_ACCESS_TOKEN=          # 선택: 첫 실행 때 기본 계정으로 등록
INSTAGRAM_USER_ID=
INSTAGRAM_GRAPH_HOST=            # Instagram 로그인 토큰이면 graph.instagram.com
INSTAGRAM_APP_ID=                # Facebook 로그인 토큰 자동 갱신용
INSTAGRAM_APP_SECRET=
INSTAGRAM_AUTO_PUBLISH=manual    # manual | now | slot
INSTAGRAM_PUBLISH_SLOTS=12:00,18:30
INSTAGRAM_GRAPH_VERSION=v24.0
BLOB_READ_WRITE_TOKEN=           # 인스타가 영상을 내려받을 공개 URL용 (필수)

# 운영
PUBLIC_BASE_URL=                 # 터널 도메인 (고객 확인 링크용)
RYFF_AUTO_CLEANUP=               # off면 자동 정리 중지
RYFF_KEEP_SOURCE_DAYS=7
RYFF_KEEP_FINAL_DAYS=30
RYFF_KEEP_UNPUBLISHED_DAYS=90
RYFF_QUEUE_CONCURRENCY=1

# 텔레그램
TELEGRAM_BOT_TOKEN=
TELEGRAM_ADMIN_CHAT_IDS=         # 관리자 알림 받을 채팅 (없으면 허용 채팅 전체)
TELEGRAM_ALLOWED_CHAT_IDS=       # 쉼표로 여러 개
TELEGRAM_API_BASE=               # 선택: 로컬 Bot API 서버
```
