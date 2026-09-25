#!/usr/bin/env node
// scripts/dev/document-calls-two-replica-check.mjs
//
// In-document calls, lane C acceptance (docs/design/document-calls/PLAN.md §4,
// SPEC §4.3 and §5.1): a document call works with its people on DIFFERENT
// gateway replicas. Raw sockets, no browser.
//
//   connor (caller)  → replica A
//   alice  (answers) → replica B
//   frank  (rings, never answers) → replica B
//   bob    (offline: no socket until the end)
//
// Steps, each reported PASS / FAIL / SKIP with its latency:
//   1  ring across replicas      connor's `invite` reaches alice and frank on B
//   2  accept across replicas    alice's `accepted` reaches connor on A
//   3  meta                      `meta` → `call-meta` (title, documents, host)
//   4  offline invitee           call-meta.invites.bob.state === 'notified'
//   5  present                   alice `present` → `call-meta` on A AND B, presenting.userId = alice
//   6  set-documents             connor `set-documents` → `call-meta` on B with the new list
//   7  ring timeout              `invite-expired {userId: frank}` at connor ≤ 60 s + sweep (skip: --fast)
//   8  replica-loss path         alice's socket dropped hard → connor sees `user-status reconnecting`,
//                                then `left` after the rejoin grace (skip: --fast)
//   9  offline notice            bob connects → unread `document-call-invite` notification with the invite link
//  10  host moderation           frank (B) joins; connor (A, host) `remove-participant` → frank gets
//                                `remove-participant`, connor gets `user-status left` (reason removed) +
//                                call-meta with frank `removed`; frank's `accepted` is refused afterwards
//  11  tabs closed without Leave a real platform-api document call (POST /api/video/sessions, kind
//                                document-review) with one person on each replica; both sockets are
//                                dropped hard → within rejoin grace + 10 s GET /api/video/sessions/
//                                document/<id> lists no active call (PA_URL, default localhost:13001)
//  12  stale lobby index         call A on a document (host A, guest B) ended for everyone, then call B
//                                on the SAME document (guest on the other replica) → a non-participant's
//                                `status {lobbyName}` on each replica answers call B, active, with both
//                                people — never A (lane D 2026-09-25: it answered an earlier call)
//
// Sockets on different replicas: port-forward each gateway POD (a Service
// forward pins one pod), or let the script do it:
//
//   node scripts/dev/document-calls-two-replica-check.mjs --port-forward [--fast]
//   WS_A=ws://localhost:18181 WS_B=ws://localhost:18182 node scripts/dev/document-calls-two-replica-check.mjs
//
// Two gateway replicas under Tilt (restore afterwards, and note the flip in
// docs/design/nfr/active-now-and-decks.md "Document calls"):
//   tilt args --port=11350 -- --gateway-replicas=2 --pipeline-relay=off
//   tilt args --port=11350 --clear
// Never `kubectl scale` (Tilt re-applies the chart and undoes it).
//
// Exit code: 0 when every non-skipped step passed; 1 otherwise. With one
// replica both sockets share a node — the script still runs, and says the
// cross-replica claims are unproven.

import WebSocket from 'ws';
import { spawn, execFileSync } from 'node:child_process';
import net from 'node:net';

/** Minimal RESP client for the `reset` ending of step 12 (REDIS_URL, default the stack's localhost:16379). */
function redisCmds(cmds) {
  const url = new URL(process.env.REDIS_URL ?? 'redis://localhost:16379');
  return new Promise((resolve) => {
    const sock = net.connect(Number(url.port || 6379), url.hostname);
    let buf = '';
    const enc = (a) => `*${a.length}\r\n${a.map((x) => `$${Buffer.byteLength(String(x))}\r\n${x}\r\n`).join('')}`;
    sock.on('connect', () => sock.write(cmds.map(enc).join('')));
    sock.on('data', (d) => { buf += d.toString(); });
    sock.on('error', () => resolve(''));
    setTimeout(() => { sock.destroy(); resolve(buf); }, 500);
  });
}
const bulk = (reply) => [...reply.matchAll(/\$\d+\r\n([^\r]*)\r\n/g)].map((m) => m[1]);

const flag = (name, fallback) => { const i = process.argv.indexOf(`--${name}`); return i >= 0 ? process.argv[i + 1] : fallback; };
const has = (name) => process.argv.includes(`--${name}`);
/** --only 12,11 runs just those steps (the rest SKIP). */
const ONLY = (flag('only', '') || '').split(',').filter(Boolean).map(Number);

const ORG = process.env.WORK_GRAPH_ORG || 'dev-org';
const NS = process.env.K8S_NAMESPACE || 'realtime-examples';
const FAST = has('fast');
const DOC = flag('doc', `doc-calls-check-${Date.now().toString(36)}`);
const DOC2 = flag('doc2', `${DOC}-brief`);
// Unique people per run. The dev stack's browsers (other sessions, e2e specs)
// are signed in as dev-connor / dev-alice / …, and an invite rings EVERY
// connection of the target — a foreign tab answering or dropping out of this
// run's call changes what the run measures (seen live 2026-09-25 04:29Z).
// --users dev reuses the shared dev-* identities on purpose.
const RUN = Date.now().toString(36).slice(-5);
const U = (name) => (flag('users', 'unique') === 'dev' ? `dev-${name}` : `dcchk-${RUN}-${name}`);
const INVITE_TTL_MS = 60_000;
const PA_URL = (process.env.PA_URL || 'http://localhost:13001').replace(/\/+$/, '');
const SWEEP_SLACK_MS = 30_000; // sweep every 15 s + one sentinel hand-off
const REJOIN_GRACE_MS = 30_000;

let WS_A = process.env.WS_A;
let WS_B = process.env.WS_B;
const forwards = [];

function token(sub) {
  const payload = Buffer.from(JSON.stringify({ sub, email: `${sub}@local.dev`, org_id: ORG, exp: 9999999999 })).toString('base64url');
  return `eyJhbGciOiJub25lIn0.${payload}.dev`;
}

async function portForward() {
  const out = execFileSync('kubectl', ['get', 'pods', '-n', NS, '-l', 'app.kubernetes.io/component=gateway',
    '--field-selector=status.phase=Running', '-o', 'jsonpath={.items[*].metadata.name}', '--request-timeout=20s'], { encoding: 'utf8' });
  const pods = out.split(/\s+/).filter(Boolean);
  if (pods.length === 0) throw new Error(`no running gateway pods in ${NS}`);
  const picks = [pods[0], pods[1] ?? pods[0]];
  const ports = [18181, 18182];
  for (let i = 0; i < 2; i++) {
    if (i === 1 && picks[1] === picks[0]) break;
    const pf = spawn('kubectl', ['port-forward', '-n', NS, `pod/${picks[i]}`, `${ports[i]}:8080`], { stdio: ['ignore', 'pipe', 'pipe'] });
    forwards.push(pf);
    await new Promise((resolve, reject) => {
      const t = setTimeout(() => reject(new Error(`port-forward ${picks[i]} did not come up`)), 15_000);
      pf.stdout.on('data', (d) => { if (String(d).includes('Forwarding from')) { clearTimeout(t); resolve(); } });
      pf.on('exit', (c) => { clearTimeout(t); reject(new Error(`port-forward ${picks[i]} exited ${c}`)); });
    });
  }
  WS_A = `ws://localhost:${ports[0]}`;
  WS_B = picks[1] === picks[0] ? WS_A : `ws://localhost:${ports[1]}`;
  console.log(`gateway pods: A=${picks[0]} B=${picks[1]}${picks[1] === picks[0] ? '  (ONE replica)' : ''}`);
}

function connect(url, sub) {
  return new Promise((resolve, reject) => {
    const socket = new WebSocket(`${url}?userId=${encodeURIComponent(sub)}`, ['bearer-token-v1', token(sub)]);
    const waiters = new Set();
    const seen = [];
    let node = null;
    const timer = setTimeout(() => reject(new Error(`${sub}: no session frame from ${url}`)), 10_000);
    socket.on('message', (raw) => {
      const at = performance.now();
      let frame; try { frame = JSON.parse(raw.toString()); } catch { return; }
      if (frame.type === 'session' && frame.status === 'connected') {
        node = frame.nodeId ?? frame.node ?? null; clearTimeout(timer); resolve(api);
      }
      seen.push({ frame, at });
      for (const w of [...waiters]) if (w.test(frame)) { waiters.delete(w); clearTimeout(w.timer); w.resolve({ frame, at }); }
    });
    socket.on('error', (e) => { clearTimeout(timer); reject(e); });
    const api = {
      sub,
      get node() { return node; },
      send: (f) => socket.send(JSON.stringify(f)),
      call: (action, data) => socket.send(JSON.stringify({ service: 'call', action, ...data })),
      /** Resolves with the first frame (already seen or future) that matches. */
      wait: (test, ms = 5000, { past = false } = {}) => {
        if (past) { const hit = seen.find((s) => test(s.frame)); if (hit) return Promise.resolve(hit); }
        return new Promise((res, rej) => {
          const w = { test, resolve: res, timer: setTimeout(() => { waiters.delete(w); rej(new Error(`timeout after ${ms} ms`)); }, ms) };
          waiters.add(w);
        });
      },
      close: () => socket.close(),
      kill: () => socket.terminate(),
    };
  });
}

const isCall = (action, pred = () => true) => (f) => f.type === 'call' && f.action === action && pred(f.data ?? {});
const results = [];
async function step(n, name, fn, { skip } = {}) {
  if (!skip && ONLY.length && !ONLY.includes(n)) skip = '--only';
  if (skip) { results.push({ n, name, status: 'SKIP', note: skip }); console.log(`  ${n}  SKIP  ${name} — ${skip}`); return; }
  const t0 = performance.now();
  try {
    const note = await fn();
    const ms = Math.round(performance.now() - t0);
    results.push({ n, name, status: 'PASS', ms, note });
    console.log(`  ${n}  PASS  ${name} (${ms} ms)${note ? ` — ${note}` : ''}`);
  } catch (err) {
    results.push({ n, name, status: 'FAIL', note: err.message });
    console.log(`  ${n}  FAIL  ${name} — ${err.message}`);
  }
}

async function main() {
  if (has('port-forward') || !WS_A) await portForward();
  WS_B = WS_B || WS_A;

  const connor = await connect(WS_A, U('connor'));
  const alice = await connect(WS_B, U('alice'));
  const frank = await connect(WS_B, U('frank'));
  const crossReplica = connor.node && alice.node && connor.node !== alice.node;
  console.log(`connor@${connor.node ?? '?'}  alice@${alice.node ?? '?'}  frank@${frank.node ?? '?'}  bob offline`);
  if (!crossReplica) console.log('  NOTE  both sockets are on ONE node — cross-replica delivery is not proven by this run');

  const callId = `doc-call-check-${Date.now().toString(36)}`;
  const title = 'Two-replica check review';
  const invite = {
    callId, lobbyName: DOC, callerId: U('connor'), callerName: 'Connor', targetUserIds: [U('alice'), U('frank'), U('bob')],
    kind: 'document-review', documentId: DOC, title, documentIds: [DOC, DOC2], media: 'video',
    message: 'Two-replica check', participantCount: 1,
  };

  await step(1, 'ring across replicas (invite → alice + frank on B)', async () => {
    const a = alice.wait(isCall('invite', (d) => d.callId === callId));
    const f = frank.wait(isCall('invite', (d) => d.callId === callId));
    connor.call('invite', invite);
    const [{ frame }] = await Promise.all([a, f]);
    for (const k of ['kind', 'title', 'documentIds', 'media']) {
      if (JSON.stringify(frame.data[k]) !== JSON.stringify(invite[k])) throw new Error(`invite.${k} did not ride through: ${JSON.stringify(frame.data[k])}`);
    }
  });

  await step(2, 'accept across replicas (alice → connor on A)', async () => {
    const got = connor.wait(isCall('accepted', (d) => d.callId === callId));
    alice.call('accepted', { callId, lobbyName: DOC, callerId: U('alice'), targetUserIds: [U('connor')] });
    await got;
    for (const s of [connor, alice]) s.call('participant-state', { callId, lobbyName: DOC, audioOn: true, cameraOn: true, screenSharing: false, status: 'in-call', displayName: s.sub });
  });

  let meta = null;
  await step(3, 'meta → call-meta (title, documents, host)', async () => {
    const got = connor.wait(isCall('call-meta', (d) => d.callId === callId));
    connor.call('meta', { callId });
    meta = (await got).frame.data;
    if (meta.title !== title) throw new Error(`title ${JSON.stringify(meta.title)}`);
    if (JSON.stringify(meta.documentIds) !== JSON.stringify([DOC, DOC2])) throw new Error(`documentIds ${JSON.stringify(meta.documentIds)}`);
    if (meta.hostUserId !== U('connor')) throw new Error(`hostUserId ${meta.hostUserId}`);
    return `invites ${JSON.stringify(Object.fromEntries(Object.entries(meta.invites ?? {}).map(([u, v]) => [u.replace(`dcchk-${RUN}-`, ''), v.state])))}`;
  });

  await step(4, "offline invitee is 'notified'", async () => {
    const state = meta?.invites?.[U('bob')]?.state;
    if (state !== 'notified') throw new Error(`invites.dev-bob.state = ${state}`);
  }, { skip: meta ? undefined : 'no call-meta (step 3 failed)' });

  await step(5, 'present → call-meta on A and B', async () => {
    const onA = connor.wait(isCall('call-meta', (d) => d.callId === callId && d.presenting?.userId === U('alice')));
    const onB = alice.wait(isCall('call-meta', (d) => d.callId === callId && d.presenting?.userId === U('alice')));
    const t0 = performance.now();
    alice.call('present', { callId, documentId: DOC });
    const [a, b] = await Promise.all([onA, onB]);
    return `A ${Math.round(a.at - t0)} ms · B ${Math.round(b.at - t0)} ms`;
  });

  await step(6, 'set-documents → call-meta on B', async () => {
    const next = [DOC, DOC2, `${DOC}-plan`];
    const got = alice.wait(isCall('call-meta', (d) => d.callId === callId && JSON.stringify(d.documentIds) === JSON.stringify(next)));
    connor.call('set-documents', { callId, documentIds: next });
    await got;
  });

  await step(7, 'ring timeout → invite-expired {frank} at connor', async () => {
    const { frame } = await connor.wait(isCall('invite-expired', (d) => d.callId === callId && d.userId === U('frank')),
      INVITE_TTL_MS + SWEEP_SLACK_MS, { past: true });
    // The call must survive frank's expiry (lane B per-target expiry).
    const still = connor.wait(isCall('call-meta', (d) => d.callId === callId));
    connor.call('meta', { callId });
    const m = (await still).frame.data;
    const st = m.invites?.[U('frank')]?.state;
    if (st !== 'missed') throw new Error(`invites.dev-frank.state = ${st} after expiry`);
    return `expired frame ${JSON.stringify(frame.data)}`;
  }, { skip: FAST ? '--fast' : undefined });

  await step(8, "drop alice hard → 'reconnecting' then 'left' at connor", async () => {
    const t0 = performance.now();
    const reconnecting = connor.wait(isCall('user-status', (d) => d.callId === callId && d.userId === U('alice') && d.status === 'reconnecting'), 10_000);
    const left = connor.wait(isCall('user-status', (d) => d.callId === callId && d.userId === U('alice') && d.status === 'left'), REJOIN_GRACE_MS + SWEEP_SLACK_MS + 10_000);
    alice.kill();
    const r = await reconnecting;
    const l = await left;
    return `reconnecting +${Math.round(r.at - t0)} ms · left +${Math.round(l.at - t0)} ms`;
  }, { skip: FAST ? '--fast' : undefined });

  await step(9, 'offline invitee gets the notice on connect', async () => {
    const bob = await connect(WS_B, U('bob'));
    try {
      const { frame } = await bob.wait((f) => f.type === 'notification:bulk-update'
        && (f.payload?.notifications ?? []).some((n) => n.type === 'document-call-invite' && n.payload?.callId === callId), 5000, { past: true });
      const n = frame.payload.notifications.find((x) => x.payload?.callId === callId);
      const link = n.action?.href ?? n.payload?.link;
      if (link !== `/documents/${DOC}?call=${callId}`) throw new Error(`link ${link}`);
      return `"${n.title}" → ${link}`;
    } finally { bob.close(); }
  });

  await step(10, 'host removes a participant across replicas', async () => {
    const reinvite = connor.wait(isCall('call-meta', (d) => d.callId === callId && d.invites?.[U('frank')]?.state === 'ringing'), 5000);
    const rung = frank.wait(isCall('invite', (d) => d.callId === callId), 5000);
    connor.call('invite', { ...invite, targetUserIds: [U('frank')] });
    await Promise.all([rung, reinvite]);
    const joined = connor.wait(isCall('accepted', (d) => d.callId === callId), 5000);
    frank.call('accepted', { callId, lobbyName: DOC, callerId: U('frank'), targetUserIds: [U('connor')] });
    await joined;
    frank.call('participant-state', { callId, lobbyName: DOC, audioOn: true, cameraOn: false, screenSharing: false, status: 'in-call', displayName: U('frank') });
    await new Promise((r) => setTimeout(r, 300));

    const t0 = performance.now();
    const toFrank = frank.wait(isCall('remove-participant', (d) => d.callId === callId && d.userId === U('frank')));
    const leftAtA = connor.wait(isCall('user-status', (d) => d.callId === callId && d.userId === U('frank') && d.status === 'left'));
    const metaAtA = connor.wait(isCall('call-meta', (d) => d.callId === callId && d.invites?.[U('frank')]?.state === 'removed'));
    connor.call('remove-participant', { callId, userId: U('frank') });
    const [f, l, m] = await Promise.all([toFrank, leftAtA, metaAtA]);
    // A removed person cannot walk back in without a new invite.
    const refused = frank.wait((x) => x.type === 'error' && x.service === 'call', 3000).then(() => true, () => false);
    const sneaked = connor.wait(isCall('accepted', (d) => d.callId === callId), 2000).then(() => true, () => false);
    frank.call('accepted', { callId, lobbyName: DOC, callerId: U('frank'), targetUserIds: [U('connor')] });
    const [wasRefused, got] = await Promise.all([refused, sneaked]);
    if (got) throw new Error('removed participant re-joined without an invite');
    return `frank told +${Math.round(f.at - t0)} ms · left at A +${Math.round(l.at - t0)} ms (reason ${l.frame.data.reason ?? '-'}) · meta +${Math.round(m.at - t0)} ms · re-accept ${wasRefused ? 'refused with error' : 'dropped'}`;
  });

  await step(11, 'tabs closed without Leave → platform-api shows no active call', async () => {
    const doc = `${DOC}-drop`;
    const pa = async (method, path, sub, body) => {
      const res = await fetch(`${PA_URL}${path}`, {
        method, headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token(sub)}` },
        ...(body ? { body: JSON.stringify(body) } : {}), signal: AbortSignal.timeout(10_000),
      });
      const json = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(`${method} ${path} → ${res.status} ${JSON.stringify(json)}`);
      return json;
    };
    const active = async () => ((await pa('GET', `/api/video/sessions/document/${encodeURIComponent(doc)}`, U('connor'))).sessions ?? [])
      .filter((r) => r.status === 'active' && r.documentId === doc);
    const created = await pa('POST', '/api/video/sessions', U('connor'), {
      lobbyName: doc, documentId: doc, findOrCreate: true, kind: 'document-review', title: 'Drop check', documentIds: [doc], media: 'audio',
    });
    const sid = created.sessionId;
    if ((await active()).length !== 1) throw new Error('PA did not list the new call as active');
    const host = await connect(WS_A, U('connor'));
    const guest = await connect(WS_B, U('alice'));
    const rang = guest.wait(isCall('invite', (d) => d.callId === sid));
    host.call('invite', { callId: sid, lobbyName: doc, callerId: U('connor'), callerName: 'Connor', targetUserIds: [U('alice')],
      kind: 'document-review', documentId: doc, title: 'Drop check', documentIds: [doc], media: 'audio' });
    await rang;
    const joined = host.wait(isCall('accepted', (d) => d.callId === sid));
    guest.call('accepted', { callId: sid, lobbyName: doc, callerId: U('alice'), targetUserIds: [U('connor')] });
    await joined;
    await new Promise((r) => setTimeout(r, 300));
    const t0 = performance.now();
    host.kill(); guest.kill();
    const deadline = REJOIN_GRACE_MS + 10_000;
    while (performance.now() - t0 < deadline) {
      await new Promise((r) => setTimeout(r, 1000));
      if ((await active()).length === 0) return `PA call ended +${Math.round((performance.now() - t0) / 1000)} s after both tabs closed`;
    }
    throw new Error(`still active in PA ${Math.round(deadline / 1000)} s after both tabs closed (session ${sid})`);
  }, { skip: has('no-pa') ? '--no-pa' : undefined });

  await step(12, 'after call A ends, a non-participant finds call B (not A) with its roster', async () => {
    const doc = `${DOC}-reuse`;
    let host = await connect(WS_A, U('connor'));
    let guest = await connect(WS_B, U('alice'));
    const lookers = [await connect(WS_A, U('carol')), await connect(WS_B, U('dave'))];
    const run = async (callId) => {
      const rang = guest.wait(isCall('invite', (d) => d.callId === callId));
      host.call('invite', { callId, lobbyName: doc, callerId: U('connor'), callerName: 'Connor', targetUserIds: [U('alice')],
        kind: 'document-review', documentId: doc, title: callId, documentIds: [doc], media: 'audio' });
      await rang;
      const joined = host.wait(isCall('accepted', (d) => d.callId === callId));
      guest.call('accepted', { callId, lobbyName: doc, callerId: U('alice'), targetUserIds: [U('connor')] });
      await joined;
      for (const s of [host, guest]) s.call('participant-state', { callId, lobbyName: doc, audioOn: true, cameraOn: false, screenSharing: false, status: 'in-call', displayName: s.sub });
      await new Promise((r) => setTimeout(r, 300));
    };
    const callA = `reuse-a-${RUN}`; const callB = `reuse-b-${RUN}`;
    // How call A ends: --reuse-end everyone (host ends it for everyone, default)
    // | leave (each person leaves on their own) | kill (both tabs close without
    // Leave; the empty call ends after the rejoin grace) | reset (A's sockets stay
    // OPEN while its Redis state is deleted, as the e2e harness reset does; B is
    // started from new tabs — the case that answered A before RM 0.97.2).
    const how = flag('reuse-end', 'everyone');
    let h = host; let g = guest;
    const firstTabs = [host, guest];
    try {
      await run(callA);
      if (how === 'kill') {
        h.kill(); g.kill();
        await new Promise((r) => setTimeout(r, REJOIN_GRACE_MS + 5000));
        h = await connect(WS_A, U('connor')); g = await connect(WS_B, U('alice'));
      } else if (how === 'reset') {
        const keys = bulk(await redisCmds([['SCAN', '0', 'MATCH', `call:*${callA}*`, 'COUNT', '100000']])).filter((k) => k.startsWith('call:'));
        keys.push(`call:user:${U('connor')}`, `call:user:${U('alice')}`, `call:invites:user:${U('alice')}`);
        await redisCmds([['DEL', ...keys]]);
        h = await connect(WS_A, U('connor')); g = await connect(WS_B, U('alice'));
      } else if (how === 'leave') {
        for (const [s, other] of [[g, U('connor')], [h, U('alice')]]) {
          s.call('user-status', { callId: callA, lobbyName: doc, status: 'left', callerId: s.sub });
          s.call('ended', { callId: callA, lobbyName: doc, targetUserIds: [other] });
          await new Promise((r) => setTimeout(r, 300));
        }
      } else {
        const endedAtGuest = g.wait(isCall('ended', (d) => d.callId === callA));
        h.call('ended', { callId: callA, lobbyName: doc, forEveryone: true, targetUserIds: [U('alice')] });
        await endedAtGuest;
      }
      await new Promise((r) => setTimeout(r, 500));
      host = h; guest = g;
      await run(callB);
      const answers = [];
      for (const [i, looker] of lookers.entries()) {
        const got = looker.wait(isCall('active-call', (d) => d.lobbyName === doc));
        looker.call('status', { lobbyName: doc });
        const d = (await got).frame.data;
        const people = new Set(d.participantUserIds ?? []);
        answers.push(`${i ? 'B' : 'A'}: ${d.callId === callB ? 'B' : d.callId === callA ? 'A (stale)' : d.callId ?? 'none'} · ${people.size} in call`);
        if (!d.active || d.callId !== callB) throw new Error(`replica ${i ? 'B' : 'A'} answered ${d.callId ?? 'no call'} (want ${callB}); ${answers.join('; ')}`);
        if (!people.has(U('connor')) || !people.has(U('alice'))) throw new Error(`replica ${i ? 'B' : 'A'} roster ${JSON.stringify([...people])}`);
      }
      return `A ended by '${how}' · ${answers.join(' · ')}`;
    } finally {
      try { host.call('ended', { callId: callB, lobbyName: doc, forEveryone: true, targetUserIds: [U('alice')] }); } catch { /* closing */ }
      await new Promise((r) => setTimeout(r, 200));
      for (const s of [host, guest, ...firstTabs, ...lookers]) { try { s.close(); } catch { /* closed */ } }
    }
  });

  // Tidy: end for everyone so nothing rings or lingers.
  try { connor.call('ended', { callId, lobbyName: DOC, forEveryone: true, targetUserIds: [U('alice'), U('frank')] }); } catch { /* closing */ }
  await new Promise((r) => setTimeout(r, 300));
  for (const s of [connor, alice, frank]) { try { s.close(); } catch { /* closed */ } }

  const failed = results.filter((r) => r.status === 'FAIL');
  console.log(`\n${results.filter((r) => r.status === 'PASS').length} pass · ${failed.length} fail · ${results.filter((r) => r.status === 'SKIP').length} skip`
    + `${crossReplica ? '' : ' · ONE replica (cross-replica unproven)'}`);
  if (has('json')) console.log(JSON.stringify({ crossReplica, nodes: { connor: connor.node, alice: alice.node }, results }, null, 2));
  return failed.length === 0 ? 0 : 1;
}

main()
  .then((code) => { for (const pf of forwards) pf.kill(); process.exit(code); })
  .catch((err) => { console.error(err); for (const pf of forwards) pf.kill(); process.exit(1); });
