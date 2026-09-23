#!/usr/bin/env bash
# A local port that survives pod replacement (NFR #12, #99).
#
# Tilt's own k8s_resource port_forwards bind to ONE pod and are not re-bound
# reliably when that pod is replaced: the listener stays open with a dead
# forwarder behind it until the Tilt daemon restarts, and the whole UI
# (browser -> :18080 / :13001) goes down with it. This loop owns the local port
# instead and re-points it at a live pod:
#
#   - every second it lists the component's pods; when the forwarded pod is
#     deleting, gone or not Ready and another Ready pod exists, it switches
#     BEFORE the old pod dies (a rolling update keeps the old pod until the new
#     one is Ready, so the switch is near-seamless);
#   - if kubectl exits it starts a new forward at once. kubectl exits on the
#     FIRST connection the pod refuses (measured: every in-container restart
#     by the platform's live_update, several a minute while an agent edits
#     platform-api/src) — the same event that left Tilt's forwarder wedged;
#   - if the port stops answering at all (curl 000, 5 checks in a row) while
#     the pod looks fine, it restarts the forward — the "wedged listener" case.
#     Any HTTP status, 503 included, counts as the forward working.
#
# Usage: stable-port-forward.sh <namespace> <label-selector> <local> <remote> [health-path]
# Run by Tilt as a serve_cmd local_resource (see Tiltfile "Stable local ports").
set -u
NS=$1; SEL=$2; LPORT=$3; RPORT=$4; HEALTH=${5:-/health}
PF_PID=""; CUR=""; FAILS=0

log() { echo "[$(date -u +%H:%M:%S)] :$LPORT $*"; }
stop_pf() {
  if [ -n "$PF_PID" ]; then kill "$PF_PID" 2>/dev/null; wait "$PF_PID" 2>/dev/null; fi
  PF_PID=""
}
trap 'stop_pf; exit 0' INT TERM

while true; do
  # name|deletionTimestamp|Ready, oldest first — the last Ready, non-deleting
  # pod is the newest one, i.e. the one a rolling update keeps.
  PODS=$(kubectl -n "$NS" get pods -l "$SEL" --sort-by=.metadata.creationTimestamp \
    -o jsonpath='{range .items[*]}{.metadata.name}{"|"}{.metadata.deletionTimestamp}{"|"}{.status.conditions[?(@.type=="Ready")].status}{"|"}{.status.phase}{"\n"}{end}' 2>/dev/null)
  BEST=$(printf '%s\n' "$PODS" | awk -F'|' '$1!="" && $2=="" && $3=="True" {p=$1} END {print p}')
  # No Ready pod (e.g. /ready failing while a dependency is down): still
  # forward to a running one, so the browser sees its 503 rather than a
  # refused port.
  [ -z "$BEST" ] && BEST=$(printf '%s\n' "$PODS" | awk -F'|' '$1!="" && $2=="" && $4=="Running" {p=$1} END {print p}')
  CUR_OK=$(printf '%s\n' "$PODS" | awk -F'|' -v c="$CUR" '$1==c && $2=="" && $3=="True" {print "y"}')

  if [ -n "$PF_PID" ] && ! kill -0 "$PF_PID" 2>/dev/null; then
    wait "$PF_PID" 2>/dev/null; PF_PID=""; log "forward to $CUR exited"
  fi
  if [ -n "$PF_PID" ] && [ -z "$CUR_OK" ] && [ -n "$BEST" ] && [ "$BEST" != "$CUR" ]; then
    log "pod $CUR is deleting/gone/not ready; switching to $BEST"; stop_pf
  fi
  if [ -z "$PF_PID" ] && [ -n "$BEST" ]; then
    # Only errors are worth seeing; "Handling connection" is one line per request.
    kubectl -n "$NS" port-forward "pod/$BEST" "$LPORT:$RPORT" >/dev/null &
    PF_PID=$!; CUR=$BEST; FAILS=0; log "forwarding -> pod/$BEST:$RPORT (pid $PF_PID)"
    sleep 1; continue
  fi

  if [ -n "$PF_PID" ]; then
    CODE=$(curl -s -o /dev/null -m 2 -w '%{http_code}' "http://127.0.0.1:$LPORT$HEALTH")
    if [ "$CODE" = "000" ]; then FAILS=$((FAILS + 1)); else FAILS=0; fi
    if [ "$FAILS" -ge 5 ]; then log "port not answering ($FAILS checks); restarting forward"; stop_pf; fi
  fi
  sleep 1
done
