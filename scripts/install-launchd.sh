#!/bin/zsh
# Ryff 서버를 로그인할 때 자동으로 켜고, 죽으면 다시 켜도록 등록한다.
# 되돌리기: scripts/uninstall-launchd.sh
set -e
ROOT="$(cd "$(dirname "$0")/.." && pwd)"
LABEL="com.ryff.server"
PLIST="$HOME/Library/LaunchAgents/$LABEL.plist"
LOG_DIR="$ROOT/storage/logs"
mkdir -p "$LOG_DIR" "$HOME/Library/LaunchAgents"
chmod +x "$ROOT/scripts/ryff-server.sh"

cat > "$PLIST" <<PLIST
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>Label</key><string>$LABEL</string>
  <key>ProgramArguments</key>
  <array><string>$ROOT/scripts/ryff-server.sh</string></array>
  <key>WorkingDirectory</key><string>$ROOT</string>
  <key>RunAtLoad</key><true/>
  <key>KeepAlive</key><true/>
  <key>ThrottleInterval</key><integer>10</integer>
  <key>StandardOutPath</key><string>$LOG_DIR/server.log</string>
  <key>StandardErrorPath</key><string>$LOG_DIR/server.err.log</string>
</dict>
</plist>
PLIST

launchctl bootout "gui/$(id -u)/$LABEL" 2>/dev/null || true
launchctl bootstrap "gui/$(id -u)" "$PLIST"
echo "등록 완료: $PLIST"
echo "로그: tail -f $LOG_DIR/server.log"
echo "재시작: launchctl kickstart -k gui/$(id -u)/$LABEL"
