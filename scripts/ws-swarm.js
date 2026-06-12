#!/usr/bin/env node
// scripts/ws-swarm.js
//
// B4 (WAVE-PLAN-2026-06-10): mini WebSocket swarm for validating the B1
// fan-out coalescer (WSG_COALESCE_FANOUT, commit 789be14) with real numbers.
//
// Spawns N synthetic clients against a gateway URL, spreads them across M
// shared channels, subscribes each to presence + cursor for its channel,
// and drives a configurable mix of presence updates and cursor updates at a
// target per-client rate. Prints frames sent / received, receive-rate
// amplification (received/sent), p50/p95 delivery latency (sender embeds
// metadata.t; same host, same clock), and the gateway_fanout_coalesce_*
// metric deltas scraped from /metrics.
//
// Wire protocol matches the production gateway's {service, action, ...}
// envelope (realtime-modules PresenceService/CursorService):
//   {service:'presence', action:'subscribe'|'set', channel/channels, ...}
//   {service:'cursor',   action:'subscribe'|'update', channel, position, ...}
// Auth: SKIP_AUTH-style identity via ?userId=<id> query param — the same
// dev-bypass path the gateway's auth-middleware honors (auth-middleware.ts:91).
//
// LOSSLESS-CLASS extension (2026-06-11): --mix also accepts `chat` and `crdt`,
// the gateway's two LOSSLESS feeds (every frame must arrive — unlike
// presence/cursor where the next frame supersedes a dropped one). These modes
// add PER-SENDER sequence-integrity accounting (gaps/dupes/reorders counted
// separately), a CRDT convergence check, and an end-of-run chat-history fetch
// that cross-checks the last K messages against what was sent (persistence
// verification — chat is DDB-backed). Wire ground truth + accounting live in
// scripts/ws-swarm-lossless.js.
//
// Usage:
//   node scripts/ws-swarm.js --url ws://127.0.0.1:18080 \
//     --clients 50 --channels 5 --rate 15 --duration 15 \
//     --mix presence:0.7,cursor:0.3
//   node scripts/ws-swarm.js --url ws://127.0.0.1:18080 --mix chat:1
//   node scripts/ws-swarm.js --url ws://127.0.0.1:18080 --mix crdt:1
//   node scripts/ws-swarm.js --url ws://127.0.0.1:18080 --mix chat:0.5,crdt:0.5
//
// Server for local runs: node scripts/ws-swarm-server.js (see that file) —
// or point --url at a real gateway running with SKIP_AUTH=true.
//
// NOTE on expectations: cursor updates are throttled server-side at
// 250ms/client (CURSOR_THROTTLE_INTERVAL_MS) BEFORE sendToChannel, so the
// coalescer mostly acts on presence frames. The coalescer keys by
// (channel, sender, frameType) — a sender only coalesces with itself, so
// per-client presence rate must exceed ~1/(75ms window) ≈ 13/s to see
// absorption.

'use strict';

const { WebSocket } = require('ws');
const http = require('http');
const { SeqTracker, CrdtSender, CrdtConvergence, LatencySeries } = require('./ws-swarm-lossless');

// Frame classes the swarm can drive. presence/cursor are broadcast-shaped
// (lossy by design); chat/crdt are lossless (sequence + persistence verified).
const FRAME_CLASSES = ['presence', 'cursor', 'chat', 'crdt'];

// ---------------------------------------------------------------------------
// CLI
// ---------------------------------------------------------------------------

function parseArgs(argv) {
  const opts = {
    url: 'ws://127.0.0.1:18080',
    clients: 50,
    channels: 5,
    rate: 15,        // frames/sec per client
    duration: 15,    // seconds
    mix: 'presence:0.7,cursor:0.3',
  };
  for (let i = 2; i < argv.length; i++) {
    const arg = argv[i];
    const m = arg.match(/^--([a-z-]+)(?:=(.*))?$/);
    if (!m) continue;
    const key = m[1];
    const val = m[2] !== undefined ? m[2] : argv[++i];
    if (key === 'url' || key === 'mix') opts[key] = val;
    else if (key in opts) opts[key] = Number(val);
    else if (key === 'help') { usage(); process.exit(0); }
  }
  if (!Number.isFinite(opts.clients) || opts.clients < 1 || opts.clients > 100) {
    die('--clients must be 1..100 (laptop-friendly cap)');
  }
  if (!Number.isFinite(opts.duration) || opts.duration < 1 || opts.duration > 60) {
    die('--duration must be 1..60 seconds');
  }
  if (!Number.isFinite(opts.rate) || opts.rate < 1 || opts.rate > 100) {
    die('--rate must be 1..100 frames/sec per client');
  }
  if (!Number.isFinite(opts.channels) || opts.channels < 1) die('--channels must be >= 1');
  opts.mixWeights = parseMix(opts.mix);
  // Short run id for channel-name uniqueness (see SwarmClient constructor).
  opts.runId = Date.now().toString(36).slice(-5);
  return opts;
}

function parseMix(raw) {
  // "presence:0.7,cursor:0.3" or "chat:0.5,crdt:0.5" → normalized weights over
  // all four frame classes (presence|cursor|chat|crdt).
  const weights = { presence: 0, cursor: 0, chat: 0, crdt: 0 };
  for (const part of String(raw).split(',')) {
    const [name, w] = part.split(':');
    if (!(name in weights)) die(`--mix: unknown frame type '${name}' (${FRAME_CLASSES.join('|')})`);
    weights[name] = Number(w);
    if (!Number.isFinite(weights[name]) || weights[name] < 0) die(`--mix: bad weight for ${name}`);
  }
  const total = FRAME_CLASSES.reduce((a, k) => a + weights[k], 0);
  if (total <= 0) die('--mix: weights sum to zero');
  for (const k of FRAME_CLASSES) weights[k] /= total;
  return weights;
}

/** Which frame classes carry non-zero weight (drives subscribe + summary). */
function activeClasses(weights) { return FRAME_CLASSES.filter((k) => weights[k] > 0); }

/** Weighted random pick of one frame class for a single tick. */
function pickClass(weights) {
  let r = Math.random();
  for (const k of FRAME_CLASSES) {
    r -= weights[k];
    if (r < 0) return k;
  }
  return FRAME_CLASSES.find((k) => weights[k] > 0) || 'presence';
}

function usage() {
  console.log('ws-swarm: --url <ws://..> --clients N --channels M --rate R --duration S --mix <class:weight,...>');
  console.log(`  classes: ${FRAME_CLASSES.join(' | ')}   (chat/crdt are the lossless feeds)`);
  console.log('  e.g. --mix presence:0.7,cursor:0.3 | --mix chat:1 | --mix crdt:1 | --mix chat:0.5,crdt:0.5');
}

function die(msg) { console.error(`ws-swarm: ${msg}`); process.exit(1); }

// ---------------------------------------------------------------------------
// Metrics scrape (gateway_fanout_coalesce_* from /metrics)
// ---------------------------------------------------------------------------

function metricsUrlFrom(wsUrl) {
  const u = new URL(wsUrl);
  const proto = u.protocol === 'wss:' ? 'https:' : 'http:';
  return `${proto}//${u.host}/metrics`;
}

function fetchText(url) {
  return new Promise((resolve) => {
    const req = http.get(url, { timeout: 3000 }, (res) => {
      let body = '';
      res.on('data', (c) => { body += c; });
      res.on('end', () => resolve(body));
    });
    req.on('error', () => resolve(null));
    req.on('timeout', () => { req.destroy(); resolve(null); });
  });
}

function parseCoalesceMetrics(text) {
  // Prom exposition lines render as `name{labels} value [timestamp_ms]`
  // (MetricsRegistry appends the scrape timestamp — must NOT be read as
  // the value). Returns { 'name{labels}': value }.
  const out = {};
  if (!text) return out;
  for (const line of text.split('\n')) {
    if (line.startsWith('#') || !line.includes('gateway_fanout_coalesce')) continue;
    // Labels here never contain spaces, so token-split is safe.
    const m = line.trim().match(/^(\S+)\s+(\S+)(?:\s+\d+)?$/);
    if (!m) continue;
    const value = Number(m[2]);
    if (Number.isFinite(value)) out[m[1]] = value;
  }
  return out;
}

// ---------------------------------------------------------------------------
// Swarm client
// ---------------------------------------------------------------------------

class SwarmClient {
  constructor(index, opts, stats) {
    this.index = index;
    this.opts = opts;
    this.stats = stats;
    // Run-unique channel names: chat history persists in DDB across runs, so
    // reusing channel names makes earlier runs' messages read back as
    // "phantom" rows in this run's history verification (observed 2026-06-11).
    this.channel = `swarm-${opts.runId}-ch-${index % opts.channels}`;
    this.userId = `swarm-u${index}`;
    this.ws = null;
    this.timer = null;
    this.seq = 0;
    this.sent = 0;
    this.received = 0;
    // Lossless-class per-client state.
    this.chatJoined = false;
    this.chatSent = 0;       // numbered chat messages this client sent (1..chatSent)
    this.crdt = new CrdtSender(this.userId);
    this.historyVerified = null; // result of the end-of-run history fetch
    // Per-RECEIVER chat sequence tracker — a real dupe is THIS client seeing
    // the same (sender,n) twice. A single shared tracker would false-count the
    // group fan-out (each msg seen by every member) as dupes.
    this.chatSeq = new SeqTracker();
  }

  get classes() { return activeClasses(this.opts.mixWeights); }

  connect() {
    const sep = this.opts.url.includes('?') ? '&' : '?';
    const ws = new WebSocket(`${this.opts.url}${sep}userId=${this.userId}`);
    this.ws = ws;
    return new Promise((resolve, reject) => {
      const to = setTimeout(() => reject(new Error(`client ${this.index}: connect/session timeout`)), 10000);
      // EKS finding #8 (2026-06-11): the gateway silently DROPS frames that
      // arrive before its session bootstrap completes. Locally open≈session so
      // subscribe-at-open works; on a real network open wins the race and the
      // subscribes vanish (scenario A delivered 0/14,846 frames this way).
      // Correct client behavior: wait for {type:'session'} before sending.
      const onSession = (msg) => {
        if (!msg || msg.type !== 'session') return false;
        clearTimeout(to);
        // Subscribe each ACTIVE class to our channel. chat uses the `join`
        // verb (REQUIRED before send; acks chat/joined then auto-pushes
        // history); crdt uses `subscribe` (acks crdt/subscribed [+snapshot]).
        const cls = this.classes;
        if (cls.includes('presence')) {
          this.send({ service: 'presence', action: 'subscribe', channel: this.channel });
          this.send({
            service: 'presence', action: 'set', status: 'online',
            channels: [this.channel], metadata: { t: Date.now(), seq: 0 },
          });
        }
        if (cls.includes('cursor')) {
          this.send({ service: 'cursor', action: 'subscribe', channel: this.channel });
        }
        if (cls.includes('chat')) {
          this.send({ service: 'chat', action: 'join', channel: this.channel });
        }
        if (cls.includes('crdt')) {
          this.send({ service: 'crdt', action: 'subscribe', channel: this.channel });
        }
        resolve();
        return true;
      };
      let sessionSeen = false;
      ws.on('error', (err) => { clearTimeout(to); this.stats.errors++; reject(err); });
      ws.on('message', (raw) => {
        if (!sessionSeen) {
          let msg = null;
          try { msg = JSON.parse(raw.toString()); } catch { /* fall through */ }
          if (onSession(msg)) { sessionSeen = true; return; }
        }
        this.onMessage(raw);
      });
      ws.on('close', () => { this.stopSending(); });
    });
  }

  onMessage(raw) {
    let msg;
    try { msg = JSON.parse(raw.toString()); } catch { return; }
    if (!msg || typeof msg !== 'object') return;
    const now = Date.now();
    if (msg.type === 'presence' && msg.action === 'update') {
      this.received++;
      this.stats.receivedByType.presence++;
      const t = msg.presence && msg.presence.metadata && msg.presence.metadata.t;
      if (typeof t === 'number') this.stats.pushLatency('presence', now - t);
    } else if (msg.type === 'cursor' && msg.action === 'update' && msg.cursor) {
      this.received++;
      this.stats.receivedByType.cursor++;
      const t = msg.cursor.metadata && msg.cursor.metadata.t;
      if (typeof t === 'number') this.stats.pushLatency('cursor', now - t);
    } else if (msg.type === 'chat') {
      this.onChatFrame(msg, now);
    } else if (msg.type === 'crdt' || msg.type === 'crdt:update' || msg.type === 'crdt:snapshot') {
      this.onCrdtFrame(msg, now);
    } else if (msg.type === 'error') {
      this.stats.errors++;
    }
    // acks (subscribed / set / pong / connection / chat:joined / chat:sent /
    // crdt:subscribed) are not counted as delivered frames.
  }

  onChatFrame(msg, now) {
    if (msg.action === 'joined') { this.chatJoined = true; return; }
    if (msg.action === 'sent') return; // sender-only ack
    if (msg.action === 'message' && msg.message) {
      // Live broadcast. message.message is the text "<senderId>#<n>"; the
      // numbered payload {n,senderId,t} rides in message.metadata.
      this.received++;
      this.stats.receivedByType.chat++;
      const m = msg.message;
      const meta = m.metadata || {};
      if (typeof meta.senderId === 'string' && Number.isInteger(meta.n)) {
        this.chatSeq.observe(meta.senderId, meta.n);
      }
      if (typeof meta.t === 'number') this.stats.pushLatency('chat', now - meta.t);
      return;
    }
    if (msg.action === 'history' && Array.isArray(msg.messages)) {
      // Auto-history on join (ignored for accounting) AND the explicit
      // end-of-run fetch. Distinguished by the awaiting-promise flag.
      if (this._historyResolve) {
        this._historyResolve(msg.messages);
        this._historyResolve = null;
      }
    }
  }

  onCrdtFrame(msg, now) {
    if (msg.type === 'crdt' && msg.action === 'subscribed') return;
    if (msg.type === 'crdt:snapshot' && typeof msg.snapshot === 'string') {
      // Snapshot of doc state on (re)subscribe — fold into convergence so a
      // late subscriber still observes ops applied before it joined.
      this.stats.crdtConv.apply(msg.snapshot);
      return;
    }
    if (msg.type === 'crdt:update' && typeof msg.update === 'string') {
      this.received++;
      this.stats.receivedByType.crdt++;
      // Decode + apply the (possibly window-merged) Y.js update; convergence
      // verification reads back the numbered keys at finalize. Frame-level
      // sequence is intentionally NOT tracked here — the DC UpdateCoalescer
      // merges N ops into 1 frame, so a frame:op gap is expected, not loss.
      this.stats.crdtConv.apply(msg.update);
      // Best-effort latency: the relay carries no per-op timestamp (the wire
      // frame is just {type,channel,update}); skip latency for crdt rather
      // than fabricate it. (Convergence + delivered% are the signal here.)
      return;
    }
  }

  startSending() {
    const periodMs = 1000 / this.opts.rate;
    this.timer = setInterval(() => this.tick(), periodMs);
  }

  tick() {
    if (!this.ws || this.ws.readyState !== WebSocket.OPEN) return;
    this.seq++;
    const t = Date.now();
    const cls = pickClass(this.opts.mixWeights);
    if (cls === 'presence') {
      this.send({
        service: 'presence', action: 'set',
        status: this.seq % 7 === 0 ? 'away' : 'online',
        channels: [this.channel],
        metadata: { t, seq: this.seq },
      });
    } else if (cls === 'cursor') {
      this.send({
        service: 'cursor', action: 'update',
        channel: this.channel,
        position: { x: (this.seq * 13) % 1920, y: (this.seq * 7) % 1080 },
        metadata: { t, seq: this.seq },
      });
    } else if (cls === 'chat') {
      // join is REQUIRED before send; if the ack hasn't landed yet, skip this
      // tick rather than eat a "must join the channel" error.
      if (!this.chatJoined) return;
      this.chatSent++;
      this.send({
        service: 'chat', action: 'send',
        channel: this.channel,
        message: `${this.userId}#${this.chatSent}`,
        metadata: { n: this.chatSent, senderId: this.userId, t },
      });
    } else if (cls === 'crdt') {
      const { base64 } = this.crdt.nextUpdate();
      this.send({ service: 'crdt', action: 'update', channel: this.channel, update: base64 });
    }
    this.sent++;
    this.stats.sentByType[cls]++;
  }

  // End-of-run chat-history fetch for persistence verification. Pulls the
  // channel history and checks: every returned message was genuinely sent (no
  // phantoms — verified against the global sent-set in the summary), the
  // returned messages are in non-decreasing timestamp order, and THIS client's
  // single newest message survived (a capped store should always retain the
  // freshest writes). globalSent is the {senderId#n: true} set of everything
  // sent across the swarm.
  async verifyChatHistory(globalSent) {
    if (!this.chatJoined || this.chatSent === 0) {
      this.historyVerified = { returned: 0, phantom: 0, outOfOrder: 0, newestChecked: false, newestPresent: false };
      return;
    }
    const messages = await new Promise((resolve) => {
      this._historyResolve = resolve;
      this._historyTimer = setTimeout(() => { this._historyResolve = null; resolve(null); }, 5000);
      try { this.send({ service: 'chat', action: 'history', channel: this.channel, limit: 500 }); }
      catch { clearTimeout(this._historyTimer); resolve(null); }
    });
    if (this._historyTimer) { clearTimeout(this._historyTimer); this._historyTimer = null; }
    if (!messages) { this.historyVerified = { returned: 0, phantom: 0, outOfOrder: 0, newestChecked: false, newestPresent: false, timedOut: true }; return; }

    // The ChatService history contract returns messages NEWEST-FIRST (verified
    // by probe: n=5,4,3,2,1 descending). Out-of-order = a timestamp HIGHER than
    // its predecessor (a break in the newest→oldest monotonic run).
    let phantom = 0; let outOfOrder = 0; let prevTs = Infinity;
    const present = new Set();
    for (const m of messages) {
      const meta = (m && m.metadata) || {};
      const ts = Date.parse((m && m.timestamp) || '') || 0;
      if (ts > prevTs) outOfOrder++;
      prevTs = ts;
      if (typeof meta.senderId === 'string' && Number.isInteger(meta.n)) {
        const key = `${meta.senderId}#${meta.n}`;
        present.add(key);
        if (!globalSent.has(key)) phantom++; // returned a message nobody sent
      }
    }
    // Newest message this client sent must have survived the LRU cap.
    const newestKey = `${this.userId}#${this.chatSent}`;
    this.historyVerified = {
      returned: messages.length,
      phantom,
      outOfOrder,
      newestChecked: true,
      newestPresent: present.has(newestKey),
    };
  }

  send(obj) { this.ws.send(JSON.stringify(obj)); }
  stopSending() { if (this.timer) { clearInterval(this.timer); this.timer = null; } }
  close() { this.stopSending(); try { this.ws.close(1000); } catch { /* noop */ } }
}

// ---------------------------------------------------------------------------
// Stats
// ---------------------------------------------------------------------------

class Stats {
  constructor() {
    this.errors = 0;
    this.sentByType = { presence: 0, cursor: 0, chat: 0, crdt: 0 };
    this.receivedByType = { presence: 0, cursor: 0, chat: 0, crdt: 0 };
    // Per-class delivery-latency series (crdt left empty — the relay frame
    // carries no per-op timestamp).
    this.latencyByClass = {
      presence: new LatencySeries(), cursor: new LatencySeries(),
      chat: new LatencySeries(), crdt: new LatencySeries(),
    };
    // Lossless correctness accumulators.
    this.chatSeq = new SeqTracker();     // per-sender chat message sequence
    this.crdtConv = new CrdtConvergence(); // converged Y.Doc across relayed updates
  }

  pushLatency(cls, ms) { this.latencyByClass[cls].push(ms); }
  percentile(cls, p) { return this.latencyByClass[cls].percentile(p); }
}

function mean(arr) { return arr.length ? arr.reduce((a, b) => a + b, 0) / arr.length : 0; }

// ---------------------------------------------------------------------------
// Main
// ---------------------------------------------------------------------------

async function main() {
  const opts = parseArgs(process.argv);
  const stats = new Stats();
  const metricsUrl = metricsUrlFrom(opts.url);

  const mixStr = activeClasses(opts.mixWeights)
    .map((k) => `${k}:${opts.mixWeights[k].toFixed(2)}`).join(' ');
  console.log(`ws-swarm: ${opts.clients} clients × ${opts.channels} channels, ` +
    `${opts.rate} frames/s/client for ${opts.duration}s, mix ${mixStr}`);
  console.log(`ws-swarm: target ${opts.url}`);

  const metricsBefore = parseCoalesceMetrics(await fetchText(metricsUrl));

  // Staggered connect — 10 at a time, gentle on the accept queue.
  const clients = [];
  for (let i = 0; i < opts.clients; i++) clients.push(new SwarmClient(i, opts, stats));
  for (let i = 0; i < clients.length; i += 10) {
    await Promise.all(clients.slice(i, i + 10).map((c) => c.connect()));
  }
  console.log(`ws-swarm: ${clients.length} clients connected`);

  // Let subscriptions settle, then drive.
  await sleep(500);
  const startedAt = Date.now();
  clients.forEach((c) => c.startSending());
  await sleep(opts.duration * 1000);
  clients.forEach((c) => c.stopSending());
  const driveMs = Date.now() - startedAt;

  // Drain: coalesce window + delivery (crdt UpdateCoalescer + chat broadcast).
  await sleep(1500);
  const metricsAfter = parseCoalesceMetrics(await fetchText(metricsUrl));

  // Persistence verification (chat only): each client re-fetches history and
  // cross-checks its last K sent messages survived. Done BEFORE close so the
  // sockets are still live.
  const cls = activeClasses(opts.mixWeights);
  if (cls.includes('chat')) {
    // Global set of every (senderId#n) sent — phantom detection cross-checks
    // returned history against this.
    const globalSent = new Set();
    for (const c of clients) {
      for (let n = 1; n <= c.chatSent; n++) globalSent.add(`${c.userId}#${n}`);
    }
    await Promise.all(clients.map((c) => c.verifyChatHistory(globalSent)));
  }

  clients.forEach((c) => c.close());
  await sleep(200);

  // ---- Summary -------------------------------------------------------------
  const sentTotals = clients.map((c) => c.sent);
  const recvTotals = clients.map((c) => c.received);
  const totalSent = sentTotals.reduce((a, b) => a + b, 0);
  const totalReceived = recvTotals.reduce((a, b) => a + b, 0);
  const groupSize = Math.ceil(opts.clients / opts.channels);

  const byType = (m) => activeClasses(opts.mixWeights).map((k) => `${k} ${m[k]}`).join(', ');

  console.log('\n===== ws-swarm summary =====');
  console.log(`drive window          : ${(driveMs / 1000).toFixed(1)}s`);
  console.log(`frames sent (total)   : ${totalSent}  (${byType(stats.sentByType)})`);
  console.log(`frames sent / client  : ${mean(sentTotals).toFixed(1)} mean`);
  console.log(`frames recv (total)   : ${totalReceived}  (${byType(stats.receivedByType)})`);
  console.log(`frames recv / client  : ${mean(recvTotals).toFixed(1)} mean`);
  console.log(`amplification         : ${(totalReceived / Math.max(1, totalSent)).toFixed(2)}x received/sent (theoretical max ~${groupSize - 1}x at group size ${groupSize})`);
  console.log(`error frames          : ${stats.errors}`);

  // Per-class delivery % + latency percentiles.
  console.log('--- per-class ---');
  for (const k of activeClasses(opts.mixWeights)) {
    // Expected fan-out: each frame a sender emits is delivered to every
    // subscriber of the channel (group). chat broadcasts to the WHOLE group
    // INCLUDING the sender (no excludeClientId); presence/cursor/crdt exclude
    // the sender. So expected receivers per sent frame ≈ group (chat) or
    // group-1 (others), summed over all senders. We report delivered% against
    // that model — >100% only if duplication, <100% means drops.
    const fanout = k === 'chat' ? groupSize : Math.max(0, groupSize - 1);
    const expectedRecv = stats.sentByType[k] * fanout;
    const pct = expectedRecv > 0
      ? `${((stats.receivedByType[k] / expectedRecv) * 100).toFixed(1)}%`
      : 'n/a';
    const p50 = fmt(stats.percentile(k, 50));
    const p95 = fmt(stats.percentile(k, 95));
    const nLat = stats.latencyByClass[k].samples.length;
    const latStr = nLat > 0
      ? `lat p50 ${p50} / p95 ${p95} ms (${nLat} samp)`
      : 'lat n/a (no per-op timestamp on wire)';
    // crdt's relayed frames are window-MERGED (N ops → 1 frame), so its recv
    // count is NOT a delivery % — convergence below is the real signal.
    const deliveredStr = k === 'crdt'
      ? `relayed ${stats.receivedByType[k]} merged frames (see convergence — NOT a drop %)`
      : `delivered ~${pct} (×${fanout} fanout)`;
    console.log(`  ${k.padEnd(8)}: sent ${stats.sentByType[k]}, recv ${stats.receivedByType[k]}, ` +
      `${deliveredStr}, ${latStr}`);
  }

  // Lossless-class correctness sections.
  if (cls.includes('chat')) printChatCorrectness(clients, stats);
  if (cls.includes('crdt')) printCrdtCorrectness(clients, stats);

  const series = new Set([...Object.keys(metricsBefore), ...Object.keys(metricsAfter)]);
  const delta = (s) => (metricsAfter[s] ?? 0) - (metricsBefore[s] ?? 0);
  // Histogram _bucket/_sum/_count series are reservoir-capped — counters only.
  const counterSeries = [...series].filter(
    (s) => /coalesce_(flushes|absorbed)_total/.test(s) && delta(s) !== 0,
  );
  if (counterSeries.length > 0) {
    console.log('coalescer metric deltas (gateway_fanout_coalesce_*):');
    counterSeries.sort().forEach((s) => console.log(`  ${s}  +${delta(s)}`));
    const sumFor = (kind, frameType) => counterSeries
      .filter((s) => s.includes(`coalesce_${kind}_total`)
        && (frameType === null || s.includes(`frame_type="${frameType}"`)))
      .reduce((acc, s) => acc + delta(s), 0);
    for (const ft of ['presence', 'cursor', null]) {
      const flushes = sumFor('flushes', ft);
      const absorbed = sumFor('absorbed', ft);
      if (flushes > 0) {
        console.log(`coalesce ratio (${(ft || 'all').padEnd(8)}): ${((absorbed + flushes) / flushes).toFixed(2)} frames in per frame out (${absorbed} absorbed / ${flushes} flushed)`);
      }
    }
  } else {
    console.log('coalescer metric deltas: none (flag off, no /metrics endpoint, or no coalescible traffic)');
  }
  console.log('============================');
  process.exit(0);
}

// ---------------------------------------------------------------------------
// Lossless correctness reporting
// ---------------------------------------------------------------------------

function printChatCorrectness(clients, stats) {
  // Per (channel → senderId → count sent). A receiver should see every message
  // from every sender that shares its channel.
  const channelSenders = new Map(); // channel -> { senderId: count }
  for (const c of clients) {
    if (c.chatSent === 0) continue;
    let m = channelSenders.get(c.channel);
    if (!m) { m = {}; channelSenders.set(c.channel, m); }
    m[c.userId] = c.chatSent;
  }

  // Aggregate each RECEIVER's own per-sender tracker against the senders in its
  // channel. A real gap = a message from a co-channel sender this receiver
  // never saw; a real dupe = this receiver saw (sender,n) twice; a reorder =
  // (sender,n) arrived after a strictly higher n at this receiver.
  let gaps = 0; let dupes = 0; let reorders = 0; let delivered = 0; let expected = 0;
  for (const c of clients) {
    const expectedForChannel = channelSenders.get(c.channel) || {};
    const r = c.chatSeq.finalize(expectedForChannel);
    gaps += r.gaps; dupes += r.dupes; reorders += r.reorders;
    delivered += r.delivered; expected += r.expected;
  }
  const seqVerdict = gaps === 0 && dupes === 0 && reorders === 0 ? 'PASS' : 'FAIL';
  console.log('--- chat correctness (lossless: every message must arrive, in order) ---');
  console.log(`  per-receiver sequence: ${seqVerdict} — gaps ${gaps}, dupes ${dupes}, reorders ${reorders}`);
  console.log(`  (delivered ${delivered}/${expected} (receiver,sender,n) tuples)`);

  // History persistence verification: the store is LRU-capped
  // (maxMessagesPerChannel), so we verify the SHAPE the endpoint must honor —
  // every returned message was genuinely sent (no phantom / corruption), the
  // returned set is in non-decreasing timestamp order, and the single newest
  // message per channel survived. This is correct for a capped store where old
  // messages are expected to age out.
  let totalReturned = 0; let phantom = 0; let outOfOrder = 0; let newestPresent = 0;
  let newestChecked = 0; let timedOut = 0;
  for (const c of clients) {
    const h = c.historyVerified;
    if (!h) continue;
    if (h.timedOut) { timedOut++; continue; }
    totalReturned += h.returned; phantom += h.phantom; outOfOrder += h.outOfOrder;
    if (h.newestChecked) { newestChecked++; if (h.newestPresent) newestPresent++; }
  }
  const histPass = phantom === 0 && outOfOrder === 0 && timedOut === 0 && newestPresent === newestChecked;
  console.log(`  history persistence : ${histPass ? 'PASS' : 'FAIL'} — ${totalReturned} msgs read back, ` +
    `${phantom} phantom, ${outOfOrder} out-of-order, newest-survived ${newestPresent}/${newestChecked}, ${timedOut} fetch-timeouts`);
  console.log('  (store is LRU-capped at maxMessagesPerChannel — older messages aging out is EXPECTED, not loss)');
}

function printCrdtCorrectness(clients, stats) {
  // Expected per-sender op counts = each client's Y.js update counter.
  const sentBySender = {};
  for (const c of clients) if (c.crdt.n > 0) sentBySender[c.userId] = c.crdt.n;
  // Convergence: did every numbered op survive into the merged Y.Doc? This is
  // the real CRDT invariant — robust to the UpdateCoalescer merging N ops into
  // one relayed frame (so frame:op is not 1:1 by design).
  const conv = stats.crdtConv.verify(sentBySender);
  const verdict = conv.missing === 0 && conv.applyErrors === 0
    ? `PASS (${conv.present}/${conv.expected} ops converged)`
    : `FAIL (${conv.missing} missing, ${conv.applyErrors} apply-errors of ${conv.expected})`;
  console.log('--- crdt correctness (lossless: every op must converge) ---');
  console.log(`  convergence         : ${verdict}`);
  console.log(`  converged Y.Map size: ${conv.mapSize} keys (folds all relayed updates + any subscribe snapshot;`);
  console.log(`                        may exceed this run's ${conv.expected} ops if a long-lived server carries`);
  console.log('                        prior-run channel state into the on-subscribe crdt:snapshot)');
  console.log('  note: relayed-frame count < op count is EXPECTED — the DC UpdateCoalescer window-merges ops.');
}

function fmt(v) { return v == null ? 'n/a' : v.toFixed(0); }
function sleep(ms) { return new Promise((r) => setTimeout(r, ms)); }

main().catch((err) => { console.error('ws-swarm failed:', err); process.exit(1); });
