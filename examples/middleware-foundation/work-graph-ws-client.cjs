#!/usr/bin/env node
// A reader of one person's work graph, as the browser is one: snapshot over
// platform-api's HTTP route, then the gateway's WebSocket stream from the
// snapshot's signed cursor. It runs in its own container so it outlives
// gateway and platform-api kills, reconnects with the last cursor it was
// given, and refetches a snapshot on `reset-required`, as useWorkGraph does.
// Every frame it acts on is one JSON line on stdout.
const WebSocket = require('ws');

const PERSON = process.env.WG_PERSON || 'person-c9';
const ORG = process.env.WG_ORG || 'org-c9';
const DAY = process.env.WG_DAY || '2026-10-26';
const TIMEZONE = 'UTC';
const GATEWAY = process.env.WG_GATEWAY || 'ws://gateway:8080/ws';
const PLATFORM = process.env.WG_PLATFORM || 'http://platform-api:3001';
const GENERATION = `c9-${process.pid}`;

// Development identity only: both services decode, not verify, the bearer
// under SKIP_AUTH in this isolated project.
const b64 = (value) => Buffer.from(JSON.stringify(value)).toString('base64url');
const TOKEN = `${b64({ alg: 'none', typ: 'JWT' })}.${b64({ sub: PERSON, orgId: ORG, email: `${PERSON}@c9.local` })}.c9`;

let cursor = null;
let socket = null;
const emit = (event, fields = {}) => console.log(JSON.stringify({ event, at: Date.now(), ...fields }));
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

async function snapshot() {
  for (;;) {
    try {
      const url = `${PLATFORM}/api/work-graph/people/${PERSON}/graph?day=${DAY}&timezone=${TIMEZONE}`;
      const response = await fetch(url, { headers: { authorization: `Bearer ${TOKEN}` }, signal: AbortSignal.timeout(8000) });
      const body = await response.json().catch(() => ({}));
      if (response.ok && typeof body.cursor === 'string') {
        cursor = body.cursor;
        emit('snapshot', { watermark: body.watermark });
        return;
      }
      emit('snapshot-failed', { status: response.status, error: body.error });
    } catch (error) {
      emit('snapshot-failed', { error: String(error.message || error) });
    }
    await sleep(1000);
  }
}

function subscribe() {
  if (socket?.readyState !== WebSocket.OPEN) return;
  socket.send(JSON.stringify({
    service: 'work-graph', action: 'subscribe',
    personId: PERSON, day: DAY, timezone: TIMEZONE, cursor, subscriptionGeneration: GENERATION,
  }));
}

function connect() {
  socket = new WebSocket(GATEWAY, ['bearer-token-v1', TOKEN]);
  socket.on('open', () => { emit('open'); subscribe(); });
  socket.on('message', async (raw) => {
    let frame;
    try { frame = JSON.parse(String(raw)); } catch { return; }
    if (frame.type === 'error' || frame.error) emit('gateway-error', { frame: JSON.stringify(frame).slice(0, 500) });
    if (frame.type !== 'work-graph' || frame.action !== 'stream') return;
    const payload = frame.payload || {};
    if (payload.kind === 'delta') {
      const batch = payload.batch || {};
      cursor = batch.cursor;
      emit('delta', { previousWatermark: batch.previousWatermark, watermark: batch.watermark });
    } else if (payload.kind === 'reset-required') {
      emit('reset-required', { reason: payload.reason });
      await sleep(500);
      await snapshot();
      subscribe();
    } else if (payload.kind === 'invalidate') {
      emit('invalidate', { reason: payload.reason });
      process.exit(3);
    } else {
      emit('stream', { kind: payload.kind });
    }
  });
  socket.on('error', (error) => emit('socket-error', { error: String(error.message || error) }));
  socket.on('close', (code) => {
    emit('close', { code });
    setTimeout(connect, 1000);
  });
}

process.on('SIGTERM', () => process.exit(0));
snapshot().then(connect);
