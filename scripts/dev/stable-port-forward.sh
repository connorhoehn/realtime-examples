#!/usr/bin/env bash
# A local port that survives pod replacement (NFR #12, #99, #107).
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
#   - if the port refuses/resets connections (curl exit 7/56/52) 10 checks in
#     a row while the pod looks fine, it asks the pod itself (kubectl exec,
#     same path) before restarting: pod answers but the forward does not =>
#     "wedged listener", restart; pod does not answer either => it is load or
#     an outage, the forward is kept and the streak reset (NFR #107: a
#     restart here kills every in-flight connection for nothing). A probe
#     timeout (exit 28, 5 s) is "slow, not wedged" and never counts. Any HTTP
#     status, 503 included, counts as the forward working.
#
# Usage: stable-port-forward.sh <namespace> <label-selector> <local> <remote> [health-path]
# Health path: the lightest route the service has (gateway /ready, platform
# /health). Run by Tilt as a serve_cmd local_resource (see Tiltfile "Stable
# local ports").
set -u
NS=$1; SEL=$2; LPORT=$3; RPORT=$4; HEALTH=${5:-/health}
PROBE_TIMEOUT=${PROBE_TIMEOUT:-5}   # seconds per probe (was 2 before #107)
PROBE_FAILS=${PROBE_FAILS:-10}      # consecutive refused/reset probes before acting (was 5)
PF_PID=""; CUR=""; FAILS=0; SLOW_LOGGED=0

log() { echo "[$(date -u +%H:%M:%S)] :$LPORT $*"; }
stop_pf() {
  if [ -n "$PF_PID" ]; then kill "$PF_PID" 2>/dev/null; wait "$PF_PID" 2>/dev/null; fi
  PF_PID=""
}
trap 'stop_pf; exit 0' INT TERM

# Does the pod answer the same path on its own port? 0 = any HTTP response.
pod_answers() {
  kubectl -n "$NS" exec "pod/$CUR" -- node -e '
    const c = new AbortController(); setTimeout(() => c.abort(), 5000);
    fetch(process.argv[1], { signal: c.signal }).then(() => process.exit(0), () => process.exit(1));
  ' "http://127.0.0.1:$RPORT$HEALTH" >/dev/null 2>&1
}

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
    PF_PID=$!; CUR=$BEST; FAILS=0; SLOW_LOGGED=0; log "forwarding -> pod/$BEST:$RPORT (pid $PF_PID)"
    sleep 1; continue
  fi

  if [ -n "$PF_PID" ]; then
    CODE=$(curl -s -o /dev/null -m "$PROBE_TIMEOUT" -w '%{http_code}' "http://127.0.0.1:$LPORT$HEALTH")
    RC=$?
    if [ "$RC" -eq 0 ] && [ "$CODE" != "000" ]; then
      FAILS=0; SLOW_LOGGED=0
    elif [ "$RC" -eq 28 ]; then
      # Slow, not wedged: the listener accepted the connection and the pod
      # has not answered within the timeout. Load, not a dead forwarder.
      [ "$SLOW_LOGGED" -eq 0 ] && log "probe timed out (${PROBE_TIMEOUT}s, curl 28); slow, keeping forward"
      SLOW_LOGGED=1
    else
      case "$RC" in
        7|56|52) FAILS=$((FAILS + 1)); log "probe failed (curl $RC, http $CODE) $FAILS/$PROBE_FAILS" ;;
        *) log "probe error (curl $RC, http $CODE); not counted" ;;
      esac
    fi
    if [ "$FAILS" -ge "$PROBE_FAILS" ]; then
      if [ -n "$CUR_OK" ] && pod_answers; then
        log "port refuses ($FAILS checks) but pod/$CUR answers $HEALTH in-cluster: wedged; restarting forward"; stop_pf
      elif [ -n "$CUR_OK" ]; then
        log "port refuses ($FAILS checks) and pod/$CUR does not answer either: pod slow, keeping forward"; FAILS=0
      else
        log "port refuses ($FAILS checks) and pod/$CUR is not Ready; restarting forward"; stop_pf
      fi
    fi
  fi
  sleep 1
done
