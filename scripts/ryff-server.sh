#!/bin/zsh
# Ryff 운영 서버 실행 (launchd가 이 스크립트를 켠다)
# - 맥이 잠들지 않게 caffeinate로 감싼다 (화면은 꺼져도 됨)
# - 포트는 .env.local의 PORT (없으면 4000)
set -e
cd "$(dirname "$0")/.."
export PATH="/opt/homebrew/bin:/usr/local/bin:/usr/bin:/bin:$PATH"
export NODE_ENV=production

PORT="$(grep -E '^PORT=' .env.local 2>/dev/null | tail -1 | cut -d= -f2 | tr -d '"' )"
PORT="${PORT:-4000}"

if [ ! -f .next/BUILD_ID ]; then
  echo "[ryff] 빌드가 없어 먼저 빌드합니다"
  npm run build
fi

exec caffeinate -i -s npx next start -p "$PORT"
