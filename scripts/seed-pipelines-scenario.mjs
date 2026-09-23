#!/usr/bin/env node
// scripts/seed-pipelines-scenario.mjs
//
// Seeds the Pipelines directory from docs/design/pipelines-page (the mockup's
// twelve rows) for one person against the running stack, through the real
// platform APIs. Idempotent: every step looks before it writes, so running it
// twice changes nothing.
//
//   node scripts/seed-pipelines-scenario.mjs [--owner dev-connor] [--no-backdate]
//
// What it produces (see docs/design/pipelines-page/README.md):
//
//   Documents & presentations  the system rows (Document agent edit, Document
//                              transform, Document suggestion review, Diagram
//                              from a description) plus "Presentation edit"
//                              (`deck-revise`) with a REAL last-run rollup of
//                              "1 of 5 failed": five runs are triggered through
//                              POST /api/pipelines/deck-revise/runs, four that
//                              complete and one that fails deterministically.
//   Agents & experiments       the system row "Agent loop" (`chat-agent-loop`)
//                              with one real failed run — stored as a copy for
//                              the owner when the pod has not registered it yet
//                              (it does so on the first /agent run) — and the
//                              draft "ZZ scratch live output test" (`experiment`).
//   Conversations & media      the five system rows; nothing to seed.
//
// The runs are real: each one is executed by the platform executor and its
// rollup row is written by the run-rollup subscriber from the run's own
// lifecycle events. What is NOT real is the graph they run: the trigger API
// accepts an inline definition (the id must match the route), and the seed
// sends a two-node graph — a `transform` step, which the executor completes
// and marks `simulated: true`, or a `condition` step with an expression the
// executor cannot evaluate, which it fails by design. That keeps five
// "Presentation edit" runs from costing five model calls on a real deck.
//
// `--no-backdate` leaves the runs stamped now. By default the seed then
// shifts the timestamps on the run rows it created and rewrites the rollup
// row from them, so the pill reads "1 of 5 failed · 29m ago" and "Failed ·
// 10h ago" like the mockup. That is the one raw table write in this script
// (the Active Now seed writes `pipeline-runs` the same way); the definitions
// go through PUT /api/pipelines/defs/:id and nothing is deleted.
//
// Environment: API_URL (default :13001), DDB_ENDPOINT (default :18000),
// DDB_TABLE_PREFIX (when the stack runs against shared DDB), WORK_GRAPH_ORG.

import { DynamoDBClient } from '@aws-sdk/client-dynamodb';
import { DynamoDBDocumentClient, GetCommand, PutCommand } from '@aws-sdk/lib-dynamodb';

const API = process.env.API_URL || 'http://localhost:13001';
const DDB = process.env.DDB_ENDPOINT || 'http://localhost:18000';
const PREFIX = process.env.DDB_TABLE_PREFIX || '';
const ORG = process.env.WORK_GRAPH_ORG || 'dev-org';

function flag(name, fallback) {
  const index = process.argv.indexOf(`--${name}`);
  return index < 0 ? fallback : process.argv[index + 1];
}
const OWNER = flag('owner', 'dev-connor');
const BACKDATE = !process.argv.includes('--no-backdate');
const SEED_TAG = 'seed:pipelines-scenario';

/** Dev token the platform's local auth accepts: unsigned, org claim in both spellings. */
function token(sub) {
  const first = sub.replace(/^dev-/, '');
  const name = first.charAt(0).toUpperCase() + first.slice(1);
  const payload = Buffer.from(JSON.stringify({
    sub,
    email: `${first.toLowerCase()}.local@local.dev`,
    given_name: name,
    family_name: 'Local',
    org_id: ORG,
    'custom:orgId': ORG,
    exp: 9999999999,
  })).toString('base64url');
  return `eyJhbGciOiJub25lIn0.${payload}.dev`;
}

async function api(path, body, method = body ? 'POST' : 'GET', headers = {}) {
  const response = await fetch(`${API}${path}`, {
    method,
    headers: { Authorization: `Bearer ${token(OWNER)}`, 'Content-Type': 'application/json', ...headers },
    ...(body ? { body: JSON.stringify(body) } : {}),
  });
  if (!response.ok) throw new Error(`${method} ${path} as ${OWNER}: ${response.status} ${await response.text()}`);
  return response.status === 204 ? null : response.json();
}

const ddb = DynamoDBDocumentClient.from(new DynamoDBClient({
  endpoint: DDB,
  region: process.env.AWS_REGION || 'us-east-1',
  credentials: { accessKeyId: 'local', secretAccessKey: 'local' },
}), { marshallOptions: { removeUndefinedValues: true } });
const table = (name) => `${PREFIX}${name}`;

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const minutes = (n) => n * 60_000;
const hours = (n) => n * 3_600_000;

// ─── definitions ─────────────────────────────────────────────────────────

const ZZ_SCRATCH_ID = 'zz-scratch-live-output-test';
const AGENT_LOOP_ID = 'chat-agent-loop';
const DECK_REVISE_ID = 'deck-revise';

function pos(x) { return { x, y: 120 }; }
function chain(nodes) {
  return nodes.slice(1).map((n, i) => ({ id: `e${i + 1}`, source: nodes[i].id, sourceHandle: 'out', target: n.id, targetHandle: 'in' }));
}

/** The user draft from the mockup's "Agents & experiments" group. */
function zzScratchDefinition(now) {
  const nodes = [
    { id: 'trigger', type: 'trigger', position: pos(0), data: { type: 'trigger', triggerType: 'manual', label: 'Manual' } },
    { id: 'emit', type: 'transform', position: pos(200), data: { type: 'transform', label: 'Emit live output', transformType: 'passthrough' } },
    { id: 'check', type: 'transform', position: pos(400), data: { type: 'transform', label: 'Check the stream', transformType: 'passthrough' } },
  ];
  return {
    id: ZZ_SCRATCH_ID,
    name: 'ZZ scratch live output test',
    description: 'Test live output',
    workType: 'agents',
    kind: 'experiment',
    route: ['Manual', 'Emit', 'Check'],
    origin: { kind: 'blank' },
    tags: [SEED_TAG],
    version: 1,
    status: 'draft',
    nodes,
    edges: chain(nodes),
    createdAt: now,
    updatedAt: now,
    createdBy: OWNER,
  };
}

/**
 * The mockup's "Agent loop" row, stored only when the platform has not yet
 * registered its own `chat-agent-loop` (see step 2 in `main`). Same name,
 * description, group and route the platform's registration shows; plain
 * transform steps stand in for the devbox loop, since the executor never runs
 * this stored graph — the seeded run below sends its own inline definition.
 */
function agentLoopDefinition(now) {
  const nodes = [
    { id: 'trigger', type: 'trigger', position: pos(0), data: { type: 'trigger', triggerType: 'platform', label: '/agent command' } },
    { id: 'plan', type: 'transform', position: pos(200), data: { type: 'transform', label: 'Plan', transformType: 'passthrough' } },
    { id: 'loop', type: 'transform', position: pos(400), data: { type: 'transform', label: 'Devbox loop', transformType: 'passthrough' } },
    { id: 'report', type: 'transform', position: pos(600), data: { type: 'transform', label: 'Report', transformType: 'passthrough' } },
  ];
  return {
    id: AGENT_LOOP_ID,
    name: 'Agent loop',
    description: 'Run an agent on a work item',
    workType: 'agents',
    kind: 'agent',
    route: ['/agent', 'Plan', 'Devbox loop', 'Report'],
    origin: { kind: 'system' },
    tags: [SEED_TAG],
    version: 1,
    status: 'published',
    nodes,
    edges: chain(nodes),
    createdAt: now,
    updatedAt: now,
    createdBy: OWNER,
  };
}

// ─── runs ────────────────────────────────────────────────────────────────

/** A graph the executor finishes in milliseconds: trigger → simulated transform. */
function completingGraph(pipelineId, name) {
  const nodes = [
    { id: 'trigger', type: 'trigger', position: pos(0), data: { type: 'trigger', triggerType: 'manual', label: 'Seed trigger' } },
    { id: 'step', type: 'transform', position: pos(200), data: { type: 'transform', label: 'Seed step (simulated)', transformType: 'passthrough' } },
  ];
  return { id: pipelineId, name, version: 1, status: 'published', nodes, edges: chain(nodes) };
}

/**
 * A graph the executor fails deterministically: a condition whose expression it
 * cannot evaluate fails the step (distributed-core PipelineExecutor,
 * `simulateUnsupportedConditions` is off in platform-api). The same trick the
 * pipeline-failure e2e spec uses.
 */
function failingGraph(pipelineId, name) {
  const nodes = [
    { id: 'trigger', type: 'trigger', position: pos(0), data: { type: 'trigger', triggerType: 'manual', label: 'Seed trigger' } },
    { id: 'fail', type: 'condition', position: pos(200), data: { type: 'condition', label: 'Seed failure (unsupported condition)', expression: 'Math.random() > 0.5' } },
  ];
  return { id: pipelineId, name, version: 1, status: 'published', nodes, edges: chain(nodes) };
}

const TERMINAL = new Set(['completed', 'failed', 'cancelled', 'interrupted', 'rejected', 'stuck']);

async function triggerRun(pipelineId, definition, slot) {
  const out = await api(`/api/pipelines/${pipelineId}/runs`, {
    definition,
    triggerPayload: { seed: SEED_TAG, slot },
  });
  return out.runId;
}

async function waitTerminal(pipelineId, runId, timeoutMs = 60_000) {
  const until = Date.now() + timeoutMs;
  let last = 'unknown';
  while (Date.now() < until) {
    const run = await api(`/api/pipelines/${pipelineId}/runs/${runId}`).catch(() => null);
    last = run?.status ?? last;
    if (TERMINAL.has(last)) return last;
    await sleep(500);
  }
  throw new Error(`run ${pipelineId}/${runId} still ${last} after ${timeoutMs}ms`);
}

/** Runs a slot list in order, newest last; returns [{ runId, status, slot }]. */
async function seedRuns(pipelineId, name, slots) {
  const made = [];
  for (const slot of slots) {
    const graph = slot.status === 'failed' ? failingGraph(pipelineId, name) : completingGraph(pipelineId, name);
    const runId = await triggerRun(pipelineId, graph, slot.id);
    const status = await waitTerminal(pipelineId, runId);
    if (status !== slot.status) throw new Error(`run ${runId} for slot ${slot.id} ended ${status}, wanted ${slot.status}`);
    console.log(`[seed] ${pipelineId} run ${runId} ${status} (${slot.id})`);
    made.push({ ...slot, runId, status });
  }
  return made;
}

// ─── backdating (raw table write, the runs stay real) ────────────────────

const SHIFTED_KEYS = new Set(['startedAt', 'completedAt', 'lastEventAt', 'at', 'interruptedAt', 'stuckAt']);
const ISO = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d+)?Z$/;

/** Every lifecycle timestamp on the row, moved by the same delta, so step times still line up. */
function shiftTimestamps(value, deltaMs, key) {
  if (Array.isArray(value)) return value.map((v) => shiftTimestamps(v, deltaMs));
  if (value && typeof value === 'object') {
    return Object.fromEntries(Object.entries(value).map(([k, v]) => [k, shiftTimestamps(v, deltaMs, k)]));
  }
  if (typeof value === 'string' && key && SHIFTED_KEYS.has(key) && ISO.test(value)) {
    return new Date(new Date(value).getTime() + deltaMs).toISOString();
  }
  return value;
}

async function backdateRun(pipelineId, runId, startedAtTarget) {
  const { Item } = await ddb.send(new GetCommand({ TableName: table('pipeline-runs'), Key: { pipelineId, runId } }));
  if (!Item) throw new Error(`no run row ${pipelineId}/${runId} to backdate`);
  const delta = startedAtTarget.getTime() - new Date(Item.startedAt).getTime();
  const shifted = shiftTimestamps(Item, delta);
  await ddb.send(new PutCommand({
    TableName: table('pipeline-runs'),
    Item: shifted,
    ConditionExpression: 'attribute_exists(runId) AND startedAt = :was',
    ExpressionAttributeValues: { ':was': Item.startedAt },
  }));
  return shifted;
}

const BAD = new Set(['failed', 'interrupted', 'stuck']);
const LIVE = new Set(['running', 'awaiting_approval']);

/**
 * Rewrites the rollup row from the run table the way `rollupFromRuns` does
 * (platform-api `pipeline/run-rollup.ts`): newest five by startedAt. The put
 * yields to a newer row, like the subscriber's own write.
 */
async function rewriteRollup(pipelineId) {
  const { runs = [] } = await api(`/api/pipelines/${pipelineId}/runs`);
  const sorted = runs
    .map((r) => ({ runId: r.runId ?? r.id, status: r.status, startedAt: r.startedAt, completedAt: r.completedAt }))
    .filter((r) => r.runId && r.startedAt)
    .sort((a, b) => (a.startedAt === b.startedAt ? (a.runId < b.runId ? 1 : -1) : a.startedAt < b.startedAt ? 1 : -1));
  const recent = sorted.slice(0, 5).map((r) => ({ ...r, at: r.completedAt ?? r.startedAt }));
  const newest = recent[0];
  const { Item: existing } = await ddb.send(new GetCommand({ TableName: table('pipeline-run-rollups'), Key: { pipelineId } }));
  const updatedAt = new Date().toISOString();
  const row = {
    pipelineId,
    lastRunId: newest?.runId ?? '',
    lastRunAt: newest?.startedAt ?? '',
    lastRunStatus: newest?.status ?? null,
    recent,
    failedOfRecent: recent.filter((r) => BAD.has(r.status)).length,
    runningCount: recent.filter((r) => LIVE.has(r.status)).length,
    runCount: Math.max(Number(existing?.runCount ?? 0), sorted.length),
    updatedAt,
  };
  await ddb.send(new PutCommand({
    TableName: table('pipeline-run-rollups'),
    Item: row,
    ConditionExpression: 'attribute_not_exists(pipelineId) OR updatedAt < :at',
    ExpressionAttributeValues: { ':at': updatedAt },
  }));
  return row;
}

// ─── main ────────────────────────────────────────────────────────────────

function pill(rollup, status) {
  if (!rollup || !rollup.lastRunStatus) return status === 'draft' ? 'Draft' : 'Published';
  if (rollup.lastRunStatus === 'failed') return `Failed · ${rollup.lastRunAt}`;
  if (rollup.failedOfRecent > 0) return `${rollup.failedOfRecent} of ${rollup.recent.length} failed · ${rollup.lastRunAt}`;
  if (LIVE.has(rollup.lastRunStatus)) return rollup.lastRunStatus;
  return status === 'draft' ? 'Draft' : 'Published';
}

async function listDirectory() {
  const { pipelines } = await api('/api/pipelines/defs?include=rollup');
  return new Map(pipelines.map((p) => [p.id, p]));
}

async function main() {
  const health = await fetch(`${API}/health`).then((r) => r.status).catch(() => 0);
  if (health !== 200) throw new Error(`platform-api at ${API} answered ${health}; is the :13001 forward up? (tilt trigger port-platform-api)`);

  const now = new Date();
  const nowIso = now.toISOString();
  let dir = await listDirectory();
  const report = { owner: OWNER, definitions: [], runs: {}, rollups: {} };

  // 1. The draft experiment.
  if (dir.has(ZZ_SCRATCH_ID)) {
    console.log(`[seed] ${ZZ_SCRATCH_ID} already stored`);
  } else {
    await api(`/api/pipelines/defs/${ZZ_SCRATCH_ID}`, zzScratchDefinition(nowIso), 'PUT');
    console.log(`[seed] stored draft ${ZZ_SCRATCH_ID}`);
  }
  report.definitions.push(ZZ_SCRATCH_ID);

  // 2. "Agent loop" is a system row, but platform-api registers `chat-agent-loop`
  //    LAZILY — inside the first `/agent` chat-command run of a pod process
  //    (`chatCommandRegistry.ts`, see PLAN.md §5.1) — so a freshly started pod
  //    does not list it. When the directory lacks it, the seed stores a copy
  //    for OWNER so the mockup's row exists. The copy is a stored row: not
  //    `readOnly`, so its "⋯" menu carries Rename/Archive/Delete, and once the
  //    platform does register the system row this copy shadows it for OWNER.
  //    `DELETE /api/pipelines/defs/chat-agent-loop` restores the system row.
  let agentLoop = dir.get(AGENT_LOOP_ID);
  if (!agentLoop) {
    await api(`/api/pipelines/defs/${AGENT_LOOP_ID}`, agentLoopDefinition(nowIso), 'PUT');
    console.warn(`[seed] ${AGENT_LOOP_ID} was not in the directory (platform-api registers it on the first /agent run); stored a copy for ${OWNER}`);
    agentLoop = (await listDirectory()).get(AGENT_LOOP_ID);
    if (!agentLoop) throw new Error(`${AGENT_LOOP_ID} is still not in the directory after PUT`);
    report.definitions.push(AGENT_LOOP_ID);
  } else if (!agentLoop.readOnly) {
    console.warn(`[seed] ${AGENT_LOOP_ID} is a stored copy for ${OWNER}, not the system row; DELETE /api/pipelines/defs/${AGENT_LOOP_ID} restores the system row`);
  }

  // 3. "Presentation edit": 1 of 5 failed, newest completed.
  const deck = (await listDirectory()).get(DECK_REVISE_ID);
  if (!deck) throw new Error(`${DECK_REVISE_ID} is not in the directory; is platform-api running the system pipelines?`);
  const deckRollup = deck.rollup;
  const deckDone = deckRollup && deckRollup.recent?.length >= 5 && deckRollup.failedOfRecent >= 1
    && deckRollup.lastRunStatus !== 'failed' && !LIVE.has(deckRollup.lastRunStatus);
  if (deckDone) {
    console.log(`[seed] ${DECK_REVISE_ID} rollup already reads "${deckRollup.failedOfRecent} of ${deckRollup.recent.length} failed"`);
    report.runs[DECK_REVISE_ID] = 'kept';
  } else {
    // Oldest first, so the newest (last) run is a completed one.
    const slots = [
      { id: 'completed-4', status: 'completed', agoMs: hours(3) },
      { id: 'completed-3', status: 'completed', agoMs: hours(2) },
      { id: 'completed-2', status: 'completed', agoMs: minutes(70) },
      { id: 'failed-1', status: 'failed', agoMs: minutes(52) },
      { id: 'completed-1', status: 'completed', agoMs: minutes(29) },
    ];
    const made = await seedRuns(DECK_REVISE_ID, deck.name, slots);
    report.runs[DECK_REVISE_ID] = made;
    if (BACKDATE) {
      await sleep(1500); // let the subscriber and persistence settle before the rewrite
      for (const r of made) await backdateRun(DECK_REVISE_ID, r.runId, new Date(now.getTime() - r.agoMs));
      report.rollups[DECK_REVISE_ID] = await rewriteRollup(DECK_REVISE_ID);
    }
  }

  // 4. "Agent loop": one failed run, 10 h ago.
  dir = await listDirectory();
  const loop = dir.get(AGENT_LOOP_ID);
  const loopRollup = loop?.rollup;
  if (loopRollup?.lastRunStatus === 'failed') {
    console.log(`[seed] ${AGENT_LOOP_ID} rollup already reads "Failed"`);
    report.runs[AGENT_LOOP_ID] = 'kept';
  } else {
    const made = await seedRuns(AGENT_LOOP_ID, loop?.name ?? 'Agent loop', [{ id: 'failed-1', status: 'failed', agoMs: hours(10) }]);
    report.runs[AGENT_LOOP_ID] = made;
    if (BACKDATE) {
      await sleep(1500);
      for (const r of made) await backdateRun(AGENT_LOOP_ID, r.runId, new Date(now.getTime() - r.agoMs));
      report.rollups[AGENT_LOOP_ID] = await rewriteRollup(AGENT_LOOP_ID);
    }
  }

  // 5. What the page will show.
  dir = await listDirectory();
  const groups = new Map();
  for (const p of dir.values()) {
    const g = groups.get(p.workType) ?? [];
    g.push(p);
    groups.set(p.workType, g);
  }
  console.log('\nDirectory as the page groups it:');
  for (const wt of ['documents', 'agents', 'conversations', 'other']) {
    const rows = groups.get(wt) ?? [];
    if (!rows.length) continue;
    console.log(`  ${wt} (${rows.length})`);
    for (const p of rows) console.log(`    ${p.name.padEnd(32)} ${pill(p.rollup, p.status).padEnd(48)} ${p.readOnly ? 'system' : 'stored'}  ${p.id}`);
  }
  const failedLoop = dir.get(AGENT_LOOP_ID)?.rollup;
  console.log(`\nSeeded ids: ${report.definitions.join(', ')}`);
  for (const [id, runs] of Object.entries(report.runs)) {
    console.log(`Runs ${id}: ${Array.isArray(runs) ? runs.map((r) => `${r.runId} (${r.status})`).join(', ') : runs}`);
  }
  if (failedLoop?.lastRunId) console.log(`View run: ${process.env.PLAYWRIGHT_BASE_URL || 'http://localhost:15174'}/pipelines/${AGENT_LOOP_ID}/runs/${failedLoop.lastRunId}?as=connor`);
  console.log(`Page: ${process.env.PLAYWRIGHT_BASE_URL || 'http://localhost:15174'}/pipelines?as=connor`);
}

main().catch((err) => {
  console.error(`[seed] ${err instanceof Error ? err.message : String(err)}`);
  process.exit(1);
});
