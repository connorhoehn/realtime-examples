#!/usr/bin/env bash
# Cross-repo health check across the platform.
# Reports: pin drift, uncommitted changes, stale dist, latest tag per repo.
# Requires bash 3.2+ (macOS system bash compatible).
#
# Usage:
#   ./scripts/cross-repo-health.sh                    # full report
#   ./scripts/cross-repo-health.sh --pin-only          # pin drift only
#   ./scripts/cross-repo-health.sh --uncommitted-only  # uncommitted/unpushed only
#   ./scripts/cross-repo-health.sh --consistency       # cross-repo pin consistency only
#   ./scripts/cross-repo-health.sh --strict            # exit 1 if any consistency mismatch
#                                                     #   (use as a pre-push gate)

set -uo pipefail

REPOS=(
  realtime-examples
  distributed-core
  event-catalog
  platform-api
  dc-k8s-operator
  realtime-modules
  ui-components
  service-runtime
  message-queue
  managed-nosql-store
  agent-portal
  live-video-streaming
)

# Libraries whose github: pins we track.
# Each entry is "lib_key:repo_dir_name"
LIB_ENTRIES=(
  "distributed-core:distributed-core"
  "event-catalog:event-catalog"
  "realtime-modules:realtime-modules"
  "service-runtime:service-runtime"
  "ui-components:ui-components"
  "message-queue:message-queue"
  "managed-nosql-store:managed-nosql-store"
  "pipeline-runtime:pipeline-runtime"
)

# The repositories are checked out side by side.
BASE="${PROJECTS_DIR:-$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)}"

PIN_ONLY=false
UNCOMMITTED_ONLY=false
CONSISTENCY_ONLY=false
STRICT=false

for arg in "${@:-}"; do
  case "$arg" in
    --pin-only)         PIN_ONLY=true ;;
    --uncommitted-only) UNCOMMITTED_ONLY=true ;;
    --consistency)      CONSISTENCY_ONLY=true ;;
    --strict)           STRICT=true ;;
    --help|-h)
      echo "Usage: $0 [--pin-only | --uncommitted-only | --consistency] [--strict]"
      echo "  --strict   exit 1 if any consistency mismatch detected (CI/pre-push gate)"
      exit 0
      ;;
  esac
done

SHOW_ALL=true
if $PIN_ONLY || $UNCOMMITTED_ONLY || $CONSISTENCY_ONLY; then
  SHOW_ALL=false
fi

# ── helpers ──────────────────────────────────────────────────────────────────

# Look up a lib entry by key.  Returns "key:dir" line or empty.
lib_entry_for_key() {
  local key="$1"
  for e in "${LIB_ENTRIES[@]}"; do
    if [ "${e%%:*}" = "$key" ]; then
      echo "$e"
      return
    fi
  done
}

# Given a "github:owner/repo#<fragment>" spec, return the fragment (tag or SHA).
pin_fragment() {
  local spec="$1"
  echo "${spec##*#}"
}

# Resolve a pin fragment (tag name or 40-char SHA) to a full SHA for a given
# lib_key. If the fragment is already a 40-char hex SHA, return it directly.
# Otherwise treat it as a tag name and resolve via git.
pin_sha() {
  local spec="$1"
  local lib_key="$2"
  local fragment
  fragment=$(pin_fragment "$spec")
  # Already a full SHA?
  if echo "$fragment" | grep -qE '^[0-9a-f]{40}$'; then
    echo "$fragment"
    return
  fi
  # Resolve tag name → SHA using the local repo for that lib
  local entry
  entry=$(lib_entry_for_key "$lib_key")
  if [ -n "$entry" ]; then
    local repo_dir="${entry##*:}"
    local dir="$BASE/$repo_dir"
    if [ -d "$dir/.git" ]; then
      git -C "$dir" rev-list -n1 "$fragment" 2>/dev/null || echo "$fragment"
      return
    fi
  fi
  echo "$fragment"
}

# Map a package.json dep name to a lib_key (or empty string).
pkg_to_lib_key() {
  local name="$1"
  case "$name" in
    distributed-core)                  echo "distributed-core" ;;
    @connorhoehn/event-catalog)        echo "event-catalog" ;;
    @connorhoehn/realtime-modules)     echo "realtime-modules" ;;
    @connorhoehn/service-runtime)      echo "service-runtime" ;;
    @connorhoehn/ui-components)        echo "ui-components" ;;
    @connorhoehn/message-queue)        echo "message-queue" ;;
    "@connorhoehn/managed-nosql-store") echo "managed-nosql-store" ;;
    @connorhoehn/pipeline-runtime)     echo "pipeline-runtime" ;;
    *)                                 echo "" ;;
  esac
}

# ── pre-build: resolve latest tag + SHA for each library ─────────────────────
# Store as parallel arrays: LIB_KEYS, LIB_TAGS, LIB_SHAS
LIB_KEYS=()
LIB_TAGS=()
LIB_SHAS=()

for entry in "${LIB_ENTRIES[@]}"; do
  lib_key="${entry%%:*}"
  repo_dir="${entry##*:}"
  dir="$BASE/$repo_dir"
  if [ -d "$dir/.git" ]; then
    tag=$(git -C "$dir" tag --sort=-creatordate 2>/dev/null | head -1)
    if [ -n "$tag" ]; then
      sha=$(git -C "$dir" rev-list -n1 "$tag" 2>/dev/null || echo "")
    else
      tag="(no tags)"
      sha=""
    fi
  else
    tag="MISSING"
    sha=""
  fi
  LIB_KEYS+=("$lib_key")
  LIB_TAGS+=("$tag")
  LIB_SHAS+=("$sha")
done

# Look up latest tag/SHA for a given lib key.
lib_latest_tag() {
  local key="$1"
  local i=0
  for k in "${LIB_KEYS[@]}"; do
    if [ "$k" = "$key" ]; then
      echo "${LIB_TAGS[$i]}"
      return
    fi
    i=$((i + 1))
  done
  echo ""
}

lib_latest_sha() {
  local key="$1"
  local i=0
  for k in "${LIB_KEYS[@]}"; do
    if [ "$k" = "$key" ]; then
      echo "${LIB_SHAS[$i]}"
      return
    fi
    i=$((i + 1))
  done
  echo ""
}

# ── Section 1: repo summary ───────────────────────────────────────────────────
if $SHOW_ALL || $UNCOMMITTED_ONLY; then
  echo
  echo "=== Repo summary  (branch | latest-tag | last-commit | status) ==="
  for repo in "${REPOS[@]}"; do
    dir="$BASE/$repo"
    if [ ! -d "$dir/.git" ]; then
      echo "  $repo: MISSING"
      continue
    fi

    branch=$(git -C "$dir" symbolic-ref --short HEAD 2>/dev/null || echo "(detached)")
    uncommitted=$(git -C "$dir" status --porcelain 2>/dev/null | wc -l | tr -d ' ')
    unpushed=$(git -C "$dir" log --oneline @{u}.. 2>/dev/null | wc -l | tr -d ' ' || echo "?")
    latest_tag=$(git -C "$dir" tag --sort=-creatordate 2>/dev/null | head -1)
    latest_tag="${latest_tag:-(no tags)}"
    last_commit_date=$(git -C "$dir" log -1 --format='%ar' 2>/dev/null || echo "?")

    status_flags=""
    if [ "$uncommitted" -gt 0 ] 2>/dev/null; then
      status_flags="${status_flags}  ⚠ uncommitted=$uncommitted"
    fi
    if [ "$unpushed" != "?" ] && [ "$unpushed" -gt 0 ] 2>/dev/null; then
      status_flags="${status_flags}  ⚠ unpushed=$unpushed"
    fi

    printf "  %-26s branch=%-10s  tag=%-30s  last=%s%s\n" \
      "$repo" "$branch" "$latest_tag" "$last_commit_date" "$status_flags"
  done
fi

# ── Section 2: pin drift ──────────────────────────────────────────────────────
if $SHOW_ALL || $PIN_ONLY; then
  echo
  echo "=== Pin drift report  (pinned ref vs latest tag SHA) ==="

  found_any=false
  for repo in "${REPOS[@]}"; do
    pkg="$BASE/$repo/package.json"
    [ -f "$pkg" ] || continue

    # Extract lines referencing github: pins for @connorhoehn/* or distributed-core
    pins=$(grep -E '"(@connorhoehn/|distributed-core)[^"]*":[[:space:]]+"github:' "$pkg" 2>/dev/null || true)
    [ -z "$pins" ] && continue

    repo_has_drift=false
    repo_output=""

    while IFS= read -r line; do
      [ -z "$line" ] && continue

      # Extract the package name (key before the colon)
      pkg_name=$(echo "$line" | sed -n 's/.*"\([^"]*\)":[[:space:]]*.*/\1/p' | head -1)
      # Extract the spec value (github:... string)
      spec=$(echo "$line" | grep -oE '"github:[^"]*"' | tr -d '"')
      [ -z "$spec" ] || [ -z "$pkg_name" ] && continue

      lib_key=$(pkg_to_lib_key "$pkg_name")

      # Display the fragment as-is (tag name or short SHA)
      pinned_fragment=$(pin_fragment "$spec")
      if echo "$pinned_fragment" | grep -qE '^[0-9a-f]{40}$'; then
        pinned_short="${pinned_fragment:0:12}"
      else
        pinned_short="$pinned_fragment"
      fi

      # Resolve to SHA for drift comparison
      pinned_sha=$(pin_sha "$spec" "$lib_key")

      if [ -n "$lib_key" ]; then
        latest_sha=$(lib_latest_sha "$lib_key")
        latest_tag=$(lib_latest_tag "$lib_key")
        latest_short="${latest_sha:0:12}"

        if [ -n "$latest_sha" ] && [ "$pinned_sha" = "$latest_sha" ]; then
          drift_flag="  OK  ($latest_tag)"
        elif [ -n "$latest_sha" ]; then
          drift_flag="  ⚠ DRIFT  (latest: $latest_tag @ $latest_short)"
          repo_has_drift=true
        else
          drift_flag="  (no tag ref available)"
        fi
      else
        drift_flag="  (untracked lib)"
      fi

      repo_output="${repo_output}$(printf '\n    %-44s pinned=%-14s%s' "$pkg_name" "$pinned_short" "$drift_flag")"
    done <<< "$pins"

    if [ -n "$repo_output" ]; then
      found_any=true
      if $repo_has_drift; then
        echo "  $repo  ⚠"
      else
        echo "  $repo  OK"
      fi
      echo "$repo_output"
    fi
  done

  if ! $found_any; then
    echo "  (no github: pins found)"
  fi
fi

# ── Section 3: uncommitted dist ──────────────────────────────────────────────
if $SHOW_ALL; then
  echo
  echo "=== Uncommitted dist/ files  (silent ship gap risk) ==="
  found_any=false
  for repo in distributed-core service-runtime realtime-modules event-catalog managed-nosql-store; do
    dir="$BASE/$repo"
    [ -d "$dir/.git" ] || continue
    uncommitted_dist=$(git -C "$dir" status --porcelain dist/ 2>/dev/null | wc -l | tr -d ' ')
    if [ "$uncommitted_dist" -gt 0 ] 2>/dev/null; then
      echo "  $repo: $uncommitted_dist file(s) in dist/ uncommitted"
      git -C "$dir" status --porcelain dist/ 2>/dev/null | head -5 | sed 's/^/    /'
      found_any=true
    fi
  done
  if ! $found_any; then
    echo "  All clean."
  fi
fi

# ── Section 4: recent activity ────────────────────────────────────────────────
if $SHOW_ALL; then
  echo
  echo "=== Recent commit activity  (last 24h) ==="
  found_any=false
  for repo in "${REPOS[@]}"; do
    dir="$BASE/$repo"
    [ -d "$dir/.git" ] || continue
    cnt=$(git -C "$dir" log --oneline --since='24 hours ago' 2>/dev/null | wc -l | tr -d ' ')
    if [ "$cnt" -gt 0 ] 2>/dev/null; then
      echo "  $repo: $cnt commit(s)"
      git -C "$dir" log --oneline --since='24 hours ago' 2>/dev/null | head -3 | sed 's/^/    /'
      found_any=true
    fi
  done
  if ! $found_any; then
    echo "  No commits in the last 24h."
  fi
fi

# ── Section 5: cross-repo pin consistency ─────────────────────────────────────
# Why this exists: pin DRIFT (Section 2) measures each repo against the
# library's latest tag. CONSISTENCY measures repos against EACH OTHER. When
# two consumers pin the same shared library at different SHAs, that's the
# class of divergence that bites at runtime — e.g. 2026-06-01's
# gateway-on-93e891f9 + LVS-on-d4c64c65 where the newer SHA had subpath
# exports the older did not. Sibling-pin smoke happens here.
CONSISTENCY_MISMATCHES=0
if $SHOW_ALL || $CONSISTENCY_ONLY; then
  echo
  echo "=== Cross-repo pin consistency  (same lib pinned at different SHAs) ==="
  # Build lib_key → "sha:repo,sha:repo,..." map by walking every repo's pins.
  declare -a CONSISTENCY_KEYS=()
  declare -a CONSISTENCY_ROWS=()
  for repo in "${REPOS[@]}"; do
    pkg="$BASE/$repo/package.json"
    [ -f "$pkg" ] || continue
    pins=$(grep -E '"(@connorhoehn/|distributed-core)[^"]*":[[:space:]]+"github:' "$pkg" 2>/dev/null || true)
    [ -z "$pins" ] && continue
    while IFS= read -r line; do
      [ -z "$line" ] && continue
      pkg_name=$(echo "$line" | sed -n 's/.*"\([^"]*\)":[[:space:]]*.*/\1/p' | head -1)
      spec=$(echo "$line" | grep -oE '"github:[^"]*"' | tr -d '"')
      [ -z "$spec" ] || [ -z "$pkg_name" ] && continue
      lib_key=$(pkg_to_lib_key "$pkg_name")
      [ -z "$lib_key" ] && continue
      pinned_sha=$(pin_sha "$spec" "$lib_key")
      # Truncate to 12 chars for grouping (long SHAs and tag-resolved SHAs match
      # at the prefix; a tag-pin and an explicit SHA-pin on the same commit
      # should NOT be flagged as a mismatch).
      sha_short="${pinned_sha:0:12}"
      [ -z "$sha_short" ] && continue
      # Append "sha:repo" to the lib_key bucket.
      i=0
      found=false
      for k in "${CONSISTENCY_KEYS[@]:-}"; do
        if [ "$k" = "$lib_key" ]; then
          CONSISTENCY_ROWS[$i]="${CONSISTENCY_ROWS[$i]} $sha_short:$repo"
          found=true
          break
        fi
        i=$((i + 1))
      done
      if ! $found; then
        CONSISTENCY_KEYS+=("$lib_key")
        CONSISTENCY_ROWS+=("$sha_short:$repo")
      fi
    done <<< "$pins"
  done

  if [ "${#CONSISTENCY_KEYS[@]}" -eq 0 ]; then
    echo "  (no shared libs across repos)"
  else
    i=0
    for lib_key in "${CONSISTENCY_KEYS[@]}"; do
      row="${CONSISTENCY_ROWS[$i]}"
      # Unique SHA count
      unique_shas=$(echo "$row" | tr ' ' '\n' | awk -F: '{print $1}' | sort -u | grep -v '^$' | wc -l | tr -d ' ')
      if [ "$unique_shas" -le 1 ]; then
        printf "  %-30s OK  (all consumers agree)\n" "$lib_key"
      else
        printf "  %-30s ⚠ MISMATCH  (%d distinct SHAs)\n" "$lib_key" "$unique_shas"
        # Group by SHA → list of repos
        echo "$row" | tr ' ' '\n' | grep -v '^$' | awk -F: '
          { bucket[$1] = bucket[$1] (bucket[$1] ? ", " : "") $2 }
          END { for (s in bucket) printf "      %s  ←  %s\n", s, bucket[s] }
        ' | sort
        CONSISTENCY_MISMATCHES=$((CONSISTENCY_MISMATCHES + 1))
      fi
      i=$((i + 1))
    done
  fi
fi

echo
echo "Done."
if $SHOW_ALL; then
  echo "Run with --pin-only, --uncommitted-only, or --consistency for filtered views."
  echo "Add --strict to exit non-zero on consistency mismatches (CI/pre-push gate)."
fi

if $STRICT && [ "$CONSISTENCY_MISMATCHES" -gt 0 ]; then
  echo
  echo "✗ $CONSISTENCY_MISMATCHES lib(s) pinned at divergent SHAs across repos."
  exit 1
fi
