#!/usr/bin/env bash
# The model circuit breaker's test hook (NFR #225, platform-api lib/modelHealth.ts).
#
#   scripts/dev/model-breaker.sh status            # breaker + last probe, as every replica sees them
#   scripts/dev/model-breaker.sh open "<reason>"   # every replica's model calls fail fast with <reason>
#   scripts/dev/model-breaker.sh close             # clear it (closed, zero failures)
#
# It writes the shared breaker value in the CACHE Redis (the redis-cache
# container, :6380). It never touches the Claude credentials.
set -euo pipefail
NS=${NS:-realtime-examples}
redis() { kubectl -n "$NS" exec deploy/wsg-realtime-examples-redis -c redis-cache -- redis-cli -p 6380 "$@"; }
KEY=platform:model-breaker
case "${1:-status}" in
  status)
    echo "breaker: $(redis GET "$KEY")"
    echo "probe:   $(redis GET platform:model-probe)"
    ;;
  open)
    reason=${2:-"forced open for a test (scripts/dev/model-breaker.sh)"}
    now=$(node -e 'console.log(Date.now())')
    value=$(REASON="$reason" NOW="$now" node -e 'console.log(JSON.stringify({state:"closed",failures:0,forced:{reason:process.env.REASON,at:Number(process.env.NOW)},updatedAt:Number(process.env.NOW),node:"model-breaker.sh"}))')
    redis SET "$KEY" "$value" PX 3600000 >/dev/null
    echo "forced open: $reason"
    ;;
  close)
    redis DEL "$KEY" >/dev/null
    echo "closed"
    ;;
  *) echo "usage: $0 status|open [reason]|close" >&2; exit 2 ;;
esac
