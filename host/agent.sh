#!/bin/sh
d=$1; single=$2; shift 2
umask 077
IFS= read -r gate <&4 && [ "$gate" = go ] || exit 1
exec 4<&-
exec 3<>"$d/in" || exit 1
trap : HUP INT TERM
if [ "$single" = yes ]; then
  { IFS= read -r n <&3 && head -c "$n" <&3; } | (trap - HUP INT TERM; exec "$@") 3>&- >>"$d/out" 2>>"$d/err" &
else
  (trap - HUP INT TERM; exec "$@") <&3 3>&- >>"$d/out" 2>>"$d/err" &
fi
p=$!
printf '%s\n' "$p" >"$d/pid"
(
  trap - HUP INT TERM
  away=0
  step=${SWARM_AGENT_CHECK:-30}
  limit=${SWARM_AGENT_AWAY:-86400}
  board=${SWARM_BOARD_ROOT:-${SWARM_ROOT:-}}
  state=${SWARM_BOARD_STATE:-${board:+$board/state}}
  server_alive() {
    if [ -n "$state" ] && [ -f "$state/keeper.json" ]; then
      k=$(cat "$state/keeper.json" 2>/dev/null || true)
      for key in hub pid; do
        v=$(printf '%s' "$k" | sed -n "s/.*\"$key\":[[:space:]]*\([0-9][0-9]*\).*/\1/p")
        [ -n "$v" ] && kill -0 "$v" 2>/dev/null && return 0
      done
      return 1
    fi
    if [ -n "${SWARM_SERVER_PID:-}" ]; then
      kill -0 "$SWARM_SERVER_PID" 2>/dev/null && return 0
      return 1
    fi
    if [ -n "${SWARM_DOOR:-}" ]; then
      [ -S "$SWARM_DOOR" ] && return 0
      return 1
    fi
    return 0
  }
  note() {
    [ -d "$d" ] && printf '%s\n' "$1" >>"$d/err" 2>/dev/null
    [ -n "$state" ] && [ -d "$state/logs" ] && printf '%s %s\n' "$(date -u +%FT%TZ 2>/dev/null || echo now)" "$1" >>"$state/logs/agent.log" 2>/dev/null
  }
  end_child() {
    note "$1"
    kill -TERM "$p" 2>/dev/null
    i=0
    while [ "$i" -lt 10 ] && kill -0 "$p" 2>/dev/null; do
      sleep 0.1 2>/dev/null || sleep 1
      i=$((i + 1))
    done
    kill -KILL "$p" 2>/dev/null
    exit 0
  }
  while sleep "$step"; do
    kill -0 "$p" 2>/dev/null || exit 0
    if [ ! -d "$d" ] || { [ -n "$board" ] && [ ! -d "$board" ]; }; then
      end_child "agent ended: board folder is gone"
    fi
    if server_alive; then
      away=0
    else
      away=$((away + step))
      if [ "$away" -ge "$limit" ]; then
        end_child "agent ended: server has been away for ${away}s"
      fi
    fi
  done
) 3>&- 1>&- &
w=$!
printf '%s\n' "$$"
exec 1>&-
while :; do wait "$p"; c=$?; kill -0 "$p" 2>/dev/null || break; done
kill -TERM -$$ 2>/dev/null
wait "$w" 2>/dev/null
exec 3>&-
if [ -d "$d" ]; then
  printf '%s\n' "$c" >"$d/end.new" && mv "$d/end.new" "$d/end"
fi
