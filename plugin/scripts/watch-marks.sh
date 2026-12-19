#!/bin/sh
# Claude Code monitor: prints one line per review the human sends to the agent from any board (or only
# DRAUGH_BOARD), and each line becomes a notification.
# Claude Code does not pass plugin options to monitors, so this reads DRAUGH_URL, DRAUGH_TOKEN,
# DRAUGH_EXE_DEV_TOKEN, and DRAUGH_BOARD from the environment the session started in.

if ! command -v draugh >/dev/null 2>&1; then
  PATH="${DRAUGH_INSTALL_DIR:-$HOME/.local/share/draugh}/bin:$PATH"
  export PATH
fi
if ! command -v draugh >/dev/null 2>&1; then
  echo "Draugh reviews are off. Install Draugh or add its bin directory to PATH, then restart Claude Code." >&2
  exit 0
fi

url="${DRAUGH_URL:-http://127.0.0.1:4242}"

# `draugh watch` returns when the stream ends or Draugh is down; reconnect so the monitor outlives a restart.
while :; do
  draugh watch --marks --url "$url" 2>/dev/null
  sleep 5
done
