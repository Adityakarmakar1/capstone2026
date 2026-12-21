#!/usr/bin/env bash
# Single-container entrypoint (Render free tier): worker in the
# background with a restart loop, API in the foreground. If the API
# exits, the container exits so Render restarts the whole service.
set -u
cd /app

# Cap Node heaps: free tier is 512MB total and Chromium needs room.
export NODE_OPTIONS="--max-old-space-size=192"

(
  while true; do
    echo "[entrypoint] starting worker"
    NODE_OPTIONS="--max-old-space-size=160" node worker/dist/index.js
    echo "[entrypoint] worker exited ($?), restarting in 5s"
    sleep 5
  done
) &
WORKER_PID=$!

node api/dist/index.js &
API_PID=$!

trap 'kill -TERM "$API_PID" "$WORKER_PID" 2>/dev/null; exit 0' TERM INT

wait "$API_PID"
STATUS=$?
echo "[entrypoint] API exited with status $STATUS"
kill -TERM "$WORKER_PID" 2>/dev/null
exit "$STATUS"
