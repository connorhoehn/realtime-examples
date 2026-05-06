#!/usr/bin/env bash
# Seed the pipeline-definitions table with example pipelines that have valid
# trigger nodes — so manual / event runs don't immediately fail with
# "No trigger node in definition".
#
# Pipelines seeded (under userId="demo-user"):
#   1. pipeline-doc-summary           — Trigger → LLM → action:post-comment
#   2. pipeline-policy-review         — Trigger → Condition → Approval → action
#   3. pipeline-customer-feedback-routing — Trigger → LLM (classify) → Branch
#   4. pipeline-research-summary      — Trigger → LLM → action:update-document
#
# Storage shape per definitions-repository.ts:
#   PK: userId (S)
#   SK: pipelineId (S)
#   Item: { userId, pipelineId, definition: <full PipelineDefinition>, updatedAt }
#
# Idempotent: each PutItem either creates or replaces the row by PK+SK.
#
# Usage:
#   ./scripts/seed-pipelines.sh
#   DYNAMODB_ENDPOINT=http://localhost:8000 ./scripts/seed-pipelines.sh
#   PIPELINE_OWNER_USER_ID=alice ./scripts/seed-pipelines.sh
set -euo pipefail

DDB_ENDPOINT="${DYNAMODB_ENDPOINT:-http://localhost:18000}"
EP="--endpoint-url ${DDB_ENDPOINT} --region us-east-1"
PREFIX="${DDB_TABLE_PREFIX:-}"
USER_ID="${PIPELINE_OWNER_USER_ID:-demo-user}"

NOW="$(date -u +%Y-%m-%dT%H:%M:%SZ)"

echo "Seeding pipeline definitions into ${DDB_ENDPOINT}"
echo "  prefix=\"${PREFIX}\"  userId=${USER_ID}  now=${NOW}"
echo

# DDB AttributeValue marshaller — recursively encodes a JSON value into the
# low-level AttributeValue shape that aws-cli's put-item expects. Native JSON
# numbers become {N}, strings {S}, bools {BOOL}, nulls {NULL}, arrays {L},
# objects {M}. Production reads via DynamoDBDocumentClient; this matches what
# the docClient marshaller would have produced.
put_pipeline() {
  local pipeline_id="$1"
  local definition_json="$2"
  local item_json
  item_json="$(jq -nc \
    --arg uid "${USER_ID}" \
    --arg pid "${pipeline_id}" \
    --arg now "${NOW}" \
    --argjson def "${definition_json}" \
    '{userId:$uid, pipelineId:$pid, definition:$def, updatedAt:$now}')"
  local marshalled
  marshalled="$(printf '%s' "$item_json" | jq -c '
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
    --table-name "${PREFIX}pipeline-definitions" \
    --item "${marshalled}" \
    >/dev/null
  echo "  ✓ pipeline: ${pipeline_id} (trigger=$(jq -r '.triggerBinding.event // "manual"' <<<"$definition_json"))"
}

# ─── 1. doc-summary: Trigger → LLM → action:post-comment ──────────────
DOC_SUMMARY="$(jq -nc --arg now "${NOW}" --arg user "${USER_ID}" '{
  id: "pipeline-doc-summary",
  name: "Document Summary",
  description: "Summarize a finalized document and post the summary as a comment.",
  icon: "📄",
  tags: ["summary","docs"],
  version: 1,
  status: "published",
  publishedVersion: 1,
  triggerBinding: { event: "document.finalize" },
  nodes: [
    {
      id: "node-trigger",
      type: "trigger",
      position: { x: 40, y: 200 },
      data: { type: "trigger", triggerType: "document.finalize" }
    },
    {
      id: "node-llm",
      type: "llm",
      position: { x: 320, y: 200 },
      data: {
        type: "llm",
        provider: "bedrock",
        model: "claude-haiku-4-5",
        systemPrompt: "Summarize the following document in 2-3 concise sentences.",
        userPromptTemplate: "{{context.documentBody}}",
        temperature: 0.3,
        maxTokens: 512,
        streaming: true
      }
    },
    {
      id: "node-comment",
      type: "action",
      position: { x: 600, y: 200 },
      data: {
        type: "action",
        actionType: "post-comment",
        config: { body: "{{context.steps.node-llm.response}}" },
        idempotent: true,
        onError: "fail-run"
      }
    }
  ],
  edges: [
    { id: "e1", source: "node-trigger", sourceHandle: "out", target: "node-llm",     targetHandle: "in" },
    { id: "e2", source: "node-llm",     sourceHandle: "out", target: "node-comment", targetHandle: "in" }
  ],
  createdAt: $now,
  updatedAt: $now,
  createdBy: $user
}')"
put_pipeline "pipeline-doc-summary" "${DOC_SUMMARY}"

# ─── 2. policy-review: Trigger → Condition → Approval → action ────────
POLICY_REVIEW="$(jq -nc --arg now "${NOW}" --arg user "${USER_ID}" '{
  id: "pipeline-policy-review",
  name: "Policy Review",
  description: "Route policy-doc finalizations through compliance condition + approval gate.",
  icon: "📋",
  tags: ["policy","approval","compliance"],
  version: 1,
  status: "published",
  publishedVersion: 1,
  triggerBinding: { event: "document.finalize", documentTypeId: "doctype-policy-doc" },
  nodes: [
    {
      id: "node-trigger",
      type: "trigger",
      position: { x: 40, y: 200 },
      data: { type: "trigger", triggerType: "document.finalize", documentTypeId: "doctype-policy-doc" }
    },
    {
      id: "node-condition",
      type: "condition",
      position: { x: 320, y: 200 },
      data: {
        type: "condition",
        expression: "$.context.documentBody.length > 200",
        label: "non-trivial policy?"
      }
    },
    {
      id: "node-approval",
      type: "approval",
      position: { x: 600, y: 200 },
      data: {
        type: "approval",
        approvers: [
          { type: "role", value: "compliance-reviewer" }
        ],
        requiredCount: 1,
        timeoutMs: 86400000,
        timeoutAction: "escalate",
        message: "Please review this policy update for compliance."
      }
    },
    {
      id: "node-notify",
      type: "action",
      position: { x: 880, y: 200 },
      data: {
        type: "action",
        actionType: "notify",
        config: { channel: "policy-updates", text: "Policy approved." },
        idempotent: true,
        onError: "fail-run"
      }
    }
  ],
  edges: [
    { id: "e1", source: "node-trigger",   sourceHandle: "out",      target: "node-condition", targetHandle: "in" },
    { id: "e2", source: "node-condition", sourceHandle: "true",     target: "node-approval",  targetHandle: "in" },
    { id: "e3", source: "node-approval",  sourceHandle: "approved", target: "node-notify",    targetHandle: "in" }
  ],
  createdAt: $now,
  updatedAt: $now,
  createdBy: $user
}')"
put_pipeline "pipeline-policy-review" "${POLICY_REVIEW}"

# ─── 3. customer-feedback-routing: Trigger → LLM classify → Branch ───
CUSTOMER_FEEDBACK="$(jq -nc --arg now "${NOW}" --arg user "${USER_ID}" '{
  id: "pipeline-customer-feedback-routing",
  name: "Customer Feedback Routing",
  description: "Classify inbound customer feedback and fan out to the right team.",
  icon: "💬",
  tags: ["customer","triage","routing"],
  version: 1,
  status: "published",
  publishedVersion: 1,
  triggerBinding: { event: "document.submit", documentTypeId: "doctype-customer-feedback" },
  nodes: [
    {
      id: "node-trigger",
      type: "trigger",
      position: { x: 40, y: 200 },
      data: { type: "trigger", triggerType: "document.submit", documentTypeId: "doctype-customer-feedback" }
    },
    {
      id: "node-classify",
      type: "llm",
      position: { x: 320, y: 200 },
      data: {
        type: "llm",
        provider: "bedrock",
        model: "claude-haiku-4-5",
        systemPrompt: "Classify this customer feedback as one of: bug, feature-request, complaint, praise. Respond with only the category word.",
        userPromptTemplate: "{{context.documentBody}}",
        temperature: 0.0,
        maxTokens: 16,
        streaming: false
      }
    },
    {
      id: "node-fork",
      type: "fork",
      position: { x: 600, y: 200 },
      data: { type: "fork", branchCount: 2, branchLabels: ["engineering", "success"] }
    },
    {
      id: "node-route-eng",
      type: "action",
      position: { x: 880, y: 80 },
      data: {
        type: "action",
        actionType: "notify",
        config: { channel: "eng-triage", text: "New feedback: {{context.steps.node-classify.response}}" },
        idempotent: true,
        onError: "route-error"
      }
    },
    {
      id: "node-route-success",
      type: "action",
      position: { x: 880, y: 320 },
      data: {
        type: "action",
        actionType: "notify",
        config: { channel: "customer-success", text: "Feedback routed: {{context.steps.node-classify.response}}" },
        idempotent: true,
        onError: "route-error"
      }
    }
  ],
  edges: [
    { id: "e1", source: "node-trigger",  sourceHandle: "out",      target: "node-classify",      targetHandle: "in" },
    { id: "e2", source: "node-classify", sourceHandle: "out",      target: "node-fork",          targetHandle: "in" },
    { id: "e3", source: "node-fork",     sourceHandle: "branch-1", target: "node-route-eng",     targetHandle: "in" },
    { id: "e4", source: "node-fork",     sourceHandle: "branch-2", target: "node-route-success", targetHandle: "in" }
  ],
  createdAt: $now,
  updatedAt: $now,
  createdBy: $user
}')"
put_pipeline "pipeline-customer-feedback-routing" "${CUSTOMER_FEEDBACK}"

# ─── 4. research-summary: Trigger → LLM → update-document ─────────────
RESEARCH_SUMMARY="$(jq -nc --arg now "${NOW}" --arg user "${USER_ID}" '{
  id: "pipeline-research-summary",
  name: "Research Note Auto-Tag",
  description: "When a research note is finalized, summarize and write tags back into the typed-document.",
  icon: "🔬",
  tags: ["research","summary","auto-tag"],
  version: 1,
  status: "published",
  publishedVersion: 1,
  triggerBinding: { event: "document.finalize", documentTypeId: "doctype-research-note" },
  nodes: [
    {
      id: "node-trigger",
      type: "trigger",
      position: { x: 40, y: 200 },
      data: { type: "trigger", triggerType: "document.finalize", documentTypeId: "doctype-research-note" }
    },
    {
      id: "node-llm",
      type: "llm",
      position: { x: 320, y: 200 },
      data: {
        type: "llm",
        provider: "bedrock",
        model: "claude-haiku-4-5",
        systemPrompt: "Read this research note and produce a JSON object: {summary: string, tags: string[]}.",
        userPromptTemplate: "{{context.documentBody}}",
        temperature: 0.2,
        maxTokens: 512,
        streaming: false
      }
    },
    {
      id: "node-update",
      type: "action",
      position: { x: 600, y: 200 },
      data: {
        type: "action",
        actionType: "update-document",
        config: {
          field: "auto",
          value: "{{context.steps.node-llm.response}}"
        },
        idempotent: true,
        onError: "fail-run"
      }
    }
  ],
  edges: [
    { id: "e1", source: "node-trigger", sourceHandle: "out", target: "node-llm",    targetHandle: "in" },
    { id: "e2", source: "node-llm",     sourceHandle: "out", target: "node-update", targetHandle: "in" }
  ],
  createdAt: $now,
  updatedAt: $now,
  createdBy: $user
}')"
put_pipeline "pipeline-research-summary" "${RESEARCH_SUMMARY}"

echo
echo "Done. ${USER_ID} now owns 4 pipeline definitions with valid trigger nodes."
