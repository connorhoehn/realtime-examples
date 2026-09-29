#!/usr/bin/env node
// scripts/dev/chat-call-two-replica-check.mjs
//
// The chat call shelf's DM call with its two people on DIFFERENT gateway
// replicas (CHAT-CALL-SHELF-AUDIT-GOAL.md, C3). Raw sockets, no browser — the
// frames the shelf's browsers send and read (audit A1): `invite` → `accepted`
// → `user-status {inCall}`, in the shape of
// scripts/dev/document-calls-two-replica-check.mjs.
//
//   hank  (caller, rings from the DM header) → replica A
//   carol (callee, accepts)                  → replica B
//
// Steps, each reported PASS / FAIL / SKIP with its latency:
//   1  ring across replicas     hank's `invite` (lobby dm:<carol>:<hank>) reaches carol on B
//   2  accept across replicas   carol's `accepted` reaches hank on A
//   3  roster on both           each side's `user-status {inCall: true}` reaches the other replica
//   4  participant-state        a `participant-state` from each side reaches the other replica
//   5  status on both replicas  `status {lobbyName}` answered on A and on B: the call, active, both people
//   6  quiet wire               10 s docked: neither socket receives a call frame it did not ask for
//                               (no `status` echo, no repeated roster) — A1's ≤ 6 status/min
//   7  drop + rejoin in grace   carol's socket terminated → hank on A gets `user-status left` with
//                               `rejoinGraceMs` (a DM call's "reconnecting"); carol back on B with
//                               `accepted` for the same callId → A sees her in the call, no `ended`
//   8  hard drop on B           carol gone for good → the grace at A, then `ended
//                               {rejoin-grace-expired}` (7 and 8 skip: --fast)
//
// Sockets on different replicas: port-forward each gateway POD, or let the
// script do it:
//
//   node scripts/dev/chat-call-two-replica-check.mjs --port-forward [--fast] [--json]
//   WS_A=ws://localhost:18181 WS_B=ws://localhost:18182 node scripts/dev/chat-call-two-replica-check.mjs
//
// Two gateway replicas under Tilt (restore afterwards):
//   tilt args --port=11350 -- --gateway-replicas=2
//   tilt args --port=11350 --clear
// Never `kubectl scale` (Tilt re-applies the chart and undoes it).
//
// Exit code: 0 when every non-skipped step passed; 1 otherwise. With one
// replica both sockets share a node — the script still runs, and says the
// cross-replica claims are unproven.

import WebSocket from 'ws';
import { spawn, execFileSync } from 'node:child_process';

const flag = (name, fallback) => { const i = process.argv.indexOf(`--${name}`); return i >= 0 ? process.argv[i + 1] : fallback; };
const has = (name) => process.argv.includes(`--${name}`);
const ONLY = (flag('only', '') || '').split(',').filter(Boolean).map(Number);

const ORG = process.env.WORK_GRAPH_ORG || 'dev-org';
const NS = process.env.K8S_NAMESPACE || 'realtime-examples';
const FAST = has('fast');
// Unique people per run: an invite rings EVERY connection of the target, and
// the dev stack's browsers are signed in as dev-hank / dev-carol / ….
const RUN = Date.now().toString(36).slice(-5);
const U = (name) => (flag('users', 'unique') === 'dev' ? `dev-${name}` : `cchk-${RUN}-${name}`);
const REJOIN_GRACE_MS = 30_000;
const SWEEP_SLACK_MS = 30_000;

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
  const ports = [Number(flag('port-a', 18191)), Number(flag('port-b', 18192))];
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
      seen,
      get node() { return node; },
      call: (action, data) => socket.send(JSON.stringify({ service: 'call', action, ...data })),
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
    // The word the validator greps for, only on a real failure.
    console.log(`  ${n}  FAIL  ${name} — ${err.message}`);
  }
}

async function main() {
  if (has('port-forward') || !WS_A) await portForward();
  WS_B = WS_B || WS_A;

  const HANK = U('hank');
  const CAROL = U('carol');
  const hank = await connect(WS_A, HANK);
  const carol = await connect(WS_B, CAROL);
  const crossReplica = hank.node && carol.node && hank.node !== carol.node;
  console.log(`hank@${hank.node ?? '?'} (A)  carol@${carol.node ?? '?'} (B)`);
  if (!crossReplica) console.log('  NOTE  both sockets are on ONE node — cross-replica delivery is not proven by this run');

  const lobbyName = `dm:${[HANK, CAROL].sort().join(':')}`;
  const callId = `call-${Date.now()}-${RUN}`;
  // The callee's own session id (the browser's useVideoCall mints one per side; A1 frames).
  const carolCallId = `call-${Date.now() + 1}-${RUN}c`;

  await step(1, 'ring across replicas (hank A → carol B)', async () => {
    const got = carol.wait(isCall('invite', (d) => d.callId === callId));
    const t0 = performance.now();
    hank.call('invite', { callId, lobbyName, callerId: HANK, callerName: 'Hank Anderson', targetUserIds: [CAROL] });
    const { frame, at } = await got;
    if (frame.data.lobbyName !== lobbyName) throw new Error(`lobbyName ${frame.data.lobbyName}`);
    if (frame.data.callerId !== HANK) throw new Error(`callerId ${frame.data.callerId}`);
    return `invite at B +${Math.round(at - t0)} ms`;
  });

  await step(2, 'accept across replicas (carol B → hank A)', async () => {
    // A person answers after the toast has rung a moment (A1: ~2 s);
    // --fast-accept answers at once.
    if (!has('fast-accept')) await new Promise((r) => setTimeout(r, 1500));
    const got = hank.wait(isCall('accepted', (d) => d.callId === callId && d.callerId === CAROL));
    const t0 = performance.now();
    carol.call('accepted', { callId, callerId: CAROL, targetUserIds: [HANK], lobbyName });
    const { at } = await got;
    return `accepted at A +${Math.round(at - t0)} ms`;
  });

  await step(3, 'roster: user-status {inCall} reaches the other replica both ways', async () => {
    const atA = hank.wait(isCall('user-status', (d) => d.userId === CAROL && d.inCall === true));
    const atB = carol.wait(isCall('user-status', (d) => d.userId === HANK && d.inCall === true));
    const t0 = performance.now();
    hank.call('user-status', { callerId: HANK, userId: HANK, callId, lobbyName, inCall: true });
    carol.call('user-status', { callerId: CAROL, userId: CAROL, callId: carolCallId, lobbyName, inCall: true });
    const [a, b] = await Promise.all([atA, atB]);
    return `carol → A +${Math.round(a.at - t0)} ms · hank → B +${Math.round(b.at - t0)} ms`;
  });

  await step(4, 'participant-state reaches the other replica both ways', async () => {
    const atA = hank.wait(isCall('participant-state', (d) => (d.userId ?? d.callerId) === CAROL || d.displayName === CAROL));
    const atB = carol.wait(isCall('participant-state', (d) => (d.userId ?? d.callerId) === HANK || d.displayName === HANK));
    const t0 = performance.now();
    hank.call('participant-state', { callId, lobbyName, callerId: HANK, userId: HANK, audioOn: true, cameraOn: true, screenSharing: false, status: 'in-call', displayName: HANK });
    carol.call('participant-state', { callId, lobbyName, callerId: CAROL, userId: CAROL, audioOn: false, cameraOn: true, screenSharing: false, status: 'in-call', displayName: CAROL });
    const [a, b] = await Promise.all([atA, atB]);
    if (a.frame.data.audioOn !== false) throw new Error(`carol's audioOn at A = ${a.frame.data.audioOn}`);
    return `carol → A +${Math.round(a.at - t0)} ms (audioOn false) · hank → B +${Math.round(b.at - t0)} ms`;
  });

  await step(5, 'status on each replica: this call, active, both people', async () => {
    const answers = [];
    for (const [side, s] of [['A', hank], ['B', carol]]) {
      const got = s.wait(isCall('active-call', (d) => d.lobbyName === lobbyName));
      s.call('status', { lobbyName });
      const d = (await got).frame.data;
      const people = new Set(d.participantUserIds ?? []);
      answers.push(`${side}: ${d.active ? 'active' : 'inactive'} ${d.callId ?? '-'} · ${people.size} people`);
      if (!d.active) throw new Error(`replica ${side} says no active call; ${answers.join('; ')}`);
      if (![callId, carolCallId].includes(d.callId)) throw new Error(`replica ${side} answered ${d.callId}`);
      if (!people.has(HANK) || !people.has(CAROL)) throw new Error(`replica ${side} roster ${JSON.stringify([...people])}`);
    }
    return answers.join(' · ');
  });

  await step(6, 'quiet wire: 10 s docked, no unsolicited call frames on either replica', async () => {
    const from = performance.now();
    await new Promise((r) => setTimeout(r, 10_000));
    const extra = (s) => s.seen.filter((x) => x.at >= from && x.frame.type === 'call').map((x) => x.frame.action);
    const a = extra(hank); const b = extra(carol);
    if (a.length || b.length) throw new Error(`A got [${a.join(', ')}] · B got [${b.join(', ')}]`);
    return 'A 0 · B 0 call frames';
  });

  // A DM call's drop is announced as `user-status {status: 'left', reason:
  // 'peer-disconnected', rejoinGraceMs}` — "gone, may come back within the
  // grace" (the document-call branch says `reconnecting`); nobody back by the
  // end of the grace → `ended {reason: 'rejoin-grace-expired'}`.
  const graceLeft = (s, who) => s.wait(isCall('user-status', (d) => d.userId === who && d.status === 'left' && d.reason === 'peer-disconnected' && Number(d.rejoinGraceMs) > 0), 15_000);

  let carolNow = carol;
  await step(7, 'drop on B, back on B inside the grace → A sees the grace, then carol again; the call goes on', async () => {
    const t0 = performance.now();
    const dropped = graceLeft(hank, CAROL);
    carolNow.kill();
    const d = await dropped;
    await new Promise((r) => setTimeout(r, 3000));
    carolNow = await connect(WS_B, CAROL);
    const back = hank.wait(isCall('user-status', (x) => x.userId === CAROL && x.inCall === true), 10_000);
    // The shelf's Reconnect: `accepted` for the ORIGINAL callId, then the roster ping (A16).
    carolNow.call('accepted', { callId, callerId: CAROL, targetUserIds: [HANK], lobbyName });
    carolNow.call('user-status', { callerId: CAROL, userId: CAROL, callId, lobbyName, inCall: true });
    const b = await back;
    const endedEarly = await hank.wait(isCall('ended', (x) => x.callId === callId || x.lobbyName === lobbyName), REJOIN_GRACE_MS + 5_000).then(() => true, () => false);
    if (endedEarly) throw new Error('the call ended although carol came back inside the grace');
    const got = carolNow.wait(isCall('active-call', (x) => x.lobbyName === lobbyName));
    carolNow.call('status', { lobbyName });
    const st = (await got).frame.data;
    if (!st.active) throw new Error('B says the call is not active after the rejoin');
    return `left+grace ${d.frame.data.rejoinGraceMs} ms at A +${Math.round(d.at - t0)} ms · back at A +${Math.round(b.at - t0)} ms`
      + ` · no ended ${Math.round((REJOIN_GRACE_MS + 5_000) / 1000)} s later · B status active, ${(st.participantUserIds ?? []).length} people`;
  }, { skip: FAST ? '--fast' : undefined });

  await step(8, "hard drop on B for good → the grace at A, then the DM's 'ended' (rejoin-grace-expired)", async () => {
    const t0 = performance.now();
    const dropped = graceLeft(hank, CAROL);
    const ended = hank.wait(isCall('ended', (x) => x.callId === callId || x.lobbyName === lobbyName), REJOIN_GRACE_MS + SWEEP_SLACK_MS + 20_000);
    carolNow.kill();
    const d = await dropped;
    const e = await ended;
    return `left+grace at A +${Math.round(d.at - t0)} ms · ended +${Math.round(e.at - t0)} ms (reason ${e.frame.data.reason ?? '-'})`;
  }, { skip: FAST ? '--fast' : undefined });

  if (has('debug')) for (const x of hank.seen.filter((y) => y.frame.type === 'call')) console.log('   A<-', JSON.stringify(x.frame).slice(0, 300));
  // Tidy: end the call so nothing rings or lingers.
  try { hank.call('ended', { callId, lobbyName, targetUserIds: [CAROL] }); } catch { /* closing */ }
  await new Promise((r) => setTimeout(r, 300));
  for (const s of [hank, carol, carolNow]) { try { s.close(); } catch { /* closed */ } }

  const failed = results.filter((r) => r.status === 'FAIL');
  console.log(`\n${results.filter((r) => r.status === 'PASS').length} pass · ${failed.length} fail · ${results.filter((r) => r.status === 'SKIP').length} skip`
    + `${crossReplica ? ' · cross-replica' : ' · ONE replica (cross-replica unproven)'}`);
  if (has('json')) console.log(JSON.stringify({ crossReplica, nodes: { hank: hank.node, carol: carol.node }, lobbyName, callId, results }, null, 2));
  return failed.length === 0 && (crossReplica || has('allow-one')) ? 0 : 1;
}

main()
  .then((code) => { for (const pf of forwards) pf.kill(); process.exit(code); })
  .catch((err) => { console.error(err); for (const pf of forwards) pf.kill(); process.exit(1); });
