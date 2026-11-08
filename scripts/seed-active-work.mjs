#!/usr/bin/env node
// Local demo only: real documents + sample graph history, shared through the
// existing API. Keeps Carol online for two hours; Ctrl-C ends the live session.
// Run: node scripts/seed-active-work.mjs [--hold-seconds 7200]
// Reuses its documents and today's event IDs. Never shares other user content.
import WebSocket from 'ws';
import { pageSnapshotBase64 } from './seed/pageSnapshot.mjs';
import { createRequire } from 'node:module';
import { SERVICE_AUTH_HEADER, signEnvelope } from '@connorhoehn/service-runtime';

const API = process.env.API_URL || 'http://localhost:13001';
const WS = process.env.WS_URL || 'ws://localhost:18080';
const APP = process.env.PLAYWRIGHT_BASE_URL || 'http://localhost:15174';
for (const url of [API, WS, APP]) {
  if (!['localhost', '127.0.0.1', '[::1]'].includes(new URL(url).hostname)) {
    throw new Error('This seed is restricted to local development.');
  }
}
const index = process.argv.indexOf('--hold-seconds');
const holdSeconds = Number(index < 0 ? 7200 : process.argv[index + 1]);
if (!Number.isFinite(holdSeconds) || holdSeconds < 0 || holdSeconds > 82800) throw new Error('Hold duration must be between 0 and 82800 seconds');
const owner = 'dev-carol';
const token = `eyJhbGciOiJub25lIn0.${Buffer.from(JSON.stringify({
  sub: owner, email: 'carol.johnson@local.dev', given_name: 'Carol',
  family_name: 'Johnson', org_id: 'dev-org', exp: 9999999999,
})).toString('base64url')}.dev`;
const headers = { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' };
const day = new Date().toISOString().slice(0, 10);
const timezone = Intl.DateTimeFormat().resolvedOptions().timeZone;
const localDay = new Intl.DateTimeFormat('en-CA', { timeZone: timezone }).format(new Date());
const graphPath = `/api/work-graph/people/${owner}/graph?day=${localDay}&timezone=${encodeURIComponent(timezone)}`;
async function api(path, body, method = body ? 'POST' : 'GET') {
  const res = await fetch(`${API}${path}`, { method, headers, ...(body ? { body: JSON.stringify(body) } : {}) });
  if (!res.ok) throw new Error(`${method} ${path}: ${res.status} ${await res.text()}`);
  return res.json();
}

const { chromium } = createRequire(new URL('../frontend/package.json', import.meta.url))('playwright');
let browser;
let ws;
let heartbeat;
let finish;
async function close() {
  clearInterval(heartbeat);
  ws?.close();
  await browser?.close();
  finish?.();
}
process.once('SIGINT', () => void close());
process.once('SIGTERM', () => void close());

try {
  await api('/api/work-graph/people'); // Registers the dev identity and source-account joins.
  ws = new WebSocket(`${WS}?userId=${owner}`, ['bearer-token-v1', token]);
  function waitFor(predicate, send) {
    return new Promise((resolve, reject) => {
      const cleanup = () => { clearTimeout(timer); ws.off('message', onMessage); ws.off('error', fail); };
      const fail = (error) => { cleanup(); reject(error); };
      const timer = setTimeout(() => fail(new Error('Gateway response timed out')), 15000);
      const onMessage = (raw) => {
        const msg = JSON.parse(raw.toString());
        if (msg.type === 'error') return fail(new Error(msg.message || JSON.stringify(msg)));
        if (predicate(msg)) { cleanup(); resolve(msg); }
      };
      ws.on('message', onMessage);
      ws.once('error', fail);
      if (send) ws.send(JSON.stringify(send));
    });
  }
  await waitFor((m) => m.type === 'session' && m.status === 'connected');
  const listed = await waitFor((m) => m.action === 'documentList', { service: 'crdt', action: 'listDocuments' });
  const samples = [
    { title: 'Demo · Sprint review', text: 'Local demo: sprint review. Session recovery and retry handling are complete. Please review reconnect behavior and document permissions before the release.' },
    { title: 'Demo · Planning notes', text: 'Local demo: planning notes. Keep chat alongside shared work. Review the release risks before noon. This is a separate activity branch from the sprint review.' },
  ];
  browser = await chromium.launch({ headless: true });
  const context = await browser.newContext({ timezoneId: timezone });
  const page = await context.newPage();
  for (const sample of samples) {
    let doc = listed.documents.find((d) => d.title === sample.title && d.createdBy === owner);
    if (!doc) {
      const created = await waitFor((m) => m.action === 'documentCreated' && m.document?.title === sample.title, {
        service: 'crdt', action: 'createDocument',
        meta: { title: sample.title, type: 'custom', description: 'Local shared-activity demo', channel: 'general' },
      });
      doc = created.document;
      // A page, not the deprecated sectioned format: seed the new (empty)
      // Y.Doc with schemaVersion 2 and the sample as its body.
      await waitFor((m) => m.type === 'crdt:seeded' && m.channel === `doc:${doc.id}`, {
        service: 'crdt', action: 'seedDocument', channel: `doc:${doc.id}`,
        sourceRevision: 'seed-active-work:page:v1', title: sample.title, type: 'custom',
        snapshot: pageSnapshotBase64({
          id: doc.id, title: sample.title, createdBy: owner, type: 'custom',
          blocks: [{ heading: sample.title, level: 1, text: sample.text }],
        }),
      });
    }
    await page.goto(`${APP}/documents/${doc.id}?as=carol`, { waitUntil: 'domcontentloaded' });
    await page.getByTestId('document-editor-page').waitFor({ timeout: 20000 });
    const editor = page.locator('[contenteditable="true"]').first();
    if (await editor.isVisible() && !(await editor.innerText()).trim()) {
      await editor.fill(sample.text);
      await page.waitForTimeout(1500);
    }
    sample.id = doc.id;
    // Synthetic history is explicitly limited to these demo documents. The
    // normal source reducer and ACL checks build the nodes and relationships.
    for (let revision = 1; revision <= 2; revision++) {
      const eventId = `seed-active-${doc.id}-${day}-v${revision}${revision === 2 ? '-label' : ''}`;
      const occurredAt = new Date(Date.now() - (2 - revision) * 30 * 60000).toISOString();
      const event = {
        schemaVersion: 1, eventId, idempotencyKey: eventId, source: 'document',
        occurredAt, receivedAt: new Date().toISOString(),
        actor: { actorId: owner, organizationId: 'dev-org', sourceSubject: owner },
        producer: { serviceId: 'websocket-gateway', organizationId: 'dev-org', credentialId: 'local-demo-seed' },
        resource: { source: 'document', resourceId: doc.id },
        payload: { kind: 'document', lifecycle: 'revision-saved', documentId: doc.id,
          revisionId: `demo-${day}-v${revision}`, safeLabel: sample.title },
      };
      const res = await fetch(`${API}/internal/work-graph/ingest`, {
        method: 'POST', headers: { 'Content-Type': 'application/json',
          [SERVICE_AUTH_HEADER]: signEnvelope(event, {
            secret: process.env.SERVICE_AUTH_SECRET || 'local-dev-service-auth-secret-0123456789', serviceId: 'websocket-gateway',
          }) }, body: JSON.stringify(event),
      });
      if (!res.ok) throw new Error(`Graph seed: ${res.status} ${await res.text()}`);
    }
    console.log(`Document ready: ${sample.title} (${doc.id})`);
  }
  const graph = await api(graphPath);
  const sampleIds = new Set(samples.map((s) => s.id));
  // Resolve each public document node to its real source route; select only
  // our demo artifacts, including their change nodes, never existing activity.
  const nodeIds = [];
  for (const node of graph.nodes) {
    if (!['document', 'change'].includes(node.kind)) continue;
    const result = await api('/api/work-graph/actions', { target: { kind: 'node', id: node.id }, capability: 'view-document' });
    const route = result.descriptor?.path ?? result.path;
    if (route && sampleIds.has(decodeURIComponent(route.split('/').pop()))) nodeIds.push(node.id);
  }
  if (!nodeIds.length) throw new Error('No demo nodes passed the source authorization check');
  const selection = { nodeIds, edgeIds: graph.edges.filter((e) => nodeIds.includes(e.fromId) && nodeIds.includes(e.toId)).map((e) => e.id), disclosure: 'summary' };
  const expiresAt = new Date(Date.now() + Math.max(holdSeconds, 3600) * 1000 + 60000).toISOString();
  const grants = await api('/api/work-graph/sharing-grants');
  const existing = grants.find((g) => !g.dayFrom && g.state === 'active'
    && Date.parse(g.expiresAt) > Date.now() + holdSeconds * 1000
    && g.audience.kind === 'organization'
    && g.selection.nodeIds.length === nodeIds.length
    && g.selection.nodeIds.every((id) => nodeIds.includes(id)));
  const grant = existing ? { current: existing } : await api('/api/work-graph/sharing-grants', {
    audience: { kind: 'organization' }, selection, expiresAt,
    history: { dayFrom: localDay, dayThrough: localDay, expiresAt },
  });
  console.log(`Shared ${nodeIds.length} nodes and ${selection.edgeIds.length} relationships; grant ${grant.current.id}`);
  await page.goto(`${APP}/documents/${samples[0].id}?as=carol`, { waitUntil: 'domcontentloaded' });
  await page.getByTestId('document-editor-page').waitFor({ timeout: 20000 });
  heartbeat = setInterval(() => { void api('/api/work-graph/people').catch((e) => console.error(e.message)); }, 60000);
  const params = new URLSearchParams({ as: 'frank', panel: `work-graph:${owner}`, 'panel.day': localDay, 'panel.timezone': timezone });
  console.log(`Split view: ${APP}/social/chat/c/general?${params}`);
  console.log(`Carol is online for ${holdSeconds} seconds. Sample history remains stored after the session ends.`);
  if (holdSeconds) await new Promise((resolve) => { finish = resolve; setTimeout(resolve, holdSeconds * 1000).unref(); });
} finally {
  await close();
}
