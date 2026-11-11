#!/bin/zsh
# 코드 바꾼 뒤 운영 서버에 반영: 빌드 → 서버 재시작
# 대기열에 있던 작업은 재시작 후 자동으로 이어서 처리된다. (만드는 중이던 1개는 실패 처리되니 다시 실행)
set -e
cd "$(dirname "$0")/.."
export PATH="/opt/homebrew/bin:/usr/local/bin:$PATH"
npm run build
launchctl kickstart -k "gui/$(id -u)/com.ryff.server"
echo "재시작 완료"
