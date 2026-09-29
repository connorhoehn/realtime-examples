#!/usr/bin/env bash
# Definition of done for docs/design/document-calls/CHAT-CALL-SHELF-AUDIT-GOAL.md.
# Exit 0 only when every check passes. Flags: --quick skips the slow gates (vitest, e2e).
set -u
cd "$(dirname "$0")/../.."
QUICK=0
for a in "$@"; do case "$a" in --quick) QUICK=1;; esac; done

FAILS=()
ok()   { printf '  ✓ %s\n' "$1"; }
fail() { printf '  ✗ %s\n' "$1"; FAILS+=("$1"); }
section() { printf '\n== %s ==\n' "$1"; }

DOCS=docs/design/document-calls
LEDGER=$DOCS/SHELF-AUDIT-LEDGER.md
AUDIT=$DOCS/audit
IDS="A1 A2 A3 A4 A5 A6 A7 A8 A9 A10 A11 A12 A13 A14 A15 A16 A17 B1 B2 B3 B4 B5 B6 B7 B8 C1 C2 C3 C4 C5 C6 D1 D2 E1 E2 E3 E4 E5 E6 E7 E8"
SHELF_FILES="frontend/src/components/hangout/HangoutShelfDock.tsx frontend/src/components/hangout/HangoutOverlay.tsx frontend/src/pages/MessagesPage.tsx"

# ─────────────────────────────────────────────────────────────────────────────
section "static"
if (cd frontend && npm run -s typecheck >/dev/null 2>&1); then ok "frontend typecheck (tsc -b)"; else fail "frontend: typecheck errors"; fi
if grep -l 'style={{' $SHELF_FILES >/dev/null 2>&1; then fail "inline style={{ in shelf files"; else ok "no inline styles in shelf files"; fi
PIN=$(grep -oE 'connorhoehnslalom/ui-components#[0-9a-f]{40}' frontend/package.json | cut -d# -f2)
if [ -n "$PIN" ] && git -C ../ui-components fetch -q origin 2>/dev/null && git -C ../ui-components merge-base --is-ancestor "$PIN" origin/main 2>/dev/null; then
  ok "ui-components pin $PIN is on origin main"
else
  fail "ui-components pin missing or not on connorhoehnslalom/ui-components main"
fi
if [ "$QUICK" = 0 ]; then
  if (cd frontend && npx vitest run src/components/hangout/HangoutOverlay.shelf-dock.test.tsx src/pages/__tests__/MessagesPage.callShelf.test.tsx >/dev/null 2>&1); then
    ok "shelf unit suites green"; else fail "shelf unit suites failing"; fi
fi

section "stack"
up() { code=$(curl -s -o /dev/null -m 3 -w '%{http_code}' "$1" 2>/dev/null); [ "$code" = 200 ] && ok "$2 up ($1)" || fail "$2 down ($1 → HTTP ${code:-000})"; }
up http://localhost:15174/           "frontend"
up http://localhost:18080/health     "gateway"
up http://localhost:13001/health     "platform-api"
up http://localhost:3901/api/health  "LVS (mediasoup SFU)"

section "ledger"
if [ ! -f "$LEDGER" ]; then
  fail "ledger missing: $LEDGER"
else
  for id in $IDS; do
    row=$(grep -E "^\| *$id *\|" "$LEDGER" | head -1)
    if [ -z "$row" ]; then fail "$id: no ledger row"; continue; fi
    status=$(echo "$row" | awk -F'|' '{gsub(/^ +| +$/,"",$5); print $5}')
    evidence=$(echo "$row" | awk -F'|' '{gsub(/^ +| +$/,"",$6); print $6}')
    commit=$(echo "$row" | awk -F'|' '{gsub(/^ +| +$/,"",$7); print $7}')
    case "$status" in
      gap|"") fail "$id: status is gap";;
      blocked*) fail "$id: $status";;
      wontfix*) ok "$id: $status";;
      matches|fixed)
        if [ -z "$evidence" ] || [ "$evidence" = "—" ] || ! ls $evidence >/dev/null 2>&1; then
          fail "$id: $status but evidence '$evidence' does not exist"
        elif [ "$status" = fixed ] && { [ -z "$commit" ] || [ "$commit" = "—" ]; }; then
          fail "$id: fixed but no commit"
        else
          ok "$id: $status ($evidence)"
        fi;;
      *) fail "$id: unknown status '$status'";;
    esac
  done
fi

section "specs and scripts"
if ls e2e/tests/calls/chat-call-shelf*.spec.ts >/dev/null 2>&1; then ok "shelf e2e specs exist"; else fail "no e2e/tests/calls/chat-call-shelf*.spec.ts"; fi
if [ -f scripts/dev/chat-call-two-replica-check.mjs ]; then ok "two-replica script exists"; else fail "scripts/dev/chat-call-two-replica-check.mjs missing"; fi
if ls "$AUDIT"/C3/*.txt "$AUDIT"/C3/*.log >/dev/null 2>&1 && ! grep -q FAIL "$AUDIT"/C3/* 2>/dev/null; then ok "C3 last run all PASS"; else fail "C3: no saved run under $AUDIT/C3 or it has FAIL lines"; fi
if [ "$QUICK" = 0 ] && ls e2e/tests/calls/chat-call-shelf*.spec.ts >/dev/null 2>&1; then
  if (cd e2e && npx playwright test tests/calls/chat-call-shelf >/dev/null 2>&1); then ok "shelf e2e specs green"; else fail "shelf e2e specs failing"; fi
fi

# ─────────────────────────────────────────────────────────────────────────────
printf '\n'
if [ ${#FAILS[@]} -eq 0 ]; then
  echo "ALL CHECKS PASS"; exit 0
else
  echo "${#FAILS[@]} failing:"; for f in "${FAILS[@]}"; do echo "  - $f"; done; exit 1
fi
