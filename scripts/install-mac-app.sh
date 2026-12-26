#!/bin/sh
# Makes E.V. a real Mac app: ~/Applications/EV.app starts the companion (if needed) and opens EV in its own window.
# Optional: --login also starts the companion automatically when you log in (a LaunchAgent).
set -e
DIR="$(cd "$(dirname "$0")/.." && pwd)"
NODE="$(command -v node)"
[ -n "$NODE" ] || { echo "Node.js 20+ is required."; exit 1; }
APP="$HOME/Applications/EV.app"
mkdir -p "$HOME/Applications" "$HOME/Library/Logs"
cat > /tmp/ev-launcher.applescript <<APPLESCRIPT
set evDir to "$DIR"
set nodeBin to "$NODE"
try
  do shell script "curl -s -m 1 http://127.0.0.1:7777/bridge/status > /dev/null"
on error
  do shell script "cd " & quoted form of evDir & " && nohup " & quoted form of nodeBin & " companion/ev-companion.mjs > $HOME/Library/Logs/ev-companion.log 2>&1 &"
  delay 1
end try
do shell script "open -na 'Google Chrome' --args --app=http://127.0.0.1:7777/"
APPLESCRIPT
rm -rf "$APP"
osacompile -o "$APP" /tmp/ev-launcher.applescript
rm /tmp/ev-launcher.applescript
echo "Installed $APP. Open it from Launchpad or Spotlight (type EV)."

if [ "$1" = "--login" ]; then
  PLIST="$HOME/Library/LaunchAgents/dev.ev.companion.plist"
  mkdir -p "$HOME/Library/LaunchAgents"
  cat > "$PLIST" <<PL
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0"><dict>
  <key>Label</key><string>dev.ev.companion</string>
  <key>ProgramArguments</key><array><string>$NODE</string><string>$DIR/companion/ev-companion.mjs</string></array>
  <key>WorkingDirectory</key><string>$DIR</string>
  <key>RunAtLoad</key><true/>
  <key>KeepAlive</key><dict><key>SuccessfulExit</key><false/></dict>
  <key>ProcessType</key><string>Background</string>
  <key>LowPriorityIO</key><true/>
  <key>StandardOutPath</key><string>$HOME/Library/Logs/ev-companion.log</string>
  <key>StandardErrorPath</key><string>$HOME/Library/Logs/ev-companion.log</string>
</dict></plist>
PL
  launchctl unload "$PLIST" 2>/dev/null || true
  launchctl load "$PLIST"
  echo "The companion now starts at login. Remove with: launchctl unload $PLIST && rm $PLIST"
fi
