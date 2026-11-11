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

# 텔레그램
TELEGRAM_BOT_TOKEN=
TELEGRAM_ALLOWED_CHAT_IDS=       # 쉼표로 여러 개
TELEGRAM_API_BASE=               # 선택: 로컬 Bot API 서버
```
