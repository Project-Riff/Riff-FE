#!/bin/zsh
# install-launchd.sh로 등록한 자동 실행을 끈다.
LABEL="com.ryff.server"
launchctl bootout "gui/$(id -u)/$LABEL" 2>/dev/null && echo "서버 중지" || echo "실행 중이 아님"
rm -f "$HOME/Library/LaunchAgents/$LABEL.plist" && echo "자동 실행 해제"
