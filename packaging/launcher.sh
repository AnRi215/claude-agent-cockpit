#!/bin/bash
set -u

RES="$(cd "$(dirname "$0")" && pwd)"
PORT="${COCKPIT_PORT:-4790}"
DATA_DIR="${COCKPIT_DATA_DIR:-$HOME/.claude/projects}"
SUPPORT_DIR="${COCKPIT_APP_SUPPORT_DIR:-$HOME/Library/Application Support/Agent Cockpit}"
LOG_DIR="${COCKPIT_LOG_DIR:-$HOME/Library/Logs/Agent Cockpit}"
PID_FILE="$SUPPORT_DIR/cockpit.pid"
LOG_FILE="$LOG_DIR/cockpit.log"
URL="http://127.0.0.1:$PORT"
MAX_LOG_BYTES=3145728
ACTION="${1:-serve}"

health() {
  local body
  body="$(curl -fsS -m 2 -H "Host: 127.0.0.1:$PORT" "$URL/api/health" 2>/dev/null)" || return 1
  case "$body" in *'"ok":true'*) return 0 ;; *) return 1 ;; esac
}

ours_pid() {
  [ -f "$PID_FILE" ] || return 1
  local pid cmd
  pid="$(tr -dc '0-9' < "$PID_FILE")"
  [ -n "$pid" ] || return 1
  kill -0 "$pid" 2>/dev/null || return 1
  cmd="$(ps -p "$pid" -o command= 2>/dev/null)"
  case "$cmd" in "$RES/node "*) echo "$pid"; return 0 ;; esac
  return 1
}

stop_ours() {
  local pid i
  pid="$(ours_pid)" || { rm -f "$PID_FILE"; return 1; }
  kill -TERM "$pid" 2>/dev/null
  for i in $(seq 1 50); do
    kill -0 "$pid" 2>/dev/null || break
    sleep 0.1
  done
  kill -0 "$pid" 2>/dev/null && kill -KILL "$pid" 2>/dev/null
  rm -f "$PID_FILE"
  return 0
}

rotate_log() {
  [ -f "$LOG_FILE" ] || return 0
  local size
  size="$(stat -f %z "$LOG_FILE" 2>/dev/null || echo 0)"
  if [ "$size" -gt "$MAX_LOG_BYTES" ]; then
    tail -c 524288 "$LOG_FILE" > "$LOG_FILE.1" 2>/dev/null
    : > "$LOG_FILE"
  fi
}

serve() {
  local pid i
  if health; then
    if pid="$(ours_pid)"; then
      echo "own $pid"
    else
      echo "external"
    fi
    return 0
  fi

  rm -f "$PID_FILE"
  rotate_log
  echo "--- Start $(date '+%Y-%m-%d %H:%M:%S') Port $PORT Daten $DATA_DIR" >> "$LOG_FILE"

  cd "$RES/app" || { echo "failed $LOG_FILE"; return 1; }
  COCKPIT_DATA_DIR="$DATA_DIR" \
  COCKPIT_LISTEN_HOST=127.0.0.1 \
  COCKPIT_LISTEN_PORT="$PORT" \
  COCKPIT_PORT="$PORT" \
  COCKPIT_STATIC_DIR="$RES/app/dist/web" \
  NODE_ENV=production \
  nohup "$RES/node" dist/server/server/src/main.js >> "$LOG_FILE" 2>&1 < /dev/null &
  pid=$!
  echo "$pid" > "$PID_FILE"
  disown "$pid" 2>/dev/null

  for i in $(seq 1 150); do
    if health; then
      echo "started $pid"
      return 0
    fi
    kill -0 "$pid" 2>/dev/null || break
    sleep 0.1
  done

  kill -TERM "$pid" 2>/dev/null
  rm -f "$PID_FILE"
  echo "failed $LOG_FILE"
  return 1
}

mkdir -p "$SUPPORT_DIR" "$LOG_DIR"

case "$ACTION" in
  serve)
    serve
    exit $?
    ;;
  stop|--stop)
    if stop_ours; then
      echo "stopped"
      exit 0
    fi
    echo "not-running"
    exit 3
    ;;
  *)
    echo "usage: launcher.sh [serve|stop]" >&2
    exit 2
    ;;
esac
