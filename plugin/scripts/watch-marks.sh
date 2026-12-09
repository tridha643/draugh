#!/bin/sh
# Claude Code monitor: prints one line per review the human sends to the agent from any board (or only
# DRAUGH_BOARD), and each line becomes a notification.
# Claude Code does not pass plugin options to monitors, so this reads DRAUGH_URL, DRAUGH_TOKEN, and
# DRAUGH_BOARD from the environment the session started in.

if ! command -v draugh >/dev/null 2>&1; then
  echo "Draugh mark notifications are off: the draugh CLI is not on PATH. Run 'pnpm link --global' in the Draugh checkout, then restart the session."
  exit 0
fi

url="${DRAUGH_URL:-http://127.0.0.1:4242}"

# `draugh watch` returns when the stream ends or Draugh is down; reconnect so the monitor outlives a restart.
while :; do
  draugh watch --marks --url "$url" 2>/dev/null
  sleep 5
done
