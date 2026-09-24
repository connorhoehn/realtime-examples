#!/usr/bin/env node
// scripts/dev/run-order-check.mjs
//
// NFR #170: does every client see a run's frames in order — started, then
// steps, then completed — and each once, when two gateway replicas share the
// MQ queue? Connects one socket per replica (port-forward each pod so the
// sockets really land on different replicas), subscribes `pipeline:all` (an
// ordinary user gets their own runs' viewer copy), triggers N runs of
// `audit-rollup-probe` over platform HTTP, and reports per socket:
//   * raw arrival order (by the platform's `payload.runSeq`), duplicates;
//   * the order after the frontend's RunEventSequencer (with --sequencer <ts>);
//   * latency of run.started / step.* / run.completed (receive − emittedAt, or
//     delivery − emittedAt after the sequencer;
//     the VM clock may be skewed — compare modes, not absolutes).
//
//   WS_A=ws://localhost:28081 WS_B=ws://localhost:28082 \
//     node scripts/dev/run-order-check.mjs --runs 10 [--label mq-only] \
//     [--sequencer <module exporting RunEventSequencer> [--gap-ms 400]] \
//     [--idle-ms 8000] [--concurrent] [--dump frames.json] [--replay frames.json]
//
// The sequencer replay runs on a virtual clock: a frame is pushed at its
// arrival time and the sequencer's gap timers fire at their virtual deadline,
// so "reorder-added" (delivery − arrival, per frame) is what a browser would
// have added. --dump saves the captured frames; --replay re-runs a capture
// through another sequencer (same traffic, before/after).
//
// Only ever runs `audit-rollup-probe`.

import WebSocket from 'ws';
import { pathToFileURL } from 'node:url';
import path from 'node:path';
import fs from 'node:fs';

const flag = (name, fallback) => { const i = process.argv.indexOf(`--${name}`); return i >= 0 ? process.argv[i + 1] : fallback; };
const SOCKETS = [process.env.WS_A || 'ws://localhost:28081', process.env.WS_B || 'ws://localhost:28082'];
const API = process.env.PLATFORM_API || 'http://localhost:13001';
const ORG = process.env.WORK_GRAPH_ORG || 'dev-org';
const USER = flag('user', 'dev-connor');
const RUNS = Number(flag('runs', '10'));
const LABEL = flag('label', '');
const SEQ = flag('sequencer', null);
const GAP_MS = flag('gap-ms', null);
const DUMP = flag('dump', null);
const REPLAY = flag('replay', null);
// Quiet time before each run, so its first frame is the first after an idle queue.
const IDLE_MS = Number(flag('idle-ms', '0'));
// Trigger all runs at once instead of one after another (load).
const CONCURRENT = process.argv.includes('--concurrent');
const PIPELINE = 'audit-rollup-probe';

function token(sub) {
  const payload = Buffer.from(JSON.stringify({ sub, email: `${sub}@local.dev`, org_id: ORG, exp: 9999999999 })).toString('base64url');
  return `eyJhbGciOiJub25lIn0.${payload}.dev`;
}

function connect(url) {
  return new Promise((resolve, reject) => {
    const socket = new WebSocket(`${url}?userId=${encodeURIComponent(USER)}`, ['bearer-token-v1', token(USER)]);
    const frames = [];
    const api = { url, frames, node: null, send: (f) => socket.send(JSON.stringify(f)), close: () => socket.close() };
    socket.on('message', (raw) => {
      const at = Date.now();
      let f; try { f = JSON.parse(raw.toString()); } catch { return; }
      if (f.type === 'session' && f.status === 'connected') { api.node = f.nodeId ?? f.node ?? null; resolve(api); }
      if (f.type === 'pipeline:event') frames.push({ at, f });
    });
    socket.on('error', reject);
  });
}

const pct = (xs, q) => { if (!xs.length) return null; const s = [...xs].sort((a, b) => a - b); return s[Math.min(s.length - 1, Math.max(0, Math.ceil(q * s.length) - 1))]; };
const kindOf = (t) => t === 'pipeline.run.started' ? 'started' : /^pipeline\.run\.(completed|failed|cancelled)$/.test(t) ? 'terminal' : t.startsWith('pipeline.step.') ? 'step' : null;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function main() {
  const Seq = SEQ ? (await import(pathToFileURL(path.resolve(SEQ)).href)).RunEventSequencer : null;
  let clients; const runIds = [];
  if (REPLAY) {
    const saved = JSON.parse(fs.readFileSync(REPLAY, 'utf8'));
    clients = saved.clients; runIds.push(...saved.runIds);
  } else {
  clients = await Promise.all(SOCKETS.map(connect));
  for (const c of clients) c.send({ service: 'pipeline', action: 'subscribe', channel: 'pipeline:all' });
  await sleep(500);
  console.log(`${LABEL} sockets: ${clients.map((c) => `${c.url} node=${c.node}`).join(' · ')}`);

  const trigger = async () => {
    const res = await fetch(`${API}/api/pipelines/${PIPELINE}/runs`, {
      method: 'POST', headers: { 'content-type': 'application/json', authorization: `Bearer ${token(USER)}` },
      body: JSON.stringify({ triggerPayload: { source: 'nfr-170-order-check' } }),
    });
    const body = await res.json().catch(() => ({}));
    if (!res.ok || !body.runId) throw new Error(`trigger ${res.status} ${JSON.stringify(body).slice(0, 200)}`);
    runIds.push(body.runId);
    return body.runId;
  };
  if (CONCURRENT) {
    // NFR #197: all N runs at once (load), then wait for every terminal.
    const ids = await Promise.all(Array.from({ length: RUNS }, trigger));
    const deadline = Date.now() + 60_000;
    while (Date.now() < deadline && !clients.every((c) => ids.every((id) => c.frames.some(({ f }) => f.payload?.runId === id && kindOf(f.eventType) === 'terminal')))) await sleep(50);
  }
  for (let i = 0; i < (CONCURRENT ? 0 : RUNS); i += 1) {
    if (IDLE_MS) await sleep(IDLE_MS);
    const res = await fetch(`${API}/api/pipelines/${PIPELINE}/runs`, {
      method: 'POST', headers: { 'content-type': 'application/json', authorization: `Bearer ${token(USER)}` },
      body: JSON.stringify({ triggerPayload: { source: 'nfr-170-order-check' } }),
    });
    const body = await res.json().catch(() => ({}));
    if (!res.ok || !body.runId) throw new Error(`trigger ${res.status} ${JSON.stringify(body).slice(0, 200)}`);
    runIds.push(body.runId);
    const deadline = Date.now() + 20_000;
    while (Date.now() < deadline && !clients.every((c) => c.frames.some(({ f }) => f.payload?.runId === body.runId && kindOf(f.eventType) === 'terminal'))) await sleep(50);
    await sleep(300);
  }
  await sleep(1000);
  for (const c of clients) c.close();
  if (DUMP) fs.writeFileSync(DUMP, JSON.stringify({ runIds, clients: clients.map((c) => ({ url: c.url, node: c.node, frames: c.frames })) }));
  }
  const added = []; let synthesized = 0; let timedOut = 0; let lateFrames = 0;

  const lat = { started: [], step: [], terminal: [] };
  let bad = 0; let dups = 0; let missingSeq = 0; let rawOut = 0; let gaps = 0; const gapKinds = {};
  for (const c of clients) {
    for (const runId of runIds) {
      const mine = c.frames.filter(({ f }) => f.payload?.runId === runId && kindOf(f.eventType));
      const ids = mine.map(({ f }) => f.eventId).filter(Boolean);
      dups += ids.length - new Set(ids).size;
      missingSeq += mine.filter(({ f }) => typeof f.payload?.runSeq !== 'number').length;
      if (!Seq) for (const { at, f } of mine) if (typeof f.emittedAt === 'number') lat[kindOf(f.eventType)].push(at - f.emittedAt);
      const raw = mine.map(({ f }) => f.payload?.runSeq);
      // A number never heard: the frame did not reach this socket at all.
      const numbered = c.frames.map(({ f }) => f).filter((f) => f.payload?.runId === runId && typeof f.payload?.runSeq === 'number');
      const heard = new Set(numbered.map((f) => f.payload.runSeq)); const top = Math.max(0, ...heard);
      for (let n = 1; n <= top; n += 1) if (!heard.has(n)) gaps += 1;
      const other = clients.flatMap((o) => o.frames).filter(({ f }) => f.payload?.runId === runId && typeof f.payload?.runSeq === 'number' && !heard.has(f.payload.runSeq));
      for (const { f } of other) gapKinds[f.eventType] = (gapKinds[f.eventType] ?? 0) + 1;
      const rawInOrder = raw.every((n, i) => i === 0 || n > raw[i - 1]);
      if (!rawInOrder) rawOut += 1;
      let seen = mine.map(({ f }) => f);
      if (Seq) {
        // Replay at arrival times: a frame is delivered when the push that
        // releases it happens (a gap timeout would add gapMs; counted apart).
        const out = []; let now = 0; const timers = [];
        const fire = (until) => { for (;;) { const d = timers.filter((t) => t.live && t.at <= until).sort((a, b) => a.at - b.at)[0]; if (!d) break; now = d.at; d.live = false; d.fn(); } now = until; };
        const s = new Seq({
          deliver: (x) => out.push({ x, at: now }),
          ...(GAP_MS ? { gapMs: Number(GAP_MS) } : {}),
          now: () => now,
          setTimer: (fn, ms) => { const t = { at: now + ms, fn, live: true }; timers.push(t); return t; },
          clearTimer: (t) => { t.live = false; },
        });
        // Every frame of the run goes through, as in the browser, not only the counted kinds.
        const arrivals = new Map();
        for (const { at, f } of c.frames.filter(({ f }) => f.payload?.runId === runId)) { fire(at); arrivals.set(f, at); s.push(f); }
        fire(now + 5000); s.flushAll();
        for (const { x, at } of out) if (arrivals.has(x)) added.push(at - arrivals.get(x));
        synthesized += s.synthesized ?? 0; timedOut += s.gapsTimedOut ?? 0; lateFrames += s.late ?? 0;
        // A synthesized start stands in for the real one; the real one, if it
        // lands later, is a late re-delivery the reducer merges.
        const counted = out.filter(({ x }) => kindOf(x.eventType) && arrivals.has(x));
        for (const { x, at } of counted) if (typeof x.emittedAt === 'number') lat[kindOf(x.eventType)].push(at - x.emittedAt);
        seen = counted.map(({ x }) => x);
        const firstOut = out.find(({ x }) => kindOf(x.eventType));
        if (firstOut && !arrivals.has(firstOut.x) && kindOf(firstOut.x.eventType) === 'started') seen = [firstOut.x, ...seen.filter((x) => kindOf(x.eventType) !== 'started')];
      }
      const kinds = seen.map((f) => kindOf(f.eventType));
      const ok = kinds[0] === 'started' && kinds.at(-1) === 'terminal' && kinds.filter((k) => k === 'started').length === 1 && kinds.filter((k) => k === 'terminal').length === 1
        && seen.every((f, i) => i === 0 || f.payload.runSeq > seen[i - 1].payload.runSeq);
      if (!ok) { bad += 1; console.log(`  ${c.node} ${runId.slice(0, 8)} OUT OF ORDER raw=[${raw.join(',')}] kinds=${kinds.join(',')}`); }
    }
  }
  const fmt = (xs) => `p50 ${pct(xs, 0.5)} / p95 ${pct(xs, 0.95)} ms (n=${xs.length})`;
  console.log(`${LABEL} runs=${runIds.length} clients=${clients.length} ${Seq ? 'after sequencer' : 'raw'}: ${bad} client-runs out of order; raw arrival out of order in ${rawOut}; duplicates ${dups}; frames without runSeq ${missingSeq}; numbers never heard ${gaps} ${JSON.stringify(gapKinds)}`);
  console.log(`${LABEL} latency run.started ${fmt(lat.started)} · step ${fmt(lat.step)} · run terminal ${fmt(lat.terminal)}`);
  if (Seq) console.log(`${LABEL} reorder-added (delivery − arrival, every frame) ${fmt(added)} max ${Math.max(0, ...added)} ms · held>0 ${added.filter((x) => x > 0).length} · timed out ${timedOut} · synthesized starts ${synthesized} · late ${lateFrames}`);
}

main().catch((e) => { console.error(e); process.exit(1); });
