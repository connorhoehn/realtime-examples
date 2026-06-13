#!/usr/bin/env node
// scripts/ws-slow-reader-swarm.js
//
// EKS finding #17/#18 — PROVE egress shedding (WSG_EGRESS_SHEDDING) actually
// FIRES against a live gateway, with real numbers.
//
// Background: shedding shipped + unit-tested (test/message-router-egress-
// shedding.test.js) but NEVER fired in the field. The unit test stubs
// ws.bufferedAmount; in production, at raw send rate, a real per-socket
// bufferedAmount never crossed the 256 KiB watermark before pods died — so the
// wsg_frames_shed_total counter stayed flat. This swarm closes that gap: it
// manufactures the exact condition shedding exists for — a SLOW CONSUMER whose
// server-side send buffer backs up past the watermark — and measures the shed
// counter going non-zero while fast readers on the same channel stay whole.
//
// HOW A SLOW READER FORCES SERVER-SIDE BUFFER GROWTH
// --------------------------------------------------
// A WebSocket client's `ws` lib continuously reads from the underlying TCP
// socket. If the client stops reading, the kernel's receive buffer fills, the
// TCP receive window closes, and back-pressure propagates to the SERVER: the
// server's per-socket send buffer (ws.bufferedAmount) climbs because the OS
// can't hand it more window to write into. Crossing the watermark there is what
// trips the gateway's shed gate.
//
// To stop a client reading we PAUSE the underlying net.Socket
// (ws._socket.pause()). That halts the read side at the kernel boundary — the
// most faithful way to back up a real server send buffer (vs. just sleeping in
// the message handler, which `ws` would still drain into its own JS-side
// buffer). SLOW readers pause immediately after subscribing and never resume
// (or resume in slow, capped bursts); FAST readers read at line rate.
//
// A few high-rate SENDERS drive presence/cursor updates fast enough to fill the
// slow readers' server-side buffers within the run window.
//
// WIRE PROTOCOL / AUTH: identical to scripts/ws-swarm.js — {service,action,...}
// envelopes, session-gated connect (wait for {type:'session'} before
// subscribing), SKIP_AUTH identity via ?userId=. Follows ws-swarm.js conventions.
//
// METRICS: continuous scrape of GET /metrics every ~1.5s for
// wsg_frames_shed_total{frame_type=presence|cursor} (NOT one-shot) — this is
// also the finding-#17 measurement: a live timeseries of the shed counter so
// you can SEE it move, not just a before/after delta.
//
// EXPECTED / ASSERTED OUTCOME:
//   - wsg_frames_shed_total goes NON-ZERO
//   - SLOW readers receive materially FEWER presence/cursor frames (shed)
//   - FAST readers keep ~full delivery
// Exits non-zero if shedding did not fire (so it doubles as a CI/EKS gate).
//
// USAGE
// -----
//   Local in-process harness (boots gateway core, no Redis/DDB, ~6s):
//     WSG_EGRESS_SHEDDING=true node scripts/ws-swarm-server.js &
//     node scripts/ws-slow-reader-swarm.js --url ws://127.0.0.1:18080
//
//   Against an EKS cell (port-forward or in-cluster):
//     # the gateway pods must run with WSG_EGRESS_SHEDDING=true
//     kubectl -n <ns> port-forward svc/<gateway-svc> 8080:8080
//     node scripts/ws-slow-reader-swarm.js --url ws://127.0.0.1:8080 \
//       --slow 8 --fast 4 --senders 4 --rate 80 --duration 30
//
//   Knobs:
//     --url       gateway ws url               (default ws://127.0.0.1:18080)
//     --slow      # slow-reader clients        (default 6)
//     --fast      # fast-reader clients        (default 4)
//     --senders   # high-rate sender clients   (default 3)
//     --channels  # shared hot channels        (default 1)
//     --rate      frames/s per sender          (default 60)
//     --duration  drive seconds                (default 20)
//     --mix       presence:cursor weight       (default presence:0.7,cursor:0.3)
//     --watermark expected server watermark B  (default 262144, for reporting)
//     --slow-drip bytes/s a slow reader drains (default 0 = never reads)

'use strict';

const { WebSocket } = require('ws');
const http = require('http');

const FRAME_CLASSES = ['presence', 'cursor'];

// ---------------------------------------------------------------------------
// CLI
// ---------------------------------------------------------------------------

function parseArgs(argv) {
  const opts = {
    url: 'ws://127.0.0.1:18080',
    slow: 6,
    fast: 4,
    senders: 3,
    channels: 1,
    rate: 60,
    duration: 20,
    mix: 'presence:0.7,cursor:0.3',
    watermark: 262144,
    'slow-drip': 0,
  };
  for (let i = 2; i < argv.length; i++) {
    const m = argv[i].match(/^--([a-z-]+)(?:=(.*))?$/);
    if (!m) continue;
    const key = m[1];
    const val = m[2] !== undefined ? m[2] : argv[++i];
    if (key === 'help') { usage(); process.exit(0); }
    if (key === 'url' || key === 'mix') opts[key] = val;
    else if (key in opts) opts[key] = Number(val);
  }
  if (opts.slow < 1) die('--slow must be >= 1 (the whole point is a slow cohort)');
  if (opts.senders < 1) die('--senders must be >= 1');
  if (!Number.isFinite(opts.duration) || opts.duration < 1 || opts.duration > 120) {
    die('--duration must be 1..120s');
  }
  if (!Number.isFinite(opts.rate) || opts.rate < 1 || opts.rate > 500) die('--rate must be 1..500');
  opts.mixWeights = parseMix(opts.mix);
  opts.runId = Date.now().toString(36).slice(-5);
  return opts;
}

function parseMix(raw) {
  const weights = { presence: 0, cursor: 0 };
  for (const part of String(raw).split(',')) {
    const [name, w] = part.split(':');
    if (!(name in weights)) die(`--mix: unknown frame type '${name}' (presence|cursor)`);
    weights[name] = Number(w);
  }
  const total = weights.presence + weights.cursor;
  if (total <= 0) die('--mix: weights sum to zero');
  weights.presence /= total; weights.cursor /= total;
  return weights;
}

function pickClass(weights) {
  return Math.random() < weights.presence ? 'presence' : 'cursor';
}

function usage() {
  console.log('ws-slow-reader-swarm: --url <ws://..> --slow N --fast N --senders N ' +
    '--channels M --rate R --duration S --mix presence:0.7,cursor:0.3 [--slow-drip BYTES/s]');
}
function die(msg) { console.error(`ws-slow-reader-swarm: ${msg}`); process.exit(1); }

// ---------------------------------------------------------------------------
// /metrics scrape (wsg_frames_shed_total) — continuous timeseries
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

// Sum wsg_frames_shed_total across label sets, per frame_type. Returns
// { presence, cursor, total }.
function parseShedMetrics(text) {
  const out = { presence: 0, cursor: 0, total: 0 };
  if (!text) return out;
  for (const line of text.split('\n')) {
    if (line.startsWith('#') || !line.startsWith('wsg_frames_shed_total')) continue;
    // `name{labels} value [timestamp_ms]` — value is the token after `}`.
    const m = line.trim().match(/\}\s+(\S+)(?:\s+\d+)?$/);
    if (!m) continue;
    const v = Number(m[1]);
    if (!Number.isFinite(v)) continue;
    out.total += v;
    if (line.includes('frame_type="presence"')) out.presence += v;
    else if (line.includes('frame_type="cursor"')) out.cursor += v;
  }
  return out;
}

// ---------------------------------------------------------------------------
// Clients
// ---------------------------------------------------------------------------

// Base reader: connects, session-gates, subscribes presence+cursor to its
// channel. Counts presence/cursor frames it actually receives.
class ReaderClient {
  constructor(index, channel, role, opts, stats) {
    this.index = index;
    this.channel = channel;
    this.role = role; // 'slow' | 'fast'
    this.opts = opts;
    this.stats = stats;
    this.userId = `${role}-r${index}`;
    this.ws = null;
    this.recv = { presence: 0, cursor: 0 };
    this._paused = false;
    this._dripTimer = null;
  }

  connect() {
    const sep = this.opts.url.includes('?') ? '&' : '?';
    const ws = new WebSocket(`${this.opts.url}${sep}userId=${this.userId}`);
    this.ws = ws;
    return new Promise((resolve, reject) => {
      const to = setTimeout(() => reject(new Error(`${this.userId}: connect/session timeout`)), 10000);
      let sessionSeen = false;
      ws.on('error', (err) => { clearTimeout(to); this.stats.errors++; reject(err); });
      ws.on('open', () => { /* wait for {type:'session'} before subscribing */ });
      ws.on('message', (raw) => {
        if (!sessionSeen) {
          let msg = null;
          try { msg = JSON.parse(raw.toString()); } catch { /* noop */ }
          if (msg && msg.type === 'session') {
            sessionSeen = true;
            clearTimeout(to);
            this.subscribe();
            // Slow readers stop reading shortly after subscribing so the
            // server-side send buffer backs up. We delay the pause briefly so
            // the subscribe acks are consumed first (otherwise a paused socket
            // can stall the handshake on some stacks).
            if (this.role === 'slow') setTimeout(() => this.goSlow(), 250);
            resolve();
            return;
          }
        }
        this.onMessage(raw);
      });
      ws.on('close', () => { if (this._dripTimer) clearInterval(this._dripTimer); });
    });
  }

  subscribe() {
    this.send({ service: 'presence', action: 'subscribe', channel: this.channel });
    this.send({
      service: 'presence', action: 'set', status: 'online',
      channels: [this.channel], metadata: { t: Date.now(), seq: 0 },
    });
    this.send({ service: 'cursor', action: 'subscribe', channel: this.channel });
  }

  // SLOW MECHANISM: pause the underlying net.Socket so the kernel receive
  // buffer fills, the TCP window closes, and the server's per-socket
  // bufferedAmount climbs past the watermark → server sheds for THIS client.
  // With --slow-drip we resume in small capped bursts to model a consumer
  // limping along below line rate (still backs up, just slower).
  goSlow() {
    if (!this.ws || !this.ws._socket) return;
    this.ws._socket.pause();
    this._paused = true;
    this.stats.slowPaused++;
    const drip = this.opts['slow-drip'];
    if (drip > 0) {
      // Resume for one event-loop turn ~ once/sec to read ~`drip` bytes worth,
      // then pause again. Coarse but enough to model a sub-line-rate consumer.
      this._dripTimer = setInterval(() => {
        if (!this.ws || this.ws.readyState !== WebSocket.OPEN) return;
        this.ws._socket.resume();
        setImmediate(() => { try { this.ws._socket.pause(); } catch { /* noop */ } });
      }, 1000);
    }
  }

  onMessage(raw) {
    let msg;
    try { msg = JSON.parse(raw.toString()); } catch { return; }
    if (!msg || typeof msg !== 'object') return;
    if (msg.type === 'presence' && msg.action === 'update') { this.recv.presence++; }
    else if (msg.type === 'cursor' && msg.action === 'update') { this.recv.cursor++; }
    else if (msg.type === 'error') { this.stats.errors++; }
  }

  send(obj) { try { this.ws.send(JSON.stringify(obj)); } catch { /* noop */ } }

  // Fully drain anything stuck on a slow socket so close() can complete, then
  // close. Without resuming, a paused socket can hold the close handshake.
  close() {
    if (this._dripTimer) { clearInterval(this._dripTimer); this._dripTimer = null; }
    try { if (this.ws && this.ws._socket) this.ws._socket.resume(); } catch { /* noop */ }
    try { this.ws.close(1000); } catch { /* noop */ }
  }
}

// High-rate sender: drives presence/cursor updates on its channel.
class SenderClient {
  constructor(index, channel, opts, stats) {
    this.index = index;
    this.channel = channel;
    this.opts = opts;
    this.stats = stats;
    this.userId = `sender-s${index}`;
    this.ws = null;
    this.timer = null;
    this.seq = 0;
    this.sent = { presence: 0, cursor: 0 };
  }

  connect() {
    const sep = this.opts.url.includes('?') ? '&' : '?';
    const ws = new WebSocket(`${this.opts.url}${sep}userId=${this.userId}`);
    this.ws = ws;
    return new Promise((resolve, reject) => {
      const to = setTimeout(() => reject(new Error(`${this.userId}: connect/session timeout`)), 10000);
      let sessionSeen = false;
      ws.on('error', (err) => { clearTimeout(to); this.stats.errors++; reject(err); });
      ws.on('message', (raw) => {
        if (sessionSeen) return; // senders ignore inbound frames
        let msg = null;
        try { msg = JSON.parse(raw.toString()); } catch { /* noop */ }
        if (msg && msg.type === 'session') {
          sessionSeen = true;
          clearTimeout(to);
          // Subscribe presence/cursor so the channel membership includes the
          // sender (broadcast excludes the sender itself, fine).
          this.send({ service: 'presence', action: 'subscribe', channel: this.channel });
          this.send({ service: 'cursor', action: 'subscribe', channel: this.channel });
          resolve();
        }
      });
    });
  }

  startSending() {
    const periodMs = 1000 / this.opts.rate;
    this.timer = setInterval(() => this.tick(), periodMs);
  }

  tick() {
    if (!this.ws || this.ws.readyState !== WebSocket.OPEN) return;
    this.seq++;
    const t = Date.now();
    // Pad the payload so each frame is sizable (~4 KiB) — this is what lets a
    // backed-up server send buffer cross the 256 KiB watermark within the run.
    const pad = 'x'.repeat(4000);
    const cls = pickClass(this.opts.mixWeights);
    if (cls === 'presence') {
      this.send({
        service: 'presence', action: 'set',
        status: this.seq % 7 === 0 ? 'away' : 'online',
        channels: [this.channel],
        metadata: { t, seq: this.seq, pad },
      });
    } else {
      this.send({
        service: 'cursor', action: 'update',
        channel: this.channel,
        position: { x: (this.seq * 13) % 1920, y: (this.seq * 7) % 1080 },
        metadata: { t, seq: this.seq, pad },
      });
    }
    this.sent[cls]++;
  }

  send(obj) { try { this.ws.send(JSON.stringify(obj)); } catch { /* noop */ } }
  stopSending() { if (this.timer) { clearInterval(this.timer); this.timer = null; } }
  close() { this.stopSending(); try { this.ws.close(1000); } catch { /* noop */ } }
}

class Stats {
  constructor() { this.errors = 0; this.slowPaused = 0; this.shedSeries = []; }
}

function mean(arr) { return arr.length ? arr.reduce((a, b) => a + b, 0) / arr.length : 0; }
function sleep(ms) { return new Promise((r) => setTimeout(r, ms)); }

// ---------------------------------------------------------------------------
// Main
// ---------------------------------------------------------------------------

async function main() {
  const opts = parseArgs(process.argv);
  const stats = new Stats();
  const metricsUrl = metricsUrlFrom(opts.url);

  console.log(`ws-slow-reader-swarm: ${opts.slow} slow + ${opts.fast} fast readers, ` +
    `${opts.senders} senders × ${opts.channels} channel(s), ${opts.rate} f/s/sender for ${opts.duration}s`);
  console.log(`ws-slow-reader-swarm: target ${opts.url}  (watermark assumed ${opts.watermark} B)`);
  if (opts['slow-drip'] > 0) console.log(`ws-slow-reader-swarm: slow readers drip ~${opts['slow-drip']} B/s`);

  const chan = (i) => `slowswarm-${opts.runId}-ch-${i % opts.channels}`;

  // Build cohorts.
  const slowReaders = [];
  const fastReaders = [];
  const senders = [];
  for (let i = 0; i < opts.slow; i++) slowReaders.push(new ReaderClient(i, chan(i), 'slow', opts, stats));
  for (let i = 0; i < opts.fast; i++) fastReaders.push(new ReaderClient(i, chan(i), 'fast', opts, stats));
  for (let i = 0; i < opts.senders; i++) senders.push(new SenderClient(i, chan(i), opts, stats));

  // Connect readers first (so they're subscribed before senders drive), then
  // senders. Staggered, gentle on the accept queue.
  const allReaders = [...slowReaders, ...fastReaders];
  for (let i = 0; i < allReaders.length; i += 10) {
    await Promise.all(allReaders.slice(i, i + 10).map((c) => c.connect()));
  }
  await Promise.all(senders.map((c) => c.connect()));
  console.log(`ws-slow-reader-swarm: ${allReaders.length} readers + ${senders.length} senders connected`);

  // Let subscriptions + the slow-pause settle.
  await sleep(800);

  const shedBefore = parseShedMetrics(await fetchText(metricsUrl));
  console.log(`ws-slow-reader-swarm: baseline wsg_frames_shed_total = ${shedBefore.total} ` +
    `(presence ${shedBefore.presence}, cursor ${shedBefore.cursor})`);

  // Continuous /metrics scrape — sample every 1.5s while driving (NOT one-shot).
  let scrapeStop = false;
  const scrapeLoop = (async () => {
    while (!scrapeStop) {
      const s = parseShedMetrics(await fetchText(metricsUrl));
      stats.shedSeries.push({ t: Date.now(), ...s });
      await sleep(1500);
    }
  })();

  console.log('ws-slow-reader-swarm: driving...');
  const startedAt = Date.now();
  senders.forEach((c) => c.startSending());
  await sleep(opts.duration * 1000);
  senders.forEach((c) => c.stopSending());
  const driveMs = Date.now() - startedAt;

  // Drain window — let the last in-flight frames settle, take a final sample.
  await sleep(2000);
  scrapeStop = true;
  await scrapeLoop;
  const shedAfter = parseShedMetrics(await fetchText(metricsUrl));

  // Close everything.
  [...allReaders, ...senders].forEach((c) => c.close());
  await sleep(300);

  // ---- Summary -------------------------------------------------------------
  const sumSent = senders.reduce((a, s) => a + s.sent.presence + s.sent.cursor, 0);
  const slowRecv = slowReaders.map((r) => r.recv.presence + r.recv.cursor);
  const fastRecv = fastReaders.map((r) => r.recv.presence + r.recv.cursor);
  const slowMean = mean(slowRecv);
  const fastMean = mean(fastRecv);
  const shedDeltaP = shedAfter.presence - shedBefore.presence;
  const shedDeltaC = shedAfter.cursor - shedBefore.cursor;
  const shedDelta = shedAfter.total - shedBefore.total;

  console.log('\n===== ws-slow-reader-swarm summary =====');
  console.log(`drive window           : ${(driveMs / 1000).toFixed(1)}s`);
  console.log(`frames sent (senders)  : ${sumSent}  (presence ${senders.reduce((a, s) => a + s.sent.presence, 0)}, cursor ${senders.reduce((a, s) => a + s.sent.cursor, 0)})`);
  console.log(`SLOW cohort (${slowReaders.length})        : recv mean ${slowMean.toFixed(1)} frames/client  [${slowRecv.join(', ')}]`);
  console.log(`FAST cohort (${fastReaders.length})        : recv mean ${fastMean.toFixed(1)} frames/client  [${fastRecv.join(', ')}]`);
  console.log(`slow readers paused    : ${stats.slowPaused}/${slowReaders.length} (receive side halted at kernel)`);
  console.log(`error frames           : ${stats.errors}`);

  // Shed-counter timeseries (the finding-#17 measurement: SEE it move).
  console.log('--- wsg_frames_shed_total timeseries (Δ from baseline, every ~1.5s) ---');
  for (const s of stats.shedSeries) {
    const dt = ((s.t - startedAt) / 1000).toFixed(1);
    console.log(`  t+${dt.padStart(5)}s  total +${s.total - shedBefore.total}  (presence +${s.presence - shedBefore.presence}, cursor +${s.cursor - shedBefore.cursor})`);
  }
  console.log(`shed counter delta     : +${shedDelta}  (presence +${shedDeltaP}, cursor +${shedDeltaC})`);

  // ---- Verdict -------------------------------------------------------------
  // Shedding PROVEN iff: counter went non-zero AND slow cohort received
  // materially fewer frames than the fast cohort (the shed is per-client).
  const counterFired = shedDelta > 0;
  const slowShedRelative = fastMean > 0 ? slowMean < fastMean * 0.9 : slowMean < sumSent * 0.9;
  const proven = counterFired && (slowShedRelative || fastReaders.length === 0);

  console.log('--- verdict ---');
  console.log(`  shed counter non-zero        : ${counterFired ? 'YES' : 'NO'} (+${shedDelta})`);
  console.log(`  slow cohort shed vs fast     : ${slowShedRelative ? 'YES' : 'NO'} (slow ${slowMean.toFixed(1)} < fast ${fastMean.toFixed(1)})`);
  console.log(`  EGRESS SHEDDING PROVEN       : ${proven ? 'YES ✅' : 'NO ❌'}`);
  if (!proven) {
    console.log('  (if NO: ensure the gateway runs with WSG_EGRESS_SHEDDING=true,');
    console.log('   raise --rate / --senders / --duration, or lower the watermark via');
    console.log('   WSG_EGRESS_SHED_WATERMARK_BYTES on the gateway to back up faster.)');
  }
  console.log('========================================');
  process.exit(proven ? 0 : 1);
}

main().catch((err) => { console.error('ws-slow-reader-swarm failed:', err); process.exit(1); });
