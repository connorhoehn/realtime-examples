#!/usr/bin/env bash
# Generate N realistic typed-document instances into the canonical store.
#
# Lets the operator UI be evaluated end-to-end without real connectors firing.
# Content is template-driven (no LLM call) — believable enough for screenshot
# / demo purposes, deterministic enough to reseed cleanly.
#
# Storage shape per TypedDocumentRepository:
#   PK: documentId (S)
#   Item: { documentId, typeId, values: {fieldId: scalar|array}, createdBy, createdAt, updatedAt }
#
# Distribution (round-robins across the 4 seeded DocTypes):
#   - doctype-research-note
#   - doctype-financial-report
#   - doctype-policy-doc
#   - doctype-customer-feedback
#
# Idempotent: documentIds are deterministic ("doc-fake-NNNN"), so re-running
# overwrites the same set rather than appending.
#
# Usage:
#   ./scripts/seed-fake-content.sh           # default: 20 docs
#   ./scripts/seed-fake-content.sh 50
#   DYNAMODB_ENDPOINT=http://localhost:8000 ./scripts/seed-fake-content.sh 12
set -euo pipefail

COUNT="${1:-20}"
if ! [[ "$COUNT" =~ ^[0-9]+$ ]] || [[ "$COUNT" -lt 1 ]]; then
  echo "ERROR: COUNT must be a positive integer (got: $COUNT)" >&2
  exit 1
fi

DDB_ENDPOINT="${DYNAMODB_ENDPOINT:-http://localhost:18000}"
EP="--endpoint-url ${DDB_ENDPOINT} --region us-east-1"
PREFIX="${DDB_TABLE_PREFIX:-}"
CREATED_BY="${FAKE_CONTENT_CREATED_BY:-demo-user}"
NOW="$(date -u +%Y-%m-%dT%H:%M:%SZ)"

echo "Generating ${COUNT} fake typed documents into ${DDB_ENDPOINT}"
echo "  prefix=\"${PREFIX}\"  createdBy=${CREATED_BY}  now=${NOW}"
echo

put_typed_document() {
  local doc_json="$1"
  local marshalled
  marshalled="$(printf '%s' "$doc_json" | jq -c '
    def marshal:
      if type == "string" then {S: .}
      elif type == "number" then {N: (tostring)}
      elif type == "boolean" then {BOOL: .}
      elif type == "null" then {NULL: true}
      elif type == "array" then {L: (map(marshal))}
      elif type == "object" then {M: (with_entries(.value |= marshal))}
      else {S: (tostring)} end;
    with_entries(.value |= marshal)
  ')"
  aws dynamodb put-item $EP \
    --table-name "${PREFIX}typed-documents" \
    --item "${marshalled}" \
    >/dev/null
  echo "  ✓ doc: $(jq -r '.documentId + "  type=" + .typeId' <<<"$doc_json")"
}

# ─── Templates per DocType ────────────────────────────────────────────
# Templates are bash-arrays of canned content. We index modulo length so
# repeated generation cycles through the bank.

RESEARCH_TITLES=(
  "Notes on attention-router latency"
  "Cold-start cost analysis: 4.6 vs 4.7"
  "Survey: cache invalidation strategies"
  "Prompt-cache hit rate vs context shape"
  "Failure modes of in-process WAL"
  "RAFT readiness checklist for gateway"
)
RESEARCH_TOPICS=("ml" "systems" "product" "ops" "other")
RESEARCH_BODIES=(
  "Initial benchmarking shows the attention-router adds 6-9ms p95 over the baseline router. Variance dominates below the median; dig into the timer wheel."
  "Cold start dominated by import-time work in the SDK. Vendoring trims ~120ms; lazy-loading shaves another 40ms with no behavior change."
  "Tradeoffs: TTL-based vs versioned-key invalidation. Versioned keys win for fan-out reads; TTL wins for write-heavy paths. We'll likely need both."
  "Cache hit rate is highly sensitive to the prompt prefix length. Above 1024 tokens, hit rate stabilizes; below it, hit rate is noisy."
  "WAL still fsyncs per write. Group commit (async, 1ms window) is a likely win without changing durability semantics."
  "Two-node cluster + Raft is feasible once we have leader election + a snapshot story. Snapshot story is the long pole."
)
RESEARCH_TAGS_BANK=(
  "[\"perf\",\"router\"]"
  "[\"cost\",\"sdk\"]"
  "[\"cache\",\"design\"]"
  "[\"prompt-cache\",\"ml\"]"
  "[\"wal\",\"durability\"]"
  "[\"raft\",\"hardening\"]"
)

FIN_TITLES=(
  "Q1 2026 Financial Overview"
  "Q2 2026 Financial Overview"
  "Q3 2026 Financial Overview"
  "FY 2025 Annual Report"
  "Q4 2025 Closeout"
)
FIN_PERIODS=("Q1" "Q2" "Q3" "FY" "Q4")
FIN_YEARS=("2026" "2026" "2026" "2025" "2025")
FIN_SUMMARIES=(
  "Revenue grew 12% YoY on the back of three large enterprise expansions. Gross margin held at 74%."
  "Top-line growth steady at 11% YoY; spend up 8% as we onboarded the new platform team."
  "Soft quarter — pipeline coverage slipped to 2.8x. Marketing spend reallocated to mid-market."
  "Annual revenue hit \$148M, up 26% YoY. Net retention 121%."
  "Closed strong with three seven-figure deals. Cash position improved \$8M sequentially."
)
FIN_REVENUES=("38200000" "39100000" "37400000" "148000000" "41200000")

POLICY_TITLES=(
  "Acceptable Use Policy v3"
  "Data Retention Policy"
  "Vendor Security Review"
  "Code Review Standards"
  "Incident Response Runbook"
  "PII Handling Guidelines"
)
POLICY_CATEGORIES=("security" "legal" "security" "engineering" "engineering" "security")
POLICY_BODIES=(
  "All employees must use company-issued devices for production access. Personal devices are restricted to read-only company resources via the SSO-gated portal."
  "Customer data is retained for 90 days post-deletion-request. Backups follow the same retention; legal-hold paths are exempt and tracked separately."
  "All net-new SaaS vendors must complete the security review questionnaire (SIG-Lite or equivalent) before contract signature. Existing vendors re-review annually."
  "Every PR requires one approving review from a maintainer. PRs touching auth or billing require two. Auto-merge is allowed only after CI green + reviewer ack."
  "Sev-1: page on-call within 5 minutes; sev-2: within 30 minutes; sev-3: next business day. Postmortems are required for sev-1 and sev-2."
  "PII fields must be tagged with the 'pii' field-tag and only logged through the redaction-aware logger. Plaintext PII in logs is a sev-2 incident."
)
POLICY_DATES=("2026-01-15" "2026-02-01" "2026-03-10" "2026-01-22" "2026-04-01" "2026-02-18")

FEEDBACK_SUBJECTS=(
  "Editor freezes on long documents"
  "Love the new pipeline view"
  "Export to PDF is broken"
  "Feature request: bulk tag editor"
  "Approval emails going to spam"
  "Search is much faster, thanks!"
  "Mobile layout is cramped"
  "Pipelines page crashed on me"
)
FEEDBACK_BODIES=(
  "When I scroll past the 200th line in the editor, the cursor lags by ~2 seconds. Reproducible on Chrome stable. Started this week."
  "The pipeline list is way clearer now. Filtering by tag is a huge upgrade. Keep going!"
  "PDF export gives me a 500 error. Doc id is 47ab… happy to send the full id privately."
  "We tag dozens of items per week — would be huge to multi-select and tag in one go."
  "Half my approvers say the email is in spam. Would help if you publish SPF/DKIM guidance."
  "Whatever you did to search this week is night-and-day faster. Thank you!"
  "On a phone, the sidebar takes up half the screen. Can it auto-collapse below 768px?"
  "Hit a white-screen on /pipelines after editing a node. Console shows a TypeError."
)
FEEDBACK_CHANNELS=("email" "in-app" "support-portal" "in-app" "email" "in-app" "support-portal" "in-app")
FEEDBACK_SENTIMENTS=("negative" "positive" "negative" "neutral" "negative" "positive" "negative" "negative")
FEEDBACK_URGENT=("true" "false" "true" "false" "false" "false" "false" "true")

# ─── Generation loop ──────────────────────────────────────────────────
TYPES=("research" "financial" "policy" "feedback")
NUM_TYPES=${#TYPES[@]}

for ((i=0; i<COUNT; i++)); do
  TYPE_KIND="${TYPES[$((i % NUM_TYPES))]}"
  DOC_ID="doc-fake-$(printf '%04d' $i)"

  case "$TYPE_KIND" in
    research)
      IDX=$((i % ${#RESEARCH_TITLES[@]}))
      TOPIC_IDX=$((i % ${#RESEARCH_TOPICS[@]}))
      DOC="$(jq -nc \
        --arg id "$DOC_ID" \
        --arg by "$CREATED_BY" \
        --arg now "$NOW" \
        --arg title "${RESEARCH_TITLES[$IDX]}" \
        --arg topic "${RESEARCH_TOPICS[$TOPIC_IDX]}" \
        --arg body "${RESEARCH_BODIES[$IDX]}" \
        --argjson tags "${RESEARCH_TAGS_BANK[$IDX]}" \
        '{
          documentId: $id,
          typeId: "doctype-research-note",
          values: { title: $title, topic: $topic, body: $body, tags: $tags },
          createdBy: $by,
          createdAt: $now,
          updatedAt: $now
        }')"
      ;;
    financial)
      IDX=$((i % ${#FIN_TITLES[@]}))
      DOC="$(jq -nc \
        --arg id "$DOC_ID" \
        --arg by "$CREATED_BY" \
        --arg now "$NOW" \
        --arg title "${FIN_TITLES[$IDX]}" \
        --arg period "${FIN_PERIODS[$IDX]}" \
        --argjson year "${FIN_YEARS[$IDX]}" \
        --argjson revenue "${FIN_REVENUES[$IDX]}" \
        --arg summary "${FIN_SUMMARIES[$IDX]}" \
        '{
          documentId: $id,
          typeId: "doctype-financial-report",
          values: { title: $title, period: $period, year: $year, revenueUsd: $revenue, summary: $summary, filed: true },
          createdBy: $by,
          createdAt: $now,
          updatedAt: $now
        }')"
      ;;
    policy)
      IDX=$((i % ${#POLICY_TITLES[@]}))
      DOC="$(jq -nc \
        --arg id "$DOC_ID" \
        --arg by "$CREATED_BY" \
        --arg now "$NOW" \
        --arg title "${POLICY_TITLES[$IDX]}" \
        --arg category "${POLICY_CATEGORIES[$IDX]}" \
        --arg body "${POLICY_BODIES[$IDX]}" \
        --arg eff "${POLICY_DATES[$IDX]}" \
        '{
          documentId: $id,
          typeId: "doctype-policy-doc",
          values: { title: $title, category: $category, body: $body, effectiveDate: $eff, approved: true },
          createdBy: $by,
          createdAt: $now,
          updatedAt: $now
        }')"
      ;;
    feedback)
      IDX=$((i % ${#FEEDBACK_SUBJECTS[@]}))
      URGENT_BOOL="${FEEDBACK_URGENT[$IDX]}"
      DOC="$(jq -nc \
        --arg id "$DOC_ID" \
        --arg by "$CREATED_BY" \
        --arg now "$NOW" \
        --arg subj "${FEEDBACK_SUBJECTS[$IDX]}" \
        --arg body "${FEEDBACK_BODIES[$IDX]}" \
        --arg channel "${FEEDBACK_CHANNELS[$IDX]}" \
        --arg sentiment "${FEEDBACK_SENTIMENTS[$IDX]}" \
        --argjson urgent "$URGENT_BOOL" \
        '{
          documentId: $id,
          typeId: "doctype-customer-feedback",
          values: { subject: $subj, body: $body, channel: $channel, sentiment: $sentiment, urgent: $urgent },
          createdBy: $by,
          createdAt: $now,
          updatedAt: $now
        }')"
      ;;
  esac

  put_typed_document "$DOC"
done

echo
echo "Done. ${COUNT} typed documents seeded."
