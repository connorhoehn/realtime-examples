#!/usr/bin/env node
/**
 * Local demo only. Creates the Active Now prototype scenario as REAL source
 * records and REAL authenticated source events, then shares it with one
 * viewer through the normal grant API.
 *
 *   node scripts/seed-active-now-scenario.mjs
 *   node scripts/seed-active-now-scenario.mjs --variant failed
 *   node scripts/seed-active-now-scenario.mjs --owner dev-carol --viewer dev-frank
 *
 * Two efforts, exactly as the prototype shows them:
 *
 *   Sprint review   meeting "Planning sync" (08:30-09:00, recorded)
 *                     -> transcript "Transcript" (ready, 2 speakers, 1 action item)
 *                     -> agent run "Generate presentation" (Slides/Charts/Files)
 *                     -> artifact "Sprint review" v1 09:27, v2, pending v3
 *                   with "Release plan · rev 6 · 09:08" as a declared input.
 *   Coverage checks project "WORK-144 · Coverage"
 *                     -> cloud terminal "Cloud terminal" (running, shared 09:15)
 *
 * Nothing here fabricates the graph shape: the effort membership the panel
 * shows is derived by platform-api from the relationships these source events
 * declare (pipeline `inputs`, document `producedByRunId`, meeting
 * `transcriptId`, compute `projectId`). Re-running is idempotent — the same
 * resource ids, event ids and grant selection are reused.
 *
 * The prototype calls the person "Connor Hoehn". The frontend dev login
 * (`?as=<first>`) only mints the personas in `frontend/src/hooks/useAuth.ts`,
 * which today are Alice, Bob, Carol, Dave, Eve, Frank, Grace and Hank. The
 * owner here defaults to `dev-connor`, which the panel can display without the
 * browser ever logging in as him; pass `--owner dev-carol` to use an identity
 * that can also sign in, and once Connor Hoehn is added to DEV_NAMES the
 * default works from the browser too.
 */
import WebSocket from 'ws';
import { DynamoDBClient } from '@aws-sdk/client-dynamodb';
import { DynamoDBDocumentClient, GetCommand, PutCommand } from '@aws-sdk/lib-dynamodb';
import { SERVICE_AUTH_HEADER, signEnvelope } from '@connorhoehn/service-runtime';

const API = process.env.API_URL || 'http://localhost:13001';
const DDB = process.env.DDB_ENDPOINT || 'http://localhost:18000';
const WS = process.env.WS_URL || 'ws://localhost:18080';
for (const url of [API, DDB, WS]) {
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
const VIEWER = flag('viewer', 'dev-frank');
const ORG = process.env.WORK_GRAPH_ORG || 'dev-org';
const PREFIX = process.env.DDB_TABLE_PREFIX || '';
const SERVICE_SECRET = process.env.SERVICE_AUTH_SECRET || 'local-dev-service-auth-secret';

const PEOPLE = {
  'dev-connor': { first: 'Connor', last: 'Hoehn' },
  'dev-carol': { first: 'Carol', last: 'Johnson' },
  'dev-frank': { first: 'Frank', last: 'Davis' },
  'dev-nora': { first: 'Nora', last: 'DaSilva' },
};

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
};

/** A fresh lease needs a recent observation; the agent and terminal are live. */
const nowIso = new Date().toISOString();
const runStamp = String(Date.now());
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
    : `active-now-${localDay}-${sequence}`;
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

async function main() {
  // 1. Register both identities. This is what creates the server-owned source
  //    account joins; without them every ingest is denied as unmapped.
  for (const sub of [OWNER, VIEWER]) {
    await api(sub, '/api/work-graph/people');
    const profile = await fetch(`${API}/api/profiles/${sub}`, { headers: { Authorization: `Bearer ${token(sub)}` } });
    if (profile.status === 404) {
      const person = PEOPLE[sub] ?? { first: sub.replace(/^dev-/, ''), last: 'Local' };
      await api(sub, '/api/profiles', { displayName: `${person.first} ${person.last}`, bio: 'Local demo profile' });
    }
  }
  await joinChannel(OWNER, [OWNER, VIEWER]);
  await joinChannel(VIEWER);
  console.log(`Identities ready: ${OWNER} (owner), ${VIEWER} (viewer); both in #${CHANNEL}.`);

  // 2. Source records. These are the rows platform-api's own ACL adapters and
  //    activity reader consult; the graph never stores a copy of them.
  await putIfAbsent('video-call-recordings', { callId: R.meeting, recordingId: R.recording }, {
    callId: R.meeting,
    recordingId: R.recording,
    transcriptId: R.transcript,
    lobbyName: 'Planning sync',
    startedAt: T.meetingStart,
    endedAt: T.meetingEnd,
    durationMs: Date.parse(T.meetingEnd) - Date.parse(T.meetingStart),
    startedBy: OWNER,
    participants: [{ userId: OWNER }, { userId: VIEWER }],
    segments: [],
    status: 'ready',
    transcriptStatus: 'ready',
    transcriptStatusAt: T.transcriptReady,
    transcriptGeneratedAt: T.transcriptReady,
    transcriptKey: 'inline',
    transcriptJson: JSON.stringify({
      segments: [
        { id: 'segment-1', at: localTime('08:42'), speaker: 'Connor', text: 'We should review the release risks before noon.' },
        { id: 'segment-2', at: localTime('08:47'), speaker: 'Frank', text: 'Agreed. I will take the rollback owner for the gateway change.' },
        { id: 'segment-3', at: localTime('08:53'), speaker: 'Connor', text: 'Then the deck needs an owner and a mitigation per risk.' },
      ],
      actionItems: ['Add an owner and mitigation for each release risk'],
    }),
  });

  for (const [documentId, title, type] of [
    [R.deck, 'Sprint review', 'presentation'],
    [R.releasePlan, 'Release plan', 'custom'],
  ]) {
    await putIfAbsent('crdt-documents', { documentId }, {
      documentId,
      title,
      type,
      description: documentId === R.deck ? 'Sprint review presentation' : 'Project documents',
      createdBy: OWNER,
      channel: 'general',
      createdAt: T.meetingEnd,
      updatedAt: documentId === R.deck ? T.deckV2 : T.releasePlan,
      ...(documentId === R.deck
        ? {
          pageCount: 12,
          outline: [
            { id: 'slide-1', title: 'Sprint review' },
            { id: 'slide-2', title: 'Delivery progress' },
            { id: 'slide-3', title: 'Open risks' },
            { id: 'slide-4', title: 'Release readiness' },
          ],
        }
        : {}),
    });
  }

  const failed = VARIANT === 'failed';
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
      revisionId: 'v6', attributedActorId: OWNER, safeLabel: 'Release plan',
    }),
    event('cloud-compute', 'aws-agentcore', R.box, T.terminalStart, {
      kind: 'cloud-compute', lifecycle: 'started', boxId: R.box,
      projectId: R.project, projectLabel: 'WORK-144 · Coverage', safeLabel: 'Cloud terminal',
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
      projectId: R.project, projectLabel: 'WORK-144 · Coverage', safeLabel: 'Cloud terminal',
    }, { perRun: true }),
  ];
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
  const existing = (await api(OWNER, '/api/work-graph/sharing-grants')).find((grant) => !grant.dayFrom
    && grant.state === 'active'
    && grant.audience.kind === 'people'
    && grant.audience.personIds.includes(VIEWER)
    && grant.selection.disclosure === 'details');
  const selection = { nodeIds, edgeIds, disclosure: 'details' };
  if (existing) {
    await api(OWNER, `/api/work-graph/sharing-grants/${existing.id}`, {
      expectedRevision: existing.revision, selection, expiresAt,
    }, 'PATCH');
    console.log(`Updated grant ${existing.id}: ${nodeIds.length} nodes, ${edgeIds.length} relationships.`);
  } else {
    const created = await api(OWNER, '/api/work-graph/sharing-grants', {
      audience: { kind: 'people', personIds: [VIEWER] },
      selection,
      expiresAt,
      history: { dayFrom: localDay, dayThrough: localDay, expiresAt },
    });
    console.log(`Created grant ${created.current.id}: ${nodeIds.length} nodes, ${edgeIds.length} relationships.`);
  }

  // 5. Prove the viewer really gets the v2 activity layer.
  const windowEnd = new Date().toISOString();
  const windowStart = new Date(Date.parse(windowEnd) - 15 * 60_000).toISOString();
  const snapshot = await api(VIEWER, `${graphPath}&schemaVersion=2`
    + `&windowStart=${encodeURIComponent(windowStart)}`
    + `&windowEnd=${encodeURIComponent(windowEnd)}&mode=live`);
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
  const params = new URLSearchParams({
    as: VIEWER.replace(/^dev-/, ''),
    panel: `work-graph:${OWNER}`,
    'panel.day': localDay,
    'panel.timezone': timezone,
  });
  console.log(`\nSplit view: ${process.env.PLAYWRIGHT_BASE_URL || 'http://localhost:15174'}/social/chat/c/general?${params}`);
}

main().then(
  () => process.exit(0),
  (error) => { console.error(error.message); process.exit(1); },
);
