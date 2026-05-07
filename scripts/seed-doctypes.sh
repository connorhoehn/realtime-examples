#!/usr/bin/env bash
# Seed the document-types table with a handful of canonical DocTypes used by
# the seeded pipelines, ingest items, and fake content generator.
#
# Storage shape per DocumentTypeRepository (platform-api/src/repositories/DocumentTypeRepository.ts):
#   PK: typeId (S)
#   Item: { typeId, name, description, icon, fields: [...], createdBy, createdAt, updatedAt, version }
#
# Field shape (subset, see DocumentTypeFieldItem):
#   { fieldId, name, fieldType: text|long_text|number|date|boolean|enum|reference,
#     widget, cardinality: 1|"unlimited", required, helpText, options? }
#
# Idempotent: each PutItem either creates or replaces the row by PK.
#
# Usage:
#   ./scripts/seed-doctypes.sh
#   DYNAMODB_ENDPOINT=http://localhost:8000 ./scripts/seed-doctypes.sh
set -euo pipefail

DDB_ENDPOINT="${DYNAMODB_ENDPOINT:-http://localhost:18000}"
EP="--endpoint-url ${DDB_ENDPOINT} --region us-east-1"
PREFIX="${DDB_TABLE_PREFIX:-}"
CREATED_BY="${DOCTYPE_CREATED_BY:-demo-user}"
NOW="$(date -u +%Y-%m-%dT%H:%M:%SZ)"

echo "Seeding document types into ${DDB_ENDPOINT}"
echo "  prefix=\"${PREFIX}\"  createdBy=${CREATED_BY}  now=${NOW}"
echo

# Recursive JSON → AttributeValue marshaller. Same shape as seed-pipelines.sh.
put_doctype() {
  local doctype_json="$1"
  local marshalled
  marshalled="$(printf '%s' "$doctype_json" | jq -c '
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
    --table-name "${PREFIX}document-types" \
    --item "${marshalled}" \
    >/dev/null
  echo "  ✓ doctype: $(jq -r '.typeId + "  (" + .name + ")"' <<<"$doctype_json")"
}

# ─── 1. Research Note ─────────────────────────────────────────────────
RESEARCH_NOTE="$(jq -nc --arg now "${NOW}" --arg by "${CREATED_BY}" '{
  typeId: "doctype-research-note",
  name: "Research Note",
  description: "Free-form research write-up with topic + tags.",
  icon: "🔬",
  version: 1,
  createdBy: $by,
  createdAt: $now,
  updatedAt: $now,
  fields: [
    { fieldId: "title",   name: "Title",   fieldType: "text",      widget: "text_field", cardinality: 1, required: true,  helpText: "One-line summary of the note." },
    { fieldId: "topic",   name: "Topic",   fieldType: "enum",      widget: "select",     cardinality: 1, required: true,  helpText: "Primary research area.", options: ["ml","systems","product","ops","other"] },
    { fieldId: "body",    name: "Body",    fieldType: "long_text", widget: "textarea",   cardinality: 1, required: true,  helpText: "Full research write-up." },
    { fieldId: "tags",    name: "Tags",    fieldType: "text",      widget: "text_field", cardinality: "unlimited", required: false, helpText: "Free-form tags." }
  ]
}')"
put_doctype "${RESEARCH_NOTE}"

# ─── 2. Financial Report ──────────────────────────────────────────────
FINANCIAL_REPORT="$(jq -nc --arg now "${NOW}" --arg by "${CREATED_BY}" '{
  typeId: "doctype-financial-report",
  name: "Financial Report",
  description: "Quarterly/annual financial report with structured numerics.",
  icon: "💰",
  version: 1,
  createdBy: $by,
  createdAt: $now,
  updatedAt: $now,
  fields: [
    { fieldId: "title",      name: "Title",      fieldType: "text",      widget: "text_field",  cardinality: 1, required: true,  helpText: "Report name." },
    { fieldId: "period",     name: "Period",     fieldType: "enum",      widget: "select",      cardinality: 1, required: true,  helpText: "Reporting period.", options: ["Q1","Q2","Q3","Q4","FY"] },
    { fieldId: "year",       name: "Year",       fieldType: "number",    widget: "number_input",cardinality: 1, required: true,  helpText: "Fiscal year." },
    { fieldId: "revenueUsd", name: "Revenue (USD)", fieldType: "number", widget: "number_input",cardinality: 1, required: false, helpText: "Top-line revenue." },
    { fieldId: "summary",    name: "Summary",    fieldType: "long_text", widget: "textarea",    cardinality: 1, required: true,  helpText: "Executive summary." },
    { fieldId: "filed",      name: "Filed",      fieldType: "boolean",   widget: "checkbox",    cardinality: 1, required: false, helpText: "Has been filed externally." }
  ]
}')"
put_doctype "${FINANCIAL_REPORT}"

# ─── 3. Policy Document ───────────────────────────────────────────────
POLICY_DOC="$(jq -nc --arg now "${NOW}" --arg by "${CREATED_BY}" '{
  typeId: "doctype-policy-doc",
  name: "Policy Document",
  description: "Internal policy with effective date and approval state.",
  icon: "📋",
  version: 1,
  createdBy: $by,
  createdAt: $now,
  updatedAt: $now,
  fields: [
    { fieldId: "title",         name: "Title",         fieldType: "text",      widget: "text_field", cardinality: 1, required: true,  helpText: "Policy title." },
    { fieldId: "category",      name: "Category",      fieldType: "enum",      widget: "select",     cardinality: 1, required: true,  helpText: "Policy domain.", options: ["security","hr","finance","engineering","legal"] },
    { fieldId: "body",          name: "Policy Body",   fieldType: "long_text", widget: "textarea",   cardinality: 1, required: true,  helpText: "Full policy text." },
    { fieldId: "effectiveDate", name: "Effective Date",fieldType: "date",      widget: "date_picker",cardinality: 1, required: true,  helpText: "When the policy takes effect." },
    { fieldId: "approved",      name: "Approved",      fieldType: "boolean",   widget: "checkbox",   cardinality: 1, required: false, helpText: "Has been formally approved." }
  ]
}')"
put_doctype "${POLICY_DOC}"

# ─── 4. Customer Feedback ─────────────────────────────────────────────
CUSTOMER_FEEDBACK="$(jq -nc --arg now "${NOW}" --arg by "${CREATED_BY}" '{
  typeId: "doctype-customer-feedback",
  name: "Customer Feedback",
  description: "Inbound customer feedback for triage by the routing pipeline.",
  icon: "💬",
  version: 1,
  createdBy: $by,
  createdAt: $now,
  updatedAt: $now,
  fields: [
    { fieldId: "subject",   name: "Subject",   fieldType: "text",      widget: "text_field", cardinality: 1, required: true,  helpText: "Short subject line." },
    { fieldId: "body",      name: "Body",      fieldType: "long_text", widget: "textarea",   cardinality: 1, required: true,  helpText: "Full feedback text." },
    { fieldId: "channel",   name: "Channel",   fieldType: "enum",      widget: "select",     cardinality: 1, required: true,  helpText: "Where the feedback came from.", options: ["email","support-portal","social","in-app","survey"] },
    { fieldId: "sentiment", name: "Sentiment", fieldType: "enum",      widget: "select",     cardinality: 1, required: false, helpText: "Pre-classified sentiment.", options: ["positive","neutral","negative","unknown"] },
    { fieldId: "urgent",    name: "Urgent",    fieldType: "boolean",   widget: "checkbox",   cardinality: 1, required: false, helpText: "Needs same-day response." }
  ]
}')"
put_doctype "${CUSTOMER_FEEDBACK}"

echo
echo "Done. 4 document types seeded."
