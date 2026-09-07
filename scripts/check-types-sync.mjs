#!/usr/bin/env node
// Verifies pipeline types stay in sync across:
//   1. websocket-gateway/frontend/src/types/pipeline.ts (canonical)
//   2. distributed-core/src/applications/pipeline/types.ts (mirror, optional)
//   3. websocket-gateway/schemas/pipeline.schema.json
//   4. websocket-gateway/social-api/openapi/pipelines.yaml
//   5. ui-components/src/types/pipeline.ts + pipeline-contracts.ts (mirror,
//      optional) — the published component library ships its own fork of both
//      files through its `./types` export, so a run-status divergence there
//      reaches every embedder. Vocabulary-only compare; the two pipeline.ts
//      copies are intentionally forked on node-type surface.
//
// Strategy: regex-based extraction of top-level type/interface declarations.
// Schema + OpenAPI are checked by name coverage (their hand-maintained shapes
// would diff too noisily field-by-field). Documented intentional divergences
// per TYPES_SYNC.md are allow-listed.

import { readFileSync, existsSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, resolve } from 'node:path';

// Repo-relative paths so this works on any developer machine + CI.
// Script lives at <repo>/scripts/check-types-sync.mjs.
const REPO_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');

const GATEWAY_TS = resolve(REPO_ROOT, 'frontend/src/types/pipeline.ts');
// distributed-core is now an npm dep; the published tarball ships dist/
// only (no src/), so the cross-repo source compare is a local-dev-only
// nicety. Falls back gracefully when the file isn't present (existsSync
// gate below).
const DCORE_TS   = resolve(REPO_ROOT, '../distributed-core/src/applications/pipeline/types.ts');
const SCHEMA     = resolve(REPO_ROOT, 'schemas/pipeline.schema.json');
// social-api was extracted to platform-api (commit a6bab20b); its openapi
// moved with it. Sibling-checkout compare — a local-dev nicety like DCORE_TS;
// skipped gracefully when the sibling isn't present.
const OPENAPI    = resolve(REPO_ROOT, '../platform-api/openapi/pipelines.yaml');
// ui-components is consumed as an npm dep whose tarball ships dist/ only, so
// like DCORE_TS this is a sibling-checkout compare. See section 5.
const UIC_TS       = resolve(REPO_ROOT, '../ui-components/src/types/pipeline.ts');
const UIC_WIRE_TS  = resolve(REPO_ROOT, '../ui-components/src/types/pipeline-contracts.ts');
const GATEWAY_WIRE_TS = resolve(REPO_ROOT, 'frontend/src/types/pipeline-contracts.ts');

// Set TYPES_SYNC_REQUIRE_SIBLINGS=1 to turn the "sibling checkout not present"
// skips (dcore / platform-api / ui-components) into hard failures. Off by
// default so a bare clone still passes; CI runs a single-repo checkout, where
// every cross-repo section below is otherwise a silent no-op.
const REQUIRE_SIBLINGS = process.env.TYPES_SYNC_REQUIRE_SIBLINGS === '1';
let skippedSiblings = 0;

// Kernel/SDK split: dcore keeps LLMProvider as `string`, no UI-only
// publishedSnapshot, PipelineWireEvent gateway-first.
const DCORE_DIVERGENCE_ALLOWLIST = new Set(['LLMProvider', 'PipelineDefinition', 'PipelineWireEvent']);

// TYPES_SYNC.md "Types covered by this sync": only these must EXIST in both
// repos. Everything else (image/vision node data, UI helpers) is gateway +
// platform-api feature surface — dcore is the executor kernel and never
// mirrored it (see .agent/CELL-ARCHITECTURE-DESIGN "WHERE-IT-GOES SYNTHESIS").
const DCORE_COVERED = new Set([
  'PipelineEventMap', 'PipelineDefinition', 'PipelineRun', 'StepExecution',
  'ValidationResult', 'ValidationCode', 'ValidationIssue', 'PipelineWireEvent',
  'NodeData', 'TriggerNodeData', 'LLMNodeData', 'TransformNodeData',
  'ConditionNodeData', 'ActionNodeData', 'ForkNodeData', 'JoinNodeData',
  'ApprovalNodeData',
]);

// Documented intentional gateway-only members on types that exist in both
// repos (UI-side enrichments folded client-side from wire events, or
// platform-api-minted fields dcore never sees). Logged in TYPES_SYNC.md.
const DCORE_MEMBER_ALLOWLIST = {
  // `agentLive` is the streaming counterpart of dcore's persisted
  // `StepExecution.agent` — a UI-only fold of `pipeline:step:agent:tool`
  // events, exactly like `vision` folds token deltas. Never persisted, never
  // sent by the kernel; once the step completes, dcore's `agent` output is
  // the source of truth and this slot is only a fallback.
  StepExecution: new Set(['attempts', 'vision', 'images', 'patches', 'agentLive']),
  PipelineRun: new Set(['tokenUsage', 'estimatedCostUsd', 'stuckAt', 'replayAttempts', 'resumeHistory']),
  PipelineRunError: new Set(['errorCategory']),
  PatchEntry: new Set(['mode']),
  TriggerBinding: new Set(['webhookSecret']),
  TransformNodeData: new Set(['terminal']),
  // Wire events minted by platform-api's HTTP/executor layer (webhook
  // trigger, pause/resume/retry lifecycle, context-patch notifications) —
  // not emitted by the dcore kernel, so its PipelineEventMap never carried
  // them. Reconciling dcore's map is a tracked follow-up (see TYPES_SYNC.md
  // changelog 2026-08-16).
  PipelineEventMap: new Set([
    'pipeline:step:context:patched',
    'pipeline:step:context:patched-unvalidated',
    'pipeline:step:context:patch-reverted',
    'pipeline:run:paused',
    'pipeline:run:resumed',
    'pipeline:run:resumeFromStep',
    'pipeline:run:retry',
    'pipeline:webhook:triggered',
  ]),
};

// Dual-emit deprecation window: dcore migrating `pipeline.X.Y` → `pipeline:X:Y`.
// Normalize event-name separators to colons before comparison. Remove this
// when dcore + gateway have both landed the new names. See handoff notes.
const normEvents = (s) => s.replace(/pipeline\.([\w.]+)/g, (_, rest) => 'pipeline:' + rest.replace(/\./g, ':'));

// Names that need no own $defs / components.schemas entry (covered elsewhere
// or are runtime-only unions). PipelineDefinition IS the schema's root.
const COMMON_OPTIONAL = new Set([
  'NodeData', 'PipelineEventMap',
  'TriggerType', 'TransformType', 'ActionType',
  'JoinMode', 'JoinMergeStrategy', 'ApprovalTimeoutAction',
  'NodeType', 'PipelineStatus', 'LLMProvider',
  // Type-level assertion helper (`type AssertTrue<T extends true> = T`) that
  // powers the WireCarriesEveryRunStatus compile-time guard. It has no wire
  // shape at all — nothing serializes it — so it can never have a $defs or
  // components.schemas entry.
  'AssertTrue',
]);
const SCHEMA_OPTIONAL = new Set([...COMMON_OPTIONAL, 'PipelineDefinition']);

const issues = [];
const fail = (kind, name, detail = '') => issues.push({ kind, name, detail });

function read(p) { return readFileSync(p, 'utf8'); }

function extractTypeBlocks(src) {
  const norm = src
    .replace(/\/\*[\s\S]*?\*\//g, '').replace(/\/\/.*$/gm, '')
    .split('\n').map(l => l.replace(/^export\s+/, '').trimEnd())
    .filter(l => l.trim() !== '').join('\n');
  const out = new Map();
  const re = /\b(type|interface)\s+(\w+)(?:<[^>]*>)?\s*(?:=|extends[^{]*)?\s*({[\s\S]*?^}|[^;\n]+;)/gm;
  let m;
  while ((m = re.exec(norm))) out.set(m[2], m[3].trim());
  return out;
}

function memberNames(body) {
  if (!body || !body.startsWith('{')) return new Set();
  const names = new Set();
  let depth = 0;
  for (const line of body.slice(1, -1).split('\n')) {
    if (depth === 0) {
      const t = line.trim();
      // Char class includes `:` so quoted colon-form event keys
      // ('pipeline:run:started') extract — dcore uses them natively.
      const idMatch = t.match(/^(['"`]?)([A-Za-z_$][\w$.:\-]*)\1\??\s*:/);
      if (idMatch) names.add(idMatch[2]);
    }
    depth += (line.match(/{/g) || []).length - (line.match(/}/g) || []).length;
  }
  return names;
}

/**
 * Pull the string-literal members of a named type alias, e.g.
 *   export type RunStatus = | 'pending' | 'running';
 * `extractTypeBlocks` cannot see these — its body regex is single-line, so
 * every multi-line union in the file (RunStatus, StepStatus, NodeType) is
 * invisible to the schema/openapi coverage checks above. This reads them
 * directly off the source.
 */
function unionMembers(src, name) {
  const re = new RegExp(`\\btype\\s+${name}\\s*=([\\s\\S]*?);`, 'm');
  const m = re.exec(src);
  if (!m) return null;
  return new Set([...m[1].matchAll(/'([^']+)'/g)].map((x) => x[1]));
}

/**
 * Pull the string-literal members of an object PROPERTY union, e.g. the
 * `status:` field of `PipelineRunSummary`. Scoped to the interface body so a
 * same-named property elsewhere in the file cannot answer instead.
 */
function propertyUnionMembers(src, iface, prop) {
  const body = new RegExp(`\\binterface\\s+${iface}\\s*{([\\s\\S]*?)\\n}`, 'm').exec(src);
  if (!body) return null;
  const stripped = body[1].replace(/\/\*[\s\S]*?\*\//g, '').replace(/\/\/.*$/gm, '');
  const m = new RegExp(`\\b${prop}\\s*\\??\\s*:([\\s\\S]*?);`, 'm').exec(stripped);
  if (!m) return null;
  return new Set([...m[1].matchAll(/'([^']+)'/g)].map((x) => x[1]));
}

const setEq = (a, b) => a.size === b.size && [...a].every((x) => b.has(x));
const only = (a, b) => [...a].filter((x) => !b.has(x));

// 1. Canonical gateway file --------------------------------------------------
if (!existsSync(GATEWAY_TS)) {
  console.error(`✗ canonical types missing: ${GATEWAY_TS}`);
  process.exit(2);
}
const gMap = extractTypeBlocks(read(GATEWAY_TS));

// 2. Cross-repo (distributed-core) compare ----------------------------------
if (existsSync(DCORE_TS)) {
  const dMap = extractTypeBlocks(read(DCORE_TS));
  for (const name of new Set([...gMap.keys(), ...dMap.keys()])) {
    if (DCORE_DIVERGENCE_ALLOWLIST.has(name)) continue;
    if (!gMap.has(name)) {
      // dcore executor-internal types (ContextPatch, PatchResult, …) are not
      // required to be mirrored into the gateway UI layer.
      if (DCORE_COVERED.has(name)) fail('dcore-extra', name, 'in dcore not gateway');
    }
    else if (!dMap.has(name)) {
      if (DCORE_COVERED.has(name)) fail('dcore-missing', name, 'in gateway not dcore');
    }
    else {
      // Dual-emit window: compare member SETS (with separator normalization)
      // and allow dcore to legitimately carry additional members — it dual-
      // emits both old and new event names during the deprecation window.
      // Gateway must remain a subset of dcore; missing-from-dcore is the only
      // hard fail.
      const gMembers = new Set([...memberNames(gMap.get(name))].map(normEvents));
      const dMembers = new Set([...memberNames(dMap.get(name))].map(normEvents));
      const memberAllow = DCORE_MEMBER_ALLOWLIST[name] ?? new Set();
      const onlyG = [...gMembers].filter(f => !dMembers.has(f) && !memberAllow.has(f));
      if (onlyG.length) {
        fail('dcore-divergent', name, `gateway-only: ${onlyG.join(',')}`);
      }
    }
  }
} else {
  skippedSiblings++;
  if (REQUIRE_SIBLINGS) fail('sibling-missing', 'distributed-core', DCORE_TS);
  else console.warn('⚠  distributed-core types not present; cross-repo compare skipped.');
}

// 3. JSON Schema name coverage ----------------------------------------------
if (!existsSync(SCHEMA)) {
  fail('schema-missing-file', SCHEMA);
} else {
  const schema = JSON.parse(read(SCHEMA));
  const defs = new Set([...Object.keys(schema.$defs || {}), 'PipelineDefinition']);
  for (const name of gMap.keys()) {
    if (SCHEMA_OPTIONAL.has(name) || defs.has(name)) continue;
    fail('schema-missing', name, `no $defs.${name}`);
  }
  for (const v of ['Trigger', 'LLM', 'Transform', 'Condition', 'Action', 'Fork', 'Join', 'Approval']) {
    if (!defs.has(`${v}NodeData`)) fail('schema-missing-variant', `${v}NodeData`);
  }
  for (const k of ['PipelineWireEvent', 'PipelineEventType', 'PipelineRun', 'StepExecution']) {
    if (!defs.has(k)) fail('schema-missing-required', k);
  }
}

// 4. OpenAPI name coverage + endpoints --------------------------------------
if (!existsSync(OPENAPI)) {
  skippedSiblings++;
  if (REQUIRE_SIBLINGS) fail('sibling-missing', 'platform-api', OPENAPI);
  else console.warn('⚠  platform-api sibling checkout not present; openapi compare skipped.');
} else {
  const yamlSrc = read(OPENAPI);
  const schemaNames = new Set();
  const compIdx = yamlSrc.indexOf('  schemas:');
  if (compIdx >= 0) {
    const re = /^    ([A-Z][A-Za-z0-9_]*):\s*$/gm;
    let m;
    while ((m = re.exec(yamlSrc.slice(compIdx)))) schemaNames.add(m[1]);
  }
  for (const name of gMap.keys()) {
    if (COMMON_OPTIONAL.has(name) || schemaNames.has(name)) continue;
    fail('openapi-missing', name, `components.schemas.${name} not found`);
  }
  for (const v of ['Trigger', 'LLM', 'Transform', 'Condition', 'Action', 'Fork', 'Join', 'Approval']) {
    if (!schemaNames.has(`${v}NodeData`)) fail('openapi-missing-variant', `${v}NodeData`);
  }
  for (const k of ['PipelineWireEvent', 'PipelineEventType', 'PipelineRun', 'StepExecution', 'ObservabilityDashboard']) {
    if (!schemaNames.has(k)) fail('openapi-missing-required', k);
  }
  const REQUIRED_PATHS = [
    '/pipelines/{pipelineId}/runs:',
    '/pipelines/{pipelineId}/runs/{runId}:',
    '/pipelines/{pipelineId}/runs/{runId}/history:',
    '/pipelines/{runId}/approvals:',
    '/observability/dashboard:',
    '/observability/metrics:',
  ];
  for (const p of REQUIRED_PATHS) {
    if (!yamlSrc.includes(`  ${p}`)) fail('openapi-missing-path', p);
  }
  if (!/Idempotency-Key/.test(yamlSrc) || !/X-Idempotency-Replay/.test(yamlSrc)) {
    fail('openapi-missing-idempotency', 'POST /pipelines/{pipelineId}/runs');
  }
}

// 5. ui-components run-status vocabulary compare -----------------------------
//
// ui-components carries its own fork of BOTH pipeline.ts and
// pipeline-contracts.ts and re-exports them publicly via its `./types` entry,
// so every embedder parses runs through that copy. The two pipeline.ts files
// are intentionally forked on node-type surface (uic ships AgentCore palette
// nodes the app does not; the app ships image/vision nodes uic does not), so a
// blanket member diff would be pure noise. What must NOT diverge is the run
// lifecycle vocabulary — the fork that actually mis-parsed real runs, where
// uic's wire union read `succeeded`/`canceled` while every comparison site in
// the same library keyed off `completed`/`cancelled`.
if (!existsSync(UIC_TS) || !existsSync(UIC_WIRE_TS)) {
  skippedSiblings++;
  if (REQUIRE_SIBLINGS) fail('sibling-missing', 'ui-components', UIC_TS);
  else console.warn('⚠  ui-components sibling checkout not present; uic compare skipped.');
} else {
  const gSrc = read(GATEWAY_TS);
  const uSrc = read(UIC_TS);
  const uWireSrc = read(UIC_WIRE_TS);
  const gWireSrc = existsSync(GATEWAY_WIRE_TS) ? read(GATEWAY_WIRE_TS) : null;

  // 5a. RunStatus / StepStatus must be member-identical in both copies.
  for (const name of ['RunStatus', 'StepStatus']) {
    const g = unionMembers(gSrc, name);
    const u = unionMembers(uSrc, name);
    if (!g) { fail('uic-unparsed', name, `not found in ${GATEWAY_TS}`); continue; }
    if (!u) { fail('uic-missing', name, 'not found in ui-components'); continue; }
    if (!setEq(g, u)) {
      fail('uic-divergent', name,
        `gateway-only: [${only(g, u).join(',')}] uic-only: [${only(u, g).join(',')}]`);
    }
  }

  // 5b. The wire union on PipelineRunSummary.status must be member-identical.
  if (!gWireSrc) {
    fail('uic-unparsed', 'PipelineRunSummary.status', `missing ${GATEWAY_WIRE_TS}`);
  } else {
    const g = propertyUnionMembers(gWireSrc, 'PipelineRunSummary', 'status');
    const u = propertyUnionMembers(uWireSrc, 'PipelineRunSummary', 'status');
    if (!g || !u) {
      fail('uic-unparsed', 'PipelineRunSummary.status', 'could not read the union in one copy');
    } else if (!setEq(g, u)) {
      fail('uic-divergent', 'PipelineRunSummary.status',
        `gateway-only: [${only(g, u).join(',')}] uic-only: [${only(u, g).join(',')}]`);
    }
  }

  // 5c. Each copy's wire union must cover its own RunStatus. This is the
  //     runtime-visible invariant: pipelineRuns.ts casts the wire shape onto
  //     PipelineRun without translating status, so a RunStatus the wire union
  //     cannot carry is a status the UI silently drops. uic and the app each
  //     assert this at compile time via `WireCarriesEveryRunStatus`; this
  //     re-checks it here so the guard cannot be deleted unnoticed.
  const pairs = [
    ['gateway', gSrc, gWireSrc],
    ['ui-components', uSrc, uWireSrc],
  ];
  for (const [label, tsSrc, wireSrc] of pairs) {
    if (!wireSrc) continue;
    if (!/WireCarriesEveryRunStatus/.test(tsSrc)) {
      fail('uic-guard-missing', label,
        'WireCarriesEveryRunStatus compile-time guard absent from pipeline.ts');
    }
    const rs = unionMembers(tsSrc, 'RunStatus');
    const wire = propertyUnionMembers(wireSrc, 'PipelineRunSummary', 'status');
    if (!rs || !wire) continue;
    const uncovered = only(rs, wire);
    if (uncovered.length) {
      fail('uic-wire-uncovered', label,
        `wire union cannot carry RunStatus member(s): ${uncovered.join(',')}`);
    }
  }
}

// Report --------------------------------------------------------------------
if (issues.length === 0) {
  console.log(`✓ pipeline types in sync (${gMap.size} canonical types checked vs schema/openapi/dcore)`);
  process.exit(0);
}
console.error(`✗ ${issues.length} type sync issue(s):`);
for (const { kind, name, detail } of issues) {
  console.error(`  [${kind}] ${name}${detail ? ' — ' + detail : ''}`);
}
console.error('\nRule: pipeline.ts is canonical. Update schema + openapi to match.');
console.error('Cross-repo dcore drift: see TYPES_SYNC.md (allow-listed exceptions only).');
process.exit(1);
