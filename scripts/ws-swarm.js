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
// Usage:
//   node scripts/ws-swarm.js --url ws://127.0.0.1:18080 \
//     --clients 50 --channels 5 --rate 15 --duration 15 \
//     --mix presence:0.7,cursor:0.3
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
  return opts;
}

function parseMix(raw) {
  // "presence:0.7,cursor:0.3" → { presence: 0.7, cursor: 0.3 }
  const weights = { presence: 0, cursor: 0 };
  for (const part of String(raw).split(',')) {
    const [name, w] = part.split(':');
    if (!(name in weights)) die(`--mix: unknown frame type '${name}' (presence|cursor)`);
    weights[name] = Number(w);
    if (!Number.isFinite(weights[name]) || weights[name] < 0) die(`--mix: bad weight for ${name}`);
  }
  const total = weights.presence + weights.cursor;
  if (total <= 0) die('--mix: weights sum to zero');
  weights.presence /= total;
  weights.cursor /= total;
  return weights;
}

function usage() {
  console.log('ws-swarm: --url <ws://..> --clients N --channels M --rate R --duration S --mix presence:0.7,cursor:0.3');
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
    this.channel = `swarm-ch-${index % opts.channels}`;
    this.userId = `swarm-u${index}`;
    this.ws = null;
    this.timer = null;
    this.seq = 0;
    this.sent = 0;
    this.received = 0;
  }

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
        // Subscribe to both feeds for our channel, then announce presence.
        this.send({ service: 'presence', action: 'subscribe', channel: this.channel });
        this.send({ service: 'cursor', action: 'subscribe', channel: this.channel });
        this.send({
          service: 'presence', action: 'set', status: 'online',
          channels: [this.channel], metadata: { t: Date.now(), seq: 0 },
        });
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
      if (typeof t === 'number') this.stats.pushLatency(now - t);
    } else if (msg.type === 'cursor' && msg.action === 'update' && msg.cursor) {
      this.received++;
      this.stats.receivedByType.cursor++;
      const t = msg.cursor.metadata && msg.cursor.metadata.t;
      if (typeof t === 'number') this.stats.pushLatency(now - t);
    } else if (msg.type === 'error') {
      this.stats.errors++;
    }
    // acks (subscribed / set / pong / connection) intentionally not counted
  }

  startSending() {
    const periodMs = 1000 / this.opts.rate;
    this.timer = setInterval(() => this.tick(), periodMs);
  }

  tick() {
    if (!this.ws || this.ws.readyState !== WebSocket.OPEN) return;
    this.seq++;
    const t = Date.now();
    const pickPresence = Math.random() < this.opts.mixWeights.presence;
    if (pickPresence) {
      this.send({
        service: 'presence', action: 'set',
        status: this.seq % 7 === 0 ? 'away' : 'online',
        channels: [this.channel],
        metadata: { t, seq: this.seq },
      });
    } else {
      this.send({
        service: 'cursor', action: 'update',
        channel: this.channel,
        position: { x: (this.seq * 13) % 1920, y: (this.seq * 7) % 1080 },
        metadata: { t, seq: this.seq },
      });
    }
    this.sent++;
    this.stats.sentByType[pickPresence ? 'presence' : 'cursor']++;
  }

  send(obj) { this.ws.send(JSON.stringify(obj)); }
  stopSending() { if (this.timer) { clearInterval(this.timer); this.timer = null; } }
  close() { this.stopSending(); try { this.ws.close(1000); } catch { /* noop */ } }
}

// ---------------------------------------------------------------------------
// Stats
// ---------------------------------------------------------------------------

const LATENCY_SAMPLE_CAP = 250_000;

class Stats {
  constructor() {
    this.latencies = [];
    this.errors = 0;
    this.sentByType = { presence: 0, cursor: 0 };
    this.receivedByType = { presence: 0, cursor: 0 };
  }

  pushLatency(ms) {
    if (this.latencies.length < LATENCY_SAMPLE_CAP) this.latencies.push(ms);
  }

  percentile(p) {
    if (this.latencies.length === 0) return null;
    const sorted = this._sorted || (this._sorted = [...this.latencies].sort((a, b) => a - b));
    const idx = Math.min(sorted.length - 1, Math.floor((p / 100) * sorted.length));
    return sorted[idx];
  }
}

function mean(arr) { return arr.length ? arr.reduce((a, b) => a + b, 0) / arr.length : 0; }

// ---------------------------------------------------------------------------
// Main
// ---------------------------------------------------------------------------

async function main() {
  const opts = parseArgs(process.argv);
  const stats = new Stats();
  const metricsUrl = metricsUrlFrom(opts.url);

  console.log(`ws-swarm: ${opts.clients} clients × ${opts.channels} channels, ` +
    `${opts.rate} frames/s/client for ${opts.duration}s, mix ` +
    `presence:${opts.mixWeights.presence.toFixed(2)} cursor:${opts.mixWeights.cursor.toFixed(2)}`);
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

  // Drain: coalesce window + delivery.
  await sleep(1000);
  const metricsAfter = parseCoalesceMetrics(await fetchText(metricsUrl));
  clients.forEach((c) => c.close());
  await sleep(200);

  // ---- Summary -------------------------------------------------------------
  const sentTotals = clients.map((c) => c.sent);
  const recvTotals = clients.map((c) => c.received);
  const totalSent = sentTotals.reduce((a, b) => a + b, 0);
  const totalReceived = recvTotals.reduce((a, b) => a + b, 0);
  const groupSize = Math.ceil(opts.clients / opts.channels);

  console.log('\n===== ws-swarm summary =====');
  console.log(`drive window          : ${(driveMs / 1000).toFixed(1)}s`);
  console.log(`frames sent (total)   : ${totalSent}  (presence ${stats.sentByType.presence}, cursor ${stats.sentByType.cursor})`);
  console.log(`frames sent / client  : ${mean(sentTotals).toFixed(1)} mean`);
  console.log(`frames recv (total)   : ${totalReceived}  (presence ${stats.receivedByType.presence}, cursor ${stats.receivedByType.cursor})`);
  console.log(`frames recv / client  : ${mean(recvTotals).toFixed(1)} mean`);
  console.log(`amplification         : ${(totalReceived / Math.max(1, totalSent)).toFixed(2)}x received/sent (theoretical max ~${groupSize - 1}x at group size ${groupSize})`);
  console.log(`delivery latency      : p50 ${fmt(stats.percentile(50))} ms, p95 ${fmt(stats.percentile(95))} ms (${stats.latencies.length} samples)`);
  console.log(`error frames          : ${stats.errors}`);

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

function fmt(v) { return v == null ? 'n/a' : v.toFixed(0); }
function sleep(ms) { return new Promise((r) => setTimeout(r, ms)); }

main().catch((err) => { console.error('ws-swarm failed:', err); process.exit(1); });
