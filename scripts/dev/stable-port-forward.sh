#!/usr/bin/env bash
# A local port that survives pod replacement (NFR #12, #99, #107, #108).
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
#   - if kubectl exits it starts a new forward. kubectl exits on the FIRST
#     connection the pod refuses — with the websocket transport AND the SPDY
#     one (KUBECTL_PORT_FORWARD_WEBSOCKETS=false, measured 2026-09-23 on
#     kubectl 1.36 / k3s: both "lost connection to pod" on the same refused
#     socat connect). The platform's live_update restarts the PROCESS in
#     place (SIGTERM, drain, boot: 5-36 s refused, one per src save), which
#     used to mean one kubectl per second for the whole outage, each killed
#     by the very next probe (NFR #108: 73 exits in 30 min). Now the exit is
#     attributed first, through the API server's pod proxy (one GET, ~50 ms,
#     no exec): pod refuses its port => "process restarting in place", the
#     port is HELD (no kubectl) and the pod is asked once a second until it
#     answers, then re-forwarded at once — a replacement pod is still taken
#     the moment it is Ready. Pod answers => a single stream failed,
#     re-forward at once as before;
#   - if the port refuses/resets connections (curl exit 7/56/52) 10 checks in
#     a row while the pod looks fine, it asks the pod itself (same proxy)
#     before restarting: pod answers but the forward does not => "wedged
#     listener", restart; pod does not answer either => it is load or an
#     outage, the forward is kept and the streak reset (NFR #107: a restart
#     here kills every in-flight connection for nothing). A probe timeout
#     (exit 28, 5 s) is "slow, not wedged" and never counts. Any HTTP status,
#     503 included, counts as the forward working.
#
# Usage: stable-port-forward.sh <namespace> <label-selector> <local> <remote> [health-path]
# Health path: the lightest route the service has (gateway /ready, platform
# /health). Run by Tilt as a serve_cmd local_resource (see Tiltfile "Stable
# local ports"). The resource has no deps: after editing this file,
# `tilt trigger port-<name>` restarts it.
set -u
NS=$1; SEL=$2; LPORT=$3; RPORT=$4; HEALTH=${5:-/health}
PROBE_TIMEOUT=${PROBE_TIMEOUT:-5}   # seconds per probe (was 2 before #107)
PROBE_FAILS=${PROBE_FAILS:-10}      # consecutive refused/reset probes before acting (was 5)
PF_PID=""; CUR=""; FAILS=0; SLOW_LOGGED=0; DOWN_SINCE=""

log() { echo "[$(date -u +%H:%M:%S)] :$LPORT $*"; }
stop_pf() {
  if [ -n "$PF_PID" ]; then kill "$PF_PID" 2>/dev/null; wait "$PF_PID" 2>/dev/null; fi
  PF_PID=""
}
trap 'stop_pf; exit 0' INT TERM

# Does the pod answer the health path on its own port? Asked through the API
# server's pod proxy, so it needs nothing in the image and costs one request.
# Prints: up (any HTTP status, 503 included), down (the pod refused the
# port — the process is not listening), unknown (API server slow, RBAC, ...).
pod_state() {
  local pod=$1 out
  out=$(kubectl -n "$NS" get --raw "/api/v1/namespaces/$NS/pods/$pod:$RPORT/proxy$HEALTH" --request-timeout=5s 2>&1 >/dev/null)
  case $? in
    0) echo up ;;
    *) case "$out" in
         *"error trying to reach service"*|*"connection refused"*) echo down ;;
         *"NotFound"*|*"not found"*|*"timed out"*|*"Unable to connect"*) echo unknown ;;
         *"Error from server ("*) echo up ;;   # the pod answered, with a non-2xx status
         *) echo unknown ;;
       esac ;;
  esac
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
    wait "$PF_PID" 2>/dev/null; PF_PID=""
    STATE=$(pod_state "$CUR")
    if [ "$STATE" = down ]; then
      DOWN_SINCE=$(date +%s)
      log "forward to $CUR exited: pod refuses :$RPORT (process restarting in place, NFR #108); holding :$LPORT until it answers"
    else
      log "forward to $CUR exited (pod $STATE: a single stream failed); re-forwarding"
    fi
  fi
  if [ -n "$PF_PID" ] && [ -z "$CUR_OK" ] && [ -n "$BEST" ] && [ "$BEST" != "$CUR" ]; then
    log "pod $CUR is deleting/gone/not ready; switching to $BEST"; stop_pf
  fi
  if [ -z "$PF_PID" ] && [ -n "$BEST" ]; then
    if [ -n "$DOWN_SINCE" ] && [ "$BEST" = "$CUR" ]; then
      # Held: the same pod, its process still coming back. Ask, do not forward.
      STATE=$(pod_state "$BEST")
      if [ "$STATE" = down ]; then sleep 1; continue; fi
      log "pod/$BEST answers again ($STATE) after $(( $(date +%s) - DOWN_SINCE )) s held; re-forwarding"
    fi
    DOWN_SINCE=""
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
      if [ -n "$CUR_OK" ] && [ "$(pod_state "$CUR")" = up ]; then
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
