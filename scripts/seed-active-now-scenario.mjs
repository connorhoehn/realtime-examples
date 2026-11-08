#!/usr/bin/env node
/**
 * Local demo only. Creates the Active Now prototype scenario as REAL source
 * records and REAL authenticated source events, then shares it through the
 * normal grant API.
 *
 *   node scripts/seed-active-now-scenario.mjs
 *   node scripts/seed-active-now-scenario.mjs --variant failed
 *   node scripts/seed-active-now-scenario.mjs --viewer dev-frank
 *   node scripts/seed-active-now-scenario.mjs --viewers dev-carol,dev-eve
 *   node scripts/seed-active-now-scenario.mjs --decks
 *   node scripts/seed-active-now-scenario.mjs --decks --force
 *   node scripts/seed-active-now-scenario.mjs --no-chat   (never sends the DM lines)
 *
 * `--decks` makes the "Sprint review" deck real after the scenario lands, by
 * calling `seed-active-now-decks.mjs`'s `seedDecks()` against the real deck
 * generator (see that script's header). Without it the deck row still
 * carries the fabricated `revisionPreviews` SVGs below, same as before.
 * `--decks --force` drops and re-renders v1/v2 in place when a slide is
 * missing its inline SVG (see `seed-active-now-decks.mjs`).
 *
 * Two efforts, exactly as the prototype shows them:
 *
 *   Sprint review    meeting "Planning sync" (08:30-09:00, recorded)
 *                      -> transcript "Transcript" (ready, 2 speakers, 1 action item)
 *                      -> agent run "Generate presentation" (Slides/Charts/Files)
 *                      -> artifact "Sprint review" v1 09:27, v2, pending v3
 *                    with "Release plan · rev 6 · 09:08" as a declared input.
 *   Coverage checks  project "WORK-144" ("Gateway · Coverage checks")
 *                      -> cloud terminal "Cloud terminal" (running, shared 09:15)
 *
 * Nothing here fabricates the graph shape: the effort membership the panel
 * shows is derived by platform-api from the relationships these source events
 * declare (pipeline `inputs`, document `producedByRunId`, meeting
 * `transcriptId`, compute `projectId`).
 *
 * The owner is `dev-connor` — Connor Hoehn, whom the prototype is about, and
 * who is in the frontend's `DEV_NAMES`, so `?as=connor` reaches him too. The
 * work is shared with every other dev identity by default, so any `?as=<name>`
 * tab finds him under Active Now; `--viewer` or `--viewers` narrows that.
 * Connor's side of the DM is written for one of them only, Frank.
 *
 * Re-running is idempotent: the same resource ids, the same event ids for the
 * historical events, one grant, and a conversation that is written once.
 * Bump SCRIPT_REVISION below when a historical event's payload changes.
 */
import WebSocket from 'ws';
import { DynamoDBClient } from '@aws-sdk/client-dynamodb';
import { DynamoDBDocumentClient, GetCommand, PutCommand, QueryCommand, UpdateCommand } from '@aws-sdk/lib-dynamodb';
import { gzippedPageSnapshot } from './seed/pageSnapshot.mjs';
import { SERVICE_AUTH_HEADER, signEnvelope } from '@connorhoehn/service-runtime';

const API = process.env.API_URL || 'http://localhost:13001';
const DDB = process.env.DDB_ENDPOINT || 'http://localhost:18000';
const WS = process.env.WS_URL || 'ws://localhost:18080';
const MIDDLEWARE = process.env.AGENTCORE_MIDDLEWARE_URL || 'http://localhost:14030';
for (const url of [API, DDB, WS, MIDDLEWARE]) {
  if (!['localhost', '127.0.0.1', '[::1]'].includes(new URL(url).hostname)) {
    throw new Error('This seed is restricted to local development.');
  }
}

function flag(name, fallback) {
  const index = process.argv.indexOf(`--${name}`);
  return index < 0 ? fallback : process.argv[index + 1];
}
const VARIANT = flag('variant', 'generating');
if (!['generating', 'failed'].includes(VARIANT)) throw new Error('--variant must be generating or failed');
const OWNER = flag('owner', 'dev-connor');
const ORG = process.env.WORK_GRAPH_ORG || 'dev-org';
const PREFIX = process.env.DDB_TABLE_PREFIX || '';
const SERVICE_SECRET = process.env.SERVICE_AUTH_SECRET || 'local-dev-service-auth-secret-0123456789';
/**
 * `--decks` makes the "Sprint review" presentation real after the scenario
 * lands: it calls `seed-active-now-decks.mjs`'s `seedDecks()`, which asks the
 * real deck generator (`POST /api/deck/fixture`, `POST
 * /api/documents/:id/revisions`) for v1/v2 of the deck instead of leaving it
 * on the fabricated `revisionPreviews` SVGs this script writes below. See
 * BRIEF.md §10/§12 and `seed-active-now-decks.mjs`'s own header.
 */
const DECKS = process.argv.includes('--decks');
/** Forwarded to `seedDecks({ force })` — see that script's header for what
 * `--force` does (drops and re-renders v1/v2 in place when a slide is
 * missing its inline `svg`). Meaningless without `--decks`. */
const DECKS_FORCE = process.argv.includes('--force');
/** `--no-chat` leaves the DM thread alone: nothing is sent over the gateway. */
const NO_CHAT = process.argv.includes('--no-chat');

/**
 * Everyone the browser can sign in as, mirroring `DEV_NAMES` in
 * `frontend/src/hooks/useAuth.ts`. `dev-nora` is not in that list — she exists
 * in seeded chat threads — so she is included here too, harmlessly: a share to
 * an identity nobody logs in as simply goes unread.
 */
const PEOPLE = {
  'dev-alice': { first: 'Alice', last: 'Chen' },
  'dev-bob': { first: 'Bob', last: 'Martinez' },
  'dev-carol': { first: 'Carol', last: 'Johnson' },
  'dev-connor': { first: 'Connor', last: 'Hoehn' },
  'dev-dave': { first: 'Dave', last: 'Williams' },
  'dev-eve': { first: 'Eve', last: 'Thompson' },
  'dev-frank': { first: 'Frank', last: 'Davis' },
  'dev-grace': { first: 'Grace', last: 'Wilson' },
  'dev-hank': { first: 'Hank', last: 'Anderson' },
  'dev-nora': { first: 'Nora', last: 'DaSilva' },
};

/**
 * Who the work is shared with. Sharing with one person meant every other
 * `?as=<name>` tab was told nobody was sharing anything — which is true for
 * that account and useless for a demo, so the default audience is every dev
 * identity. `--viewer` narrows it to one; `--viewers` names an explicit set.
 * The owner is never in it: you do not share your own day with yourself.
 */
const VIEWERS = (() => {
  const single = flag('viewer', null);
  const named = flag('viewers', null);
  const chosen = single
    ? [single]
    : named
      ? named.split(',').map((value) => value.trim()).filter(Boolean)
      : Object.keys(PEOPLE);
  const unique = [...new Set(chosen)].filter((sub) => sub !== OWNER);
  if (unique.length === 0) throw new Error('No viewers left to share with.');
  return unique;
})();
/** The one the DM thread and the printed links are written for. */
const VIEWER = VIEWERS.includes('dev-frank') ? 'dev-frank' : VIEWERS[0];

function token(sub) {
  const person = PEOPLE[sub] ?? { first: sub.replace(/^dev-/, ''), last: 'Local' };
  const payload = Buffer.from(JSON.stringify({
    sub,
    email: `${person.first.toLowerCase()}.${person.last.toLowerCase()}@local.dev`,
    given_name: person.first,
    family_name: person.last,
    org_id: ORG,
    exp: 9999999999,
  })).toString('base64url');
  return `eyJhbGciOiJub25lIn0.${payload}.dev`;
}

async function api(sub, path, body, method = body ? 'POST' : 'GET') {
  const response = await fetch(`${API}${path}`, {
    method,
    headers: { Authorization: `Bearer ${token(sub)}`, 'Content-Type': 'application/json' },
    ...(body ? { body: JSON.stringify(body) } : {}),
  });
  if (!response.ok) throw new Error(`${method} ${path} as ${sub}: ${response.status} ${await response.text()}`);
  return response.status === 204 ? null : response.json();
}

const ddb = DynamoDBDocumentClient.from(new DynamoDBClient({
  endpoint: DDB,
  region: process.env.AWS_REGION || 'us-east-1',
  credentials: { accessKeyId: 'local', secretAccessKey: 'local' },
}), { marshallOptions: { removeUndefinedValues: true } });
const table = (name) => `${PREFIX}${name}`;

/** Writes a source row only when it is absent, so re-runs never clobber edits. */
async function putIfAbsent(name, key, item) {
  const existing = await ddb.send(new GetCommand({ TableName: table(name), Key: key }));
  if (existing.Item) return existing.Item;
  await ddb.send(new PutCommand({ TableName: table(name), Item: item }));
  return item;
}

/** Local clock helpers: the scenario is anchored to today in this timezone. */
const timezone = Intl.DateTimeFormat().resolvedOptions().timeZone;
const localDay = new Intl.DateTimeFormat('en-CA', { timeZone: timezone }).format(new Date());
function localTime(hhmm) {
  const [hour, minute] = hhmm.split(':').map(Number);
  // Resolve the local wall-clock time to its UTC instant by bisecting the
  // formatter, which keeps this correct across a DST boundary.
  const probe = new Date(`${localDay}T${hhmm}:00Z`).getTime();
  const parts = new Intl.DateTimeFormat('en-GB', {
    timeZone: timezone, hour: '2-digit', minute: '2-digit', hourCycle: 'h23',
  }).formatToParts(new Date(probe));
  const shown = Number(parts.find((p) => p.type === 'hour').value) * 60
    + Number(parts.find((p) => p.type === 'minute').value);
  const wanted = hour * 60 + minute;
  let offset = (wanted - shown) * 60_000;
  if (offset > 12 * 3_600_000) offset -= 24 * 3_600_000;
  if (offset < -12 * 3_600_000) offset += 24 * 3_600_000;
  return new Date(probe + offset).toISOString();
}

// Stable resource identities. Re-running reuses every one of them.
const R = {
  meeting: `active-now-${localDay}-planning-sync`,
  recording: `active-now-${localDay}-planning-recording`,
  transcript: `active-now-${localDay}-planning-transcript`,
  deck: `active-now-${localDay}-sprint-review`,
  releasePlan: `active-now-${localDay}-release-plan`,
  pipeline: 'active-now-presentation-agent',
  run: `active-now-${localDay}-run-9`,
  suggestRun: `active-now-${localDay}-run-8`,
  project: `active-now-${localDay}-work-144`,
  box: `active-now-${localDay}-cloud-terminal`,
};

const T = {
  meetingStart: localTime('08:30'),
  meetingEnd: localTime('09:00'),
  transcriptReady: localTime('09:02'),
  releasePlan: localTime('09:08'),
  terminalStart: localTime('09:15'),
  deckV1: localTime('09:27'),
  deckV2: localTime('09:31'),
  runStart: localTime('09:33'),
  suggestStart: localTime('09:38'),
  suggestEnd: localTime('09:39'),
};

/** A fresh lease needs a recent observation; the agent and terminal are live. */
const nowIso = new Date().toISOString();
const runStamp = String(Date.now());
/**
 * Bump when a historical event's PAYLOAD changes. Ingest dedupes by event id,
 * so a re-run with an edited label would otherwise be a no-op and the graph
 * would keep the previous wording forever.
 */
const SCRIPT_REVISION = 'r2';
const recent = (minutesAgo) => new Date(Date.now() - minutesAgo * 60_000).toISOString();

const CHANNEL = 'general';

/**
 * Joins a person to the demo channel through the gateway, the same way the app
 * does. Document disclosure depends on real channel membership: without it the
 * viewer only ever reaches `summary` on the deck, so no revisions are shown.
 */
function joinChannel(sub, alsoAdd = []) {
  return new Promise((resolve, reject) => {
    const socket = new WebSocket(`${WS}?userId=${encodeURIComponent(sub)}`, ['bearer-token-v1', token(sub)]);
    const timer = setTimeout(() => { socket.close(); reject(new Error(`gateway join timed out for ${sub}`)); }, 15_000);
    socket.on('message', (raw) => {
      const message = JSON.parse(raw.toString());
      if (message.type === 'error') console.warn(`  gateway: ${message.message || JSON.stringify(message)}`);
      if (message.type === 'session' && message.status === 'connected') {
        socket.send(JSON.stringify({ service: 'chat', action: 'join', channel: CHANNEL }));
        if (alsoAdd.length) {
          // `join` subscribes; durable membership is a separate action, and it
          // is the row platform-api's document ACL actually reads.
          setTimeout(() => socket.send(JSON.stringify({
            service: 'chat', action: 'addMembers', channel: CHANNEL,
            userIds: alsoAdd, history: { mode: 'all' },
          })), 400);
        }
        setTimeout(() => { clearTimeout(timer); socket.close(); resolve(); }, 1_600);
      }
    });
    socket.on('error', (error) => { clearTimeout(timer); reject(error); });
  });
}

/**
 * One deck slide, drawn as inert SVG: no script, no event handler, no outbound
 * reference. platform-api refuses a preview that has any of those before it
 * will serve the bytes, so this is what a real generator has to produce too.
 */
function deckSlideSvg(revisionLabel, slideTitle, slideNumber, slideCount, progress) {
  const bars = [0.35, 0.55, 0.8, 1].map((height, index) => {
    const value = Math.max(0.12, height * progress);
    const barHeight = Math.round(46 * value);
    return `<rect x="${196 + index * 22}" y="${132 - barHeight}" width="14" height="${barHeight}" rx="2" fill="${index === 3 ? '#6366f1' : '#c7d2fe'}"/>`;
  }).join('');
  return [
    '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 280 160" width="280" height="160" role="img">',
    '<rect width="280" height="160" fill="#ffffff"/>',
    `<text x="18" y="26" font-family="system-ui, sans-serif" font-size="7" letter-spacing="1.4" fill="#94a3b8">SPRINT REVIEW · ${revisionLabel}</text>`,
    `<text x="18" y="52" font-family="system-ui, sans-serif" font-size="16" font-weight="600" fill="#0f172a">${slideTitle}</text>`,
    '<rect x="18" y="62" width="34" height="3" rx="1.5" fill="#6366f1"/>',
    '<text x="18" y="90" font-family="system-ui, sans-serif" font-size="7" fill="#64748b">Delivery progress</text>',
    '<rect x="18" y="100" width="150" height="3" rx="1.5" fill="#e2e8f0"/>',
    '<rect x="18" y="110" width="132" height="3" rx="1.5" fill="#e2e8f0"/>',
    '<rect x="18" y="120" width="96" height="3" rx="1.5" fill="#e2e8f0"/>',
    bars,
    '<rect x="18" y="140" width="244" height="1" fill="#eef2f7"/>',
    '<text x="18" y="152" font-family="system-ui, sans-serif" font-size="6" letter-spacing="1" fill="#94a3b8">PRODUCT &amp; ENGINEERING</text>',
    `<text x="262" y="152" text-anchor="end" font-family="system-ui, sans-serif" font-size="6" fill="#94a3b8">${String(slideNumber).padStart(2, '0')} / ${slideCount}</text>`,
    '</svg>',
  ].join('');
}

/**
 * Registers the compute box aws-agentcore's middleware answers for. platform-api
 * asks that middleware whether a box is real and who owns it before it will
 * disclose a terminal or the project it works on, so without this the whole
 * "Coverage checks" effort correctly stays invisible. Both ids the event names
 * are registered: the project anchor is authorized as its own resource.
 *
 * `sharedWith` is the compute source's own, independent confirmation that these
 * named viewers really were given the box — the same kind of check the document
 * and conversation adapters make against real membership. Without it the
 * authority allows the nodes but caps them at `summary`, so the terminal card
 * renders with no lines, badge or footer even though the work-graph grant says
 * `details`, and the effort has no context line to be named from.
 */
async function registerComputeBoxes() {
  for (const [id, label] of [[R.box, 'Cloud terminal'], [R.project, 'WORK-144']]) {
    const body = { id, ownerId: OWNER, label, sharedWith: VIEWERS };
    const response = await fetch(`${MIDDLEWARE}/internal/work-graph/compute-capabilities/fixtures/register-box`, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        // Signed as aws-agentcore: this is that service seeding its own
        // registry, never a call platform-api would make.
        [SERVICE_AUTH_HEADER]: signEnvelope(body, { secret: SERVICE_SECRET, serviceId: 'aws-agentcore' }),
      },
      body: JSON.stringify(body),
    });
    if (!response.ok) {
      throw new Error(`register-box ${id}: ${response.status} ${await response.text()} `
        + `(is the agentcore-middleware Tilt resource up on ${MIDDLEWARE}?)`);
    }
  }
}

async function ingest(event) {

  const response = await fetch(`${API}/internal/work-graph/ingest`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      [SERVICE_AUTH_HEADER]: signEnvelope(event, { secret: SERVICE_SECRET, serviceId: event.producer.serviceId }),
    },
    body: JSON.stringify(event),
  });
  if (!response.ok) throw new Error(`ingest ${event.eventId}: ${response.status} ${await response.text()}`);
}

let sequence = 0;
/**
 * Historical events keep a stable id so a re-run is a no-op at ingest. The two
 * events that carry the run's outcome are stamped per invocation instead:
 * switching `--variant` has to actually change the projection, and a deduped
 * id would leave the previous variant's status in place.
 */
function event(source, serviceId, resourceId, occurredAt, payload, options = {}) {
  sequence += 1;
  const eventId = options.perRun
    ? `active-now-${localDay}-${VARIANT}-${sequence}-${runStamp}`
    : `active-now-${localDay}-${SCRIPT_REVISION}-${sequence}`;
  return {
    schemaVersion: 1,
    eventId,
    idempotencyKey: eventId,
    source,
    sourceSequence: String(Date.parse(occurredAt)),
    occurredAt,
    receivedAt: nowIso,
    actor: { actorId: OWNER, organizationId: ORG, sourceSubject: OWNER },
    producer: { serviceId, organizationId: ORG, credentialId: 'local-active-now-seed' },
    resource: { source, resourceId },
    payload,
  };
}

/**
 * A finished agent loop, written the way platform-api stores one — without
 * starting one (no planner call, no devbox, nothing posted in chat).
 *
 * A loop is two rows in `pipeline-runs` (`PA/chat/agentLoopRunner.ts`): the
 * run itself under the `chat-agent-loop` pipeline, and a pointer row in the
 * owner's `loops-by-person#<user>#<utc day>` partition, which is how
 * `GET /api/agent-loops` finds a person's day without a GSI. The run carries
 * no `lab.sessionId`, so the pane and the Computer Lab say no box is attached
 * rather than offering a shell into one that never existed. The pipeline
 * event puts the run on the graph; its `view-run` exchange resolves to
 * `/pipelines/chat-agent-loop/runs/<id>`, which is what makes the node an
 * agent-loop node. Re-running rewrites the same run id (one loop, never a
 * second); the pointer row for a UTC day is written once.
 */
async function seedSettledAgentLoop() {
  const runId = `audit-loop-${localDay}`;
  // Stamped relative to now and rewritten on every run: a day of probe runs
  // fills the graph's node cap (250) newest first, and a loop pinned to the
  // morning fell off it. The event id carries the stamp for the same reason.
  const startedAt = recent(12);
  const completedAt = recent(5);
  const agentStep = {
    status: 'completed',
    startedAt,
    completedAt,
    output: {
      stopReason: 'complete',
      model: 'sonnet',
      runtime: 'devbox',
      iterations: 3,
      turns: 3,
      tokensIn: 2100,
      tokensOut: 3400,
      contextTokens: 61_200,
      contextBudgetTokens: 200_000,
      text: 'Checked the release plan against the sprint review deck: rollback and support readiness are covered; reconnect behaviour still has no owner.',
      toolless: false,
      toolCalls: [{
        name: 'Read', ok: true, startedAt, endedAt: startedAt,
        input: { file_path: 'release-plan.md' },
        output: 'Scope, readiness and rollback for the sprint release.',
      }],
    },
  };
  await ddb.send(new PutCommand({ TableName: table('pipeline-runs'), Item: {
    pipelineId: 'chat-agent-loop',
    runId,
    status: 'completed',
    triggeredBy: OWNER,
    organizationId: ORG,
    triggerType: 'manual',
    startedAt,
    completedAt,
    lastEventAt: completedAt,
    checkpoint: {
      at: completedAt,
      sequenceNumber: 2,
      currentStepIds: [],
      context: {
        loopId: runId,
        instruction: 'Check the release plan against the sprint review deck',
        model: 'sonnet',
        organizationId: ORG,
        chatChannel: CHANNEL,
        plan: {
          source: 'planner',
          steps: [{
            id: 's1', title: 'Compare the release plan with the deck', kind: 'other', dependsOn: [],
            prompt: 'Read the release plan and the sprint review deck; list what the deck is missing.',
            done: 'Every readiness item in the plan is either in the deck or named as missing',
          }],
        },
      },
    },
    stepsSummary: { 'agent:s1': agentStep },
    ttl: Math.floor(Date.now() / 1000) + 90 * 24 * 3600,
  } }));
  await putIfAbsent('pipeline-runs', { pipelineId: `loops-by-person#${OWNER}#${startedAt.slice(0, 10)}`, runId }, {
    pipelineId: `loops-by-person#${OWNER}#${startedAt.slice(0, 10)}`,
    runId,
    status: 'index',
    triggeredBy: OWNER,
    triggerType: 'agent-loop-index',
    startedAt,
    ttl: Math.floor(Date.now() / 1000) + 90 * 24 * 3600,
  });
  const loopEvent = event('pipeline', 'platform-api', runId, completedAt, {
    kind: 'pipeline', lifecycle: 'completed', pipelineId: 'chat-agent-loop',
    runId, attempt: 1, safeLabel: 'Agent loop',
  });
  loopEvent.eventId = `audit-loop-${localDay}-completed-${runStamp}`;
  loopEvent.idempotencyKey = loopEvent.eventId;
  return [loopEvent];
}

/**
 * The conversation node — the graph's person-facing node (the contract has no
 * `person` kind; people appear as the conversations they share). A membership
 * event, exactly what the gateway emits when someone joins a room, so nothing
 * is posted: the seed already joined both people to `general`.
 */
function conversationNodeEvent() {
  const item = event('conversation', 'websocket-gateway', CHANNEL, localTime('09:04'), {
    kind: 'conversation', lifecycle: 'membership-added', conversationId: CHANNEL,
    conversationKind: 'channel', safeLabel: `#${CHANNEL}`,
  });
  item.eventId = `audit-conversation-${localDay}-${CHANNEL}`;
  item.idempotencyKey = item.eventId;
  item.resource.resourceVersion = `membership:${CHANNEL}:${OWNER}:${localDay}`;
  return item;
}

/** The app's DM channel id: sorted ids behind the `chat:dm:` prefix. */
const dmChannel = (a, b) => `chat:dm:${[a, b].sort().join(':')}`;

/**
 * Writes Connor's side of the conversation, as Connor.
 *
 * Only the owner speaks here. Frank's replies in the prototype are the
 * viewer's own messages, and a seed that sent them would be putting words in
 * the account the demo is read from. Each line is sent once: the channel's own
 * history is read first and an exact repeat is skipped, so re-running does not
 * stack the thread.
 */
function seedConversation(runId) {
  const channel = dmChannel(OWNER, VIEWER);
  const script = [
    {
      text: "Here's the sprint review. You can open my shared work beside this chat.",
      metadata: {
        share: {
          kind: 'document',
          id: R.deck,
          title: 'Sprint review',
          url: `/documents/${R.deck}`,
          createdBy: `${PEOPLE[OWNER].first} ${PEOPLE[OWNER].last}`,
        },
      },
    },
    {
      // The card's badge and detail come from the run itself, so the
      // "complete" and "failed" variants need no different metadata here.
      text: '/doc Add release risks and owners',
      metadata: { kind: 'agent-run', runId, pipelineId: R.pipeline, documentId: R.deck },
    },
    { text: "I'm reviewing v2 and generating the next revision." },
    { text: "Yes — I'm adding that while v3 regenerates." },
  ];

  return new Promise((resolve, reject) => {
    const socket = new WebSocket(`${WS}?userId=${encodeURIComponent(OWNER)}`, ['bearer-token-v1', token(OWNER)]);
    const timer = setTimeout(() => { socket.close(); reject(new Error('gateway conversation seed timed out')); }, 20_000);
    const finish = (error) => {
      clearTimeout(timer);
      socket.close();
      if (error) reject(error); else resolve();
    };
    let sent = 0;
    socket.on('message', (raw) => {
      const message = JSON.parse(raw.toString());
      if (message.type === 'error') return finish(new Error(message.message || JSON.stringify(message)));
      if (message.type === 'session' && message.status === 'connected') {
        socket.send(JSON.stringify({ service: 'chat', action: 'join', channel }));
        setTimeout(() => socket.send(JSON.stringify({ service: 'chat', action: 'history', channel, limit: 50 })), 400);
        return;
      }
      if (message.action === 'history' || message.type === 'history') {
        // All four lines or none. Sending only the missing ones would append
        // them after whatever is already there, and the thread's order is the
        // point. The card points at one run in both variants, so switching
        // variants changes what that run says about itself, not the thread.
        const existing = new Set((message.messages || []).map((item) => item.message));
        const pending = script.some((line) => existing.has(line.text)) ? [] : script;
        if (pending.length === 0) return finish();
        for (const [index, line] of pending.entries()) {
          setTimeout(() => {
            socket.send(JSON.stringify({
              service: 'chat', action: 'send', channel, message: line.text,
              ...(line.metadata ? { metadata: line.metadata } : {}),
            }));
            sent += 1;
            if (sent === pending.length) setTimeout(() => finish(), 900);
          }, index * 250);
        }
      }
    });
    socket.on('error', (error) => finish(error));
  });
}

async function main() {
  // 1. Register both identities. This is what creates the server-owned source
  //    account joins; without them every ingest is denied as unmapped.
  for (const sub of [OWNER, ...VIEWERS]) {
    await api(sub, '/api/work-graph/people');
    const profile = await fetch(`${API}/api/profiles/${sub}`, { headers: { Authorization: `Bearer ${token(sub)}` } });
    if (profile.status === 404) {
      const person = PEOPLE[sub] ?? { first: sub.replace(/^dev-/, ''), last: 'Local' };
      await api(sub, '/api/profiles', { displayName: `${person.first} ${person.last}`, bio: 'Local demo profile' });
    }
  }
  await joinChannel(OWNER, [OWNER, ...VIEWERS]);
  for (const sub of VIEWERS) await joinChannel(sub);
  await registerComputeBoxes();
  console.log(`Identities ready: ${OWNER} (owner) sharing with ${VIEWERS.length} `
    + `viewer${VIEWERS.length === 1 ? '' : 's'} (${VIEWERS.join(', ')}); all in #${CHANNEL}; compute boxes registered.`);

  // 2. Source records. These are the rows platform-api's own ACL adapters and
  //    activity reader consult; the graph never stores a copy of them.
  // Rewritten each run, like the documents below: this row is the seed's own
  // demo recording, not a record a person may have edited in the app.
  //
  // `lobbyName` used to be the human label 'Planning sync' — nothing real
  // recordings ever put there. `GET /api/recordings?lobbyName=` (what
  // useChannelRecordings / `/deck --from transcript`'s picker call) scans the
  // primary table by exact match on this field against `dm:<sorted ids>` (see
  // realtime-modules `lobbyForChannel`), so it never matched and the picker
  // was honestly empty. The meeting was Connor and Frank's, in their DM, so
  // its lobby is that DM's: `chat:dm:...` minus the `chat:` prefix.
  //
  // `GET /api/recordings` with no `lobbyName` (plain "Past Calls") is a
  // different path — `listByUser`, which reads ONLY the fan-out
  // `video-call-recording-participants` table, never the primary row. Real
  // writes populate that table via `CallRecordingRepository.putRecording`'s
  // fan-out (`participants[] ∪ {startedBy}`); this seed writes DDB directly,
  // so it has to fan out by hand.
  const recordingLobby = dmChannel(OWNER, VIEWER).slice('chat:'.length);
  const recordingParticipants = [OWNER, VIEWER].map((sub) => ({
    userId: sub, displayName: `${PEOPLE[sub].first} ${PEOPLE[sub].last}`,
  }));
  const recordingTtl = Math.floor(Date.now() / 1000) + 30 * 86400;
  await ddb.send(new PutCommand({ TableName: table('video-call-recordings'), Item: {
    callId: R.meeting,
    recordingId: R.recording,
    transcriptId: R.transcript,
    channelArn: `local:${recordingLobby}`,
    lobbyName: recordingLobby,
    startedAt: T.meetingStart,
    endedAt: T.meetingEnd,
    durationMs: Date.parse(T.meetingEnd) - Date.parse(T.meetingStart),
    startedBy: OWNER,
    participants: recordingParticipants,
    participantCount: recordingParticipants.length,
    segments: [],
    status: 'ready',
    transcriptStatus: 'ready',
    transcriptStatusAt: T.transcriptReady,
    transcriptGeneratedAt: T.transcriptReady,
    transcriptKey: 'inline',
    transcriptJson: JSON.stringify({
      segments: [
        { id: 'segment-1', at: localTime('08:42'), speaker: 'Connor', text: 'Release risks before noon.' },
        { id: 'segment-2', at: localTime('08:47'), speaker: 'Frank', text: 'Agreed. I will take the rollback owner for the gateway change.' },
        { id: 'segment-3', at: localTime('08:53'), speaker: 'Connor', text: 'Then the deck needs an owner and a mitigation per risk.' },
      ],
      actionItems: ['Add an owner and mitigation for each release risk'],
    }),
    ttl: recordingTtl,
  } }));
  // The fan-out row `listByUser` (plain GET /api/recordings) actually reads.
  // One per participant, keyed (userId, `${startedAt}#${recordingId}`) —
  // same shape `CallRecordingRepository.putRecording` writes.
  await Promise.all(recordingParticipants.map((participant) => ddb.send(new PutCommand({
    TableName: table('video-call-recording-participants'),
    Item: {
      userId: participant.userId,
      startedAtRecordingId: `${T.meetingStart}#${R.recording}`,
      callId: R.meeting,
      recordingId: R.recording,
      channelArn: `local:${recordingLobby}`,
      lobbyName: recordingLobby,
      startedAt: T.meetingStart,
      endedAt: T.meetingEnd,
      durationMs: Date.parse(T.meetingEnd) - Date.parse(T.meetingStart),
      participantCount: recordingParticipants.length,
      participants: recordingParticipants,
      ttl: recordingTtl,
    },
  }))));

  // The deck's own outline: twelve real slides, so the pane's navigator has
  // twelve places to go and the anchors point at named ones.
  const SLIDES = [
    'Sprint review', 'Agenda', 'Delivery progress', 'Release readiness',
    'Open risks', 'Mitigations and owners', 'Rollback plan', 'Gateway changes',
    'Coverage checks', 'Support readiness', 'Timeline', 'Next steps',
  ];
  for (const [documentId, title, type] of [
    [R.deck, 'Sprint review', 'presentation'],
    [R.releasePlan, 'Release plan', 'custom'],
  ]) {
    const isDeck = documentId === R.deck;
    // Rewritten every run, unlike the recording: the previews and outline are
    // this seed's own presentation data, not a record someone may have edited.
    //
    // EXCEPT the deck's real revisions. `--decks` (seed-active-now-decks.mjs)
    // writes real `revisions`/`revisionSlides`/an honest `revisionPreviews`
    // onto this same row via POST /api/documents/:id/revisions. A plain
    // PutCommand here would blow those away on the next re-run of this
    // script, forcing `--decks` to regenerate (and re-spend a model call)
    // every single time. So: read what is there first, and if it already
    // carries real revisions, keep them.
    let preserved = {};
    if (isDeck) {
      const current = await ddb.send(new GetCommand({ TableName: table('crdt-documents'), Key: { documentId } }));
      const item = current.Item;
      if (item?.revisions?.length) {
        preserved = {
          revisions: item.revisions,
          revisionSlides: item.revisionSlides,
          revisionPreviews: item.revisionPreviews,
          outline: item.outline,
          pageCount: item.pageCount,
        };
      }
    }
    await ddb.send(new PutCommand({
      TableName: table('crdt-documents'),
      Item: {
        documentId,
        title,
        type,
        description: isDeck ? 'Sprint review presentation' : 'Project documents',
        createdBy: OWNER,
        channel: CHANNEL,
        createdAt: T.meetingEnd,
        updatedAt: isDeck ? T.deckV2 : T.releasePlan,
        ...(isDeck
          ? {
            pageCount: SLIDES.length,
            outline: SLIDES.map((slideTitle, position) => ({ id: `slide-${position + 1}`, title: slideTitle })),
            revisionPreviews: {
              v1: { contentType: 'image/svg+xml', body: deckSlideSvg('V1', 'Release readiness', 4, SLIDES.length, 0.6) },
              v2: { contentType: 'image/svg+xml', body: deckSlideSvg('V2', 'Release readiness', 4, SLIDES.length, 1) },
            },
            // Every page the pane offers has to have bytes. With no real
            // revisions the work graph pages the newest revision by the
            // outline (`slide-1`..`slide-12`), and each page is fetched as
            // `<node>.v2.slide-N` — which platform-api answers from
            // `revisionSlides`. Without these the cover rendered and every
            // page 404'd as "This image is no longer stored" (NFR #70).
            revisionSlides: Object.fromEntries([['v1', 'V1', 0.6], ['v2', 'V2', 1]].map(([revisionId, label, progress]) => [
              revisionId,
              SLIDES.map((slideTitle, position) => ({
                id: `slide-${position + 1}`,
                title: slideTitle,
                svg: deckSlideSvg(label, slideTitle, position + 1, SLIDES.length, progress),
              })),
            ])),
          }
          : {}),
        ...preserved,
      },
    }));
    // The Release plan is a PAGE. The sectioned format is deprecated, and a
    // row with no Y.Doc opens in the legacy editor. Written only when the
    // document has no snapshot yet — an existing one (sectioned or not) is
    // someone's content and is never replaced here.
    if (!isDeck) {
      const channel = `doc:${documentId}`;
      const existing = await ddb.send(new QueryCommand({
        TableName: table('crdt-snapshots'),
        KeyConditionExpression: 'documentId = :d',
        ExpressionAttributeValues: { ':d': channel },
        Limit: 1,
      }));
      if (!existing.Items?.length) {
        const snapshot = gzippedPageSnapshot({
          id: documentId, title, createdBy: OWNER, type, createdAt: T.meetingEnd,
          blocks: [
            { heading: 'Release plan', level: 1, text: 'Scope, readiness and rollback for the sprint release.' },
            { heading: 'Readiness', text: 'Tests, docs, rollback plan and support readiness are tracked at the planning sync.' },
            { heading: 'Open risks', text: 'Reconnect behaviour and document permissions need review before the release.' },
            { heading: 'Rollback plan', text: 'Roll back the gateway deployment if error rates exceed the release threshold.' },
          ],
        });
        await ddb.send(new PutCommand({
          TableName: table('crdt-snapshots'),
          Item: {
            documentId: channel,
            timestamp: Date.parse(T.releasePlan) || Date.now(),
            snapshot,
            versionType: 'auto',
            sizeBytes: snapshot.length,
          },
        }));
      }
    }
  }

  // The agent's own name, read back by the card as "Presentation agent".
  //
  // `definition` is the shape the definitions repository and the run page read
  // (`item.definition`, with a node per step the seeded runs record). Without
  // it the run page had no definition, titled its header by the raw id and
  // listed every step as "unknown". The nodes are labelled for display and
  // there is deliberately no trigger node: this is a picture of a pipeline,
  // not one anybody should re-run by accident.
  const presentationAgentDefinition = {
    id: R.pipeline,
    name: 'Presentation agent',
    description: 'Builds the sprint review deck from the meeting transcript and the release plan.',
    nodes: [
      ['plan', 'Plan the edit'], ['apply', 'Apply the edit'],
      ['Slides', 'Slides'], ['Charts', 'Charts'], ['Files', 'Files'],
    ].map(([id, label], index) => ({
      id,
      type: 'mcp-tool',
      position: { x: 240 * index, y: 0 },
      data: { type: 'mcp-tool', label },
    })),
    edges: [],
  };
  const definitionRow = await putIfAbsent('pipeline-definitions', { userId: OWNER, pipelineId: R.pipeline }, {
    userId: OWNER,
    pipelineId: R.pipeline,
    name: 'Presentation agent',
    description: 'Builds the sprint review deck from the meeting transcript and the release plan.',
    createdBy: OWNER,
    createdAt: T.meetingEnd,
    updatedAt: T.runStart,
    steps: [],
    definition: presentationAgentDefinition,
  });
  // A row seeded before `definition` existed is the flat shape above with no
  // definition at all. platform-api's DefinitionsRepository used to hand such
  // a row back as `undefined` and every GET /api/pipelines for the owner was a
  // 500 (NFR #109); it now skips the row and logs its key. Back-fill the one
  // attribute rather than leaving the seeded run page naming steps by id.
  if (!definitionRow.definition || typeof definitionRow.definition !== 'object') {
    await ddb.send(new UpdateCommand({
      TableName: table('pipeline-definitions'),
      Key: { userId: OWNER, pipelineId: R.pipeline },
      UpdateExpression: 'SET #d = :d',
      ExpressionAttributeNames: { '#d': 'definition' },
      ExpressionAttributeValues: { ':d': presentationAgentDefinition },
    }));
    console.log(`[seed] back-filled definition on pipeline-definitions ${OWNER}/${R.pipeline}`);
  }

  const failed = VARIANT === 'failed';

  // The earlier `/doc` run: it finished, and what it left behind is a proposal
  // in the document rather than an applied edit. `apply.mode: 'suggest'` with
  // a suggestion key and a count is exactly what a real document-agent run
  // writes, and it is what the card reads to say "3 changes suggested" and to
  // offer Accept and Reject against a run that can record the verdict.
  //
  // It is the SAME run in both variants, so the card never has to be replaced
  // and the thread keeps its order: only the run's own outcome differs.
  const suggestionKey = `${OWNER}@${localDay}`;
  await ddb.send(new PutCommand({
    TableName: table('pipeline-runs'),
    Item: {
      pipelineId: R.pipeline,
      runId: R.suggestRun,
      status: failed ? 'failed' : 'completed',
      triggeredBy: OWNER,
      organizationId: ORG,
      triggerType: 'manual',
      startedAt: T.suggestStart,
      completedAt: T.suggestEnd,
      lastEventAt: T.suggestEnd,
      ...(failed ? { error: 'apply: Slides tool timed out after 120s' } : {}),
      stepsSummary: {
        plan: { status: 'completed', startedAt: T.suggestStart, completedAt: T.suggestEnd },
        apply: failed
          ? {
            status: 'failed',
            startedAt: T.suggestStart,
            completedAt: T.suggestEnd,
            error: 'Slides tool timed out after 120s',
          }
          : {
            status: 'completed',
            startedAt: T.suggestStart,
            completedAt: T.suggestEnd,
            output: {
              mode: 'suggest',
              suggestionKey,
              applied: 3,
              documentId: R.deck,
            },
          },
      },
    },
  }));

  const runObservedAt = recent(1);
  await ddb.send(new PutCommand({
    TableName: table('pipeline-runs'),
    Item: {
      pipelineId: R.pipeline,
      runId: R.run,
      status: failed ? 'failed' : 'running',
      triggeredBy: OWNER,
      organizationId: ORG,
      triggerType: 'manual',
      startedAt: T.runStart,
      lastEventAt: runObservedAt,
      ...(failed ? { completedAt: runObservedAt, error: 'Slides tool timed out after 120s' } : {}),
      stepsSummary: {
        Slides: { status: failed ? 'failed' : 'running', startedAt: T.runStart, attempts: [{ attemptNumber: 1 }, { attemptNumber: 2 }, { attemptNumber: 3 }] },
        Charts: { status: 'completed', startedAt: localTime('09:35') },
        Files: { status: 'completed', startedAt: localTime('09:36') },
      },
    },
  }));

  // 3. Authenticated source events. The projection reducer turns these into
  //    nodes and the relationships their payloads declare.
  const events = [
    event('meeting', 'platform-api', R.meeting, T.meetingStart, {
      kind: 'meeting', lifecycle: 'recording-ready', meetingId: R.meeting,
      recordingId: R.recording, recordingOwnerId: OWNER, safeLabel: 'Planning sync',
    }),
    event('meeting', 'platform-api', R.meeting, T.transcriptReady, {
      kind: 'meeting', lifecycle: 'transcript-ready', meetingId: R.meeting,
      recordingId: R.recording, transcriptId: R.transcript, safeLabel: 'Planning sync',
    }),
    event('document', 'websocket-gateway', R.releasePlan, T.releasePlan, {
      kind: 'document', lifecycle: 'revision-saved', documentId: R.releasePlan,
      revisionId: 'rev-6', attributedActorId: OWNER, safeLabel: 'Project documents',
    }),
    event('cloud-compute', 'aws-agentcore', R.box, T.terminalStart, {
      kind: 'cloud-compute', lifecycle: 'started', boxId: R.box,
      projectId: R.project, projectLabel: 'WORK-144',
      projectContext: 'Gateway · Coverage checks',
      sessionActivity: 'Tests running',
      safeLabel: 'Cloud terminal',
    }),
    event('document', 'websocket-gateway', R.deck, T.deckV1, {
      kind: 'document', lifecycle: 'revision-saved', documentId: R.deck,
      revisionId: 'v1', attributedActorId: OWNER, safeLabel: 'Sprint review',
    }),
    event('document', 'websocket-gateway', R.deck, T.deckV2, {
      kind: 'document', lifecycle: 'revision-saved', documentId: R.deck,
      revisionId: 'v2', attributedActorId: OWNER, safeLabel: 'Sprint review',
    }),
    // The run declares what it consumed. Those two relationships are the only
    // reason the panel may draw transcript -> agent and document -> agent.
    // It is emitted last, and stamped now, because writing the pipeline-runs
    // row above makes platform-api republish its own lifecycle event for this
    // run; that one carries no label, and the older of the two would lose.
    event('pipeline', 'platform-api', R.run, new Date().toISOString(), {
      kind: 'pipeline', lifecycle: failed ? 'failed' : 'started', pipelineId: R.pipeline,
      runId: R.run, attempt: 3, safeLabel: 'Generate presentation',
      inputs: [
        { source: 'meeting', resourceId: R.transcript },
        { source: 'document', resourceId: R.releasePlan },
      ],
    }, { perRun: true }),
    // The save record attributes the deck to that run, which is what creates
    // the agent -> artifact relationship the pending attempt animates.
    event('document', 'websocket-gateway', R.deck, new Date(Date.now() + 1_000).toISOString(), {
      kind: 'document', lifecycle: 'revision-saved', documentId: R.deck,
      revisionId: 'v2', attributedActorId: OWNER, producedByRunId: R.run, safeLabel: 'Sprint review',
    }, { perRun: true }),
    // The compute heartbeat is also per run: a lease only counts as fresh
    // while it is inside its expiry, so a stale one must be re-observed.
    event('cloud-compute', 'aws-agentcore', R.box, recent(1), {
      kind: 'cloud-compute', lifecycle: 'started', boxId: R.box,
      projectId: R.project, projectLabel: 'WORK-144',
      projectContext: 'Gateway · Coverage checks',
      sessionActivity: 'Tests running',
      safeLabel: 'Cloud terminal',
    }, { perRun: true }),
  ];
  events.push(...await seedSettledAgentLoop(), conversationNodeEvent());
  for (const item of events) await ingest(item);
  console.log(`Ingested ${events.length} source events for ${localDay} (${timezone}).`);

  // 4. Share with the viewer. This is a real grant over the projected nodes
  //    and relationships, at details disclosure, to this one person.
  const graphPath = `/api/work-graph/people/${OWNER}/graph?day=${localDay}&timezone=${encodeURIComponent(timezone)}`;
  const graph = await api(OWNER, graphPath);
  const nodeIds = graph.nodes.map((node) => node.id);
  const edgeIds = graph.edges
    .filter((edge) => nodeIds.includes(edge.fromId) && nodeIds.includes(edge.toId))
    .map((edge) => edge.id);
  if (nodeIds.length === 0) throw new Error('The projection produced no nodes; nothing to share.');

  const expiresAt = new Date(Date.now() + 8 * 3_600_000).toISOString();
  const audience = { kind: 'people', personIds: VIEWERS };
  const owned = await api(OWNER, '/api/work-graph/sharing-grants');
  const existing = owned.find((grant) => !grant.dayFrom
    && grant.state === 'active'
    && grant.audience.kind === 'people'
    && grant.selection.disclosure === 'details');
  const selection = { nodeIds, edgeIds, disclosure: 'details' };
  if (existing) {
    // The audience travels with the update: an earlier run may have shared
    // with one person, and re-running with the default must widen it rather
    // than leave eight tabs looking at an empty rail.
    await api(OWNER, `/api/work-graph/sharing-grants/${existing.id}`, {
      expectedRevision: existing.revision, selection, audience, expiresAt,
    }, 'PATCH');
    console.log(`Updated grant ${existing.id}: ${nodeIds.length} nodes, ${edgeIds.length} relationships, `
      + `${VIEWERS.length} viewer${VIEWERS.length === 1 ? '' : 's'}.`);
  } else {
    const created = await api(OWNER, '/api/work-graph/sharing-grants', {
      audience,
      selection,
      expiresAt,
      history: { dayFrom: localDay, dayThrough: localDay, expiresAt },
    });
    console.log(`Created grant ${created.current.id}: ${nodeIds.length} nodes, ${edgeIds.length} relationships, `
      + `${VIEWERS.length} viewer${VIEWERS.length === 1 ? '' : 's'}.`);
  }
  // The day-bounded companion is its own grant with its own audience, and the
  // update above does not touch it. Left alone, yesterday's viewers keep
  // history access that today's audience does not have.
  for (const history of owned.filter((grant) => grant.dayFrom && grant.state === 'active')) {
    await api(OWNER, `/api/work-graph/sharing-grants/${history.id}`, {
      expectedRevision: history.revision, selection, audience, expiresAt,
    }, 'PATCH');
  }

  // 5. Prove the viewer really gets the v2 activity layer.
  const windowEnd = new Date().toISOString();
  const windowStart = new Date(Date.parse(windowEnd) - 15 * 60_000).toISOString();
  const snapshotFor = (sub) => api(sub, `${graphPath}&schemaVersion=2`
    + `&windowStart=${encodeURIComponent(windowStart)}`
    + `&windowEnd=${encodeURIComponent(windowEnd)}&mode=live`);
  const snapshot = await snapshotFor(VIEWER);
  if (NO_CHAT) {
    console.log('--no-chat: the DM thread was not touched.');
  } else {
    await seedConversation(R.suggestRun);
    console.log(`Connor's side of ${dmChannel(OWNER, VIEWER)} is in place (4 messages, written once; clear the channel to rewrite them).`);
  }

  const withheld = (snapshot.sources || []).filter((item) => item.health !== 'available');
  const missingCompute = !graph.nodes.some((item) => item.kind === 'terminal');
  if (withheld.length || missingCompute) {
    console.warn('\nSome sources could not be authorized, so their nodes are withheld:');
    for (const item of withheld) console.warn(`  ${item.source}: ${item.health}`);
    if (missingCompute) {
      console.warn('  cloud-compute: no local compute authority. platform-api asks the compute');
      console.warn('  service at WORK_GRAPH_COMPUTE_SOURCE_URL before disclosing a terminal or');
      console.warn('  its project; with that unset (or the box unknown to it) it correctly');
      console.warn('  withholds them, so the "Coverage checks" effort will not appear. Run');
      console.warn('  `node scripts/seed-active-now-compute.mjs` (registers this box with the');
      console.warn('  aws-agentcore middleware) and re-run this seed, or just re-fetch the graph.');
    }
  }
  console.log(`\nViewer ${VIEWER} sees ${snapshot.efforts.length} efforts:`);
  for (const effort of snapshot.efforts) {
    console.log(`  ${effort.title}${effort.subtitle ? ` — ${effort.subtitle}` : ''} (${effort.nodeIds.length} nodes)`);
  }
  console.log(`  details: ${snapshot.details.length}, operations: ${snapshot.operations.length}, buckets: ${snapshot.eventBuckets.length}`);

  // Every audience member, not just the one the DM was written for: a share
  // only one tab can read is the bug the default audience exists to fix.
  const others = VIEWERS.filter((sub) => sub !== VIEWER);
  if (others.length) {
    const counts = await Promise.all(others.map(async (sub) => {
      try {
        return `${sub}: ${(await snapshotFor(sub)).efforts.length}`;
      } catch {
        return `${sub}: unavailable`;
      }
    }));
    console.log(`  efforts seen by the rest of the audience — ${counts.join(', ')}`);
  }
  const params = new URLSearchParams({
    as: VIEWER.replace(/^dev-/, ''),
    panel: `work-graph:${OWNER}`,
    'panel.day': localDay,
    'panel.timezone': timezone,
  });
  console.log(`\nSplit view: ${process.env.PLAYWRIGHT_BASE_URL || 'http://localhost:15174'}/social/chat/c/general?${params}`);

  // 6. Optionally make the "Sprint review" deck real: fixture → v1 → v2
  //    through the actual deck generator, in place of the fabricated
  //    previews above. Deliberately last — everything else this seed does
  //    must land even if the platform image does not yet carry the deck
  //    routes.
  if (DECKS) {
    const { seedDecks, waitForDeckRoutes } = await import('./seed-active-now-decks.mjs');
    console.log(`\n--decks: waiting for the deck routes on ${API} (up to 15 minutes)...`);
    const ready = await waitForDeckRoutes(API);
    if (!ready) {
      console.warn(`/api/deck/preview is still 404 on ${API}; the deck routes are not on this platform-api `
        + 'build yet. The "Sprint review" deck keeps its fabricated previews — re-run with --decks once the '
        + 'image is rebuilt (or run scripts/seed-active-now-decks.mjs directly).');
    } else {
      await seedDecks({
        api, ddb, table, owner: OWNER, deckId: R.deck, releasePlanId: R.releasePlan, recordingId: R.recording,
        title: 'Sprint review', force: DECKS_FORCE,
      });
    }
  }
}

main().then(
  () => process.exit(0),
  (error) => { console.error(error.message); process.exit(1); },
);
