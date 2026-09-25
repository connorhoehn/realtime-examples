#!/usr/bin/env bash
# Every mockup × light/dark × 1672x941/1280x720 through mockup-compare, reseeding
# before each run (a call's end can append a transcript to the host page).
#   scripts/dev/document-calls/run-matrix.sh [--base http://localhost:15184] [--out dir] [surface…]
set -u
cd "$(dirname "$0")/../../.."
BASE=http://localhost:15184; OUT=docs/design/document-calls/compare
while [ $# -gt 0 ]; do case "$1" in --base) BASE=$2; shift 2;; --out) OUT=$2; shift 2;; *) break;; esac; done
SURFACES=("$@"); [ ${#SURFACES[@]} -eq 0 ] && SURFACES=(01 02 03b 04 05 05b 06)
M=docs/design/document-calls/mockups; A=scripts/dev/document-calls/actions
row() { case $1 in
  01) echo "01-start-call-panel.png connor 01-start-call 01-start-call";;
  02) echo "02-in-call-dock.png connor 02-in-call-dock 02-in-call-dock";;
  03b) echo "03b-settings-audio-video-v2.png connor 03b-settings-audio-video 03b-settings";;
  04) echo "04-settings-effects.png connor 04-settings-effects 04-effects";;
  05) echo "05-incoming-call.png alice 05-incoming-call 05-incoming";;
  05b) echo "05b-incoming-call-compact.png alice 05b-incoming-call-compact 05b-incoming-compact";;
  06) echo "06-call-side-panel.png connor 06-call-side-panel 06-side-panel";;
esac; }
for s in "${SURFACES[@]}"; do
  read -r png as action name <<<"$(row "$s")"
  for theme in light dark; do for vp in 1672x941 1280x720; do
    eval "$(node scripts/seed-document-calls-scenario.mjs | tail -2)"
    res=$(node scripts/dev/mockup-compare.mjs --base "$BASE" --mockup "$M/$png" --url "/documents/$AUTH_DOC_ID?as=$as" \
      --actions "$A/$action.mjs" --theme $theme --viewport $vp --name "$name" --out "$OUT" 2>&1 | grep -v 'MODULE_TYPELESS\|Reparsing\|eliminate\|trace-warn')
    err=$(grep -- '--actions:' <<<"$res" | head -1)
    ox=$(grep -A1 '"overflow"' <<<"$res" | grep -o '"x": [a-z]*' | head -1)
    echo "$name $theme $vp ${err:-ACTIONS-OK} overflow${ox#\"x\"}"
  done; done
done
