#!/usr/bin/env node
// scripts/ws-swarm-server.js
//
// B4 (WAVE-PLAN-2026-06-10): in-process gateway-core boot harness for the
// ws-swarm load script. Stands up the SAME collaborator triple the
// production server wires together (NodeManager + MessageRouter + ws.Server)
// plus the real realtime-modules PresenceService/CursorService — i.e. the
// exact sendToChannel → FanoutCoalescer → broadcastToLocalChannel path that
// B1 (WSG_COALESCE_FANOUT, commit 789be14) instruments.
//
// Why not the full DistributedWebSocketServer? Same reason as
// test/multi-node/two-node-harness.ts: the server constructor hard-requires
// a live Redis (node-redis connect() with a reconnectStrategy retries
// forever, so the "standalone mode" fallback never triggers when Redis is
// down) plus DDB + Cognito env. This harness runs single-node with
// redisPublisher/redisSubscriber = null — the production-supported
// standalone path (MessageRouter.setupRedisHealthMonitoring flips
// redisAvailable=false and every publish short-circuits; local fan-out is
// untouched, which is all the coalescer validation needs at N=1).
//
// Run (requires `npm run build` first — requires from dist/):
//   node scripts/ws-swarm-server.js                          # coalescer OFF
//   WSG_COALESCE_FANOUT=true node scripts/ws-swarm-server.js # coalescer ON
//
// Env knobs:
//   PORT                          (default 18080)
//   WSG_COALESCE_FANOUT           B1 flag, passthrough (default off)
//   WSG_COALESCE_FANOUT_WINDOW_MS B1 window override (default 75)
//   WSG_SWARM_CURSOR_THROTTLE_MS  cursor server throttle (default 250 —
//                                 mirrors CURSOR_THROTTLE_INTERVAL_MS)
//   WSG_SWARM_DEBUG=true          verbose logging
//
// Endpoints:
//   ws://127.0.0.1:<PORT>/?userId=<id>   WS connect (SKIP_AUTH-style identity)
//   GET /metrics                          Prometheus text (same renderer as prod)
//   GET /health                           {"ok":true}

'use strict';

const http = require('http');
const path = require('path');
const { WebSocketServer } = require('ws');

// Single-node, no owner routing — matches the multi-node harness defaults.
if (process.env.WSG_CLUSTER_SIZE === undefined) process.env.WSG_CLUSTER_SIZE = '1';
if (process.env.WSG_ENABLE_OWNERSHIP_ROUTING === undefined) {
  process.env.WSG_ENABLE_OWNERSHIP_ROUTING = 'false';
}

const ROOT = path.join(__dirname, '..');
const NodeManager = require(path.join(ROOT, 'dist/core/node-manager'));
const MessageRouter = require(path.join(ROOT, 'dist/core/message-router'));
const promMetrics = require(path.join(ROOT, 'dist/observability/metrics'));
const { PresenceService } = require('@connorhoehn/realtime-modules/presence');
const { CursorService } = require('@connorhoehn/realtime-modules/cursor');

const PORT = Number(process.env.PORT) || 18080;
const CURSOR_THROTTLE_MS = Number(process.env.WSG_SWARM_CURSOR_THROTTLE_MS) || 250;
const DEBUG = process.env.WSG_SWARM_DEBUG === 'true';

const noop = () => undefined;
const logger = {
  debug: DEBUG ? (...a) => console.log('[swarm-server]', ...a) : noop,
  info: DEBUG ? (...a) => console.log('[swarm-server]', ...a) : noop,
  warn: (...a) => console.warn('[swarm-server]', ...a),
  error: (...a) => console.error('[swarm-server]', ...a),
};

async function main() {
  // null Redis pair → MessageRouter standalone mode (redisAvailable=false),
  // NodeManager no-redis guards engage. Local broadcast path is real.
  const nodeManager = new NodeManager(null, logger);
  await nodeManager.registerNode();

  const messageRouter = new MessageRouter(nodeManager, null, null, logger, null, null);

  const services = new Map();
  services.set('presence', new PresenceService(messageRouter, logger, {}));
  services.set('cursor', new CursorService({
    messageRouter,
    logger,
    config: { throttleInterval: CURSOR_THROTTLE_MS },
  }));

  const httpServer = http.createServer((req, res) => {
    if (req.url === '/metrics' && req.method === 'GET') {
      res.writeHead(200, { 'Content-Type': 'text/plain; version=0.0.4; charset=utf-8' });
      res.end(promMetrics.renderPrometheusText());
      return;
    }
    if (req.url === '/health' && req.method === 'GET') {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({
        ok: true,
        coalesceFanout: process.env.WSG_COALESCE_FANOUT === 'true',
        coalesceWindowMs: messageRouter._fanoutCoalescer
          ? messageRouter._fanoutCoalescer.windowMs : null,
      }));
      return;
    }
    res.writeHead(404).end();
  });

  const wss = new WebSocketServer({ server: httpServer });
  let clientSeq = 0;

  wss.on('connection', (ws, req) => {
    const url = new URL(req.url || '/', 'http://x');
    const userId = url.searchParams.get('userId') || `swarm-user-${++clientSeq}`;
    const clientId = `swarm_${Date.now()}_${(clientSeq++).toString(36)}_${Math.random().toString(36).slice(2, 8)}`;
    messageRouter.registerLocalClient(clientId, ws, { userContext: { userId } });
    ws.send(JSON.stringify({ type: 'connection', clientId, userId }));

    ws.on('message', (raw) => {
      let msg;
      try { msg = JSON.parse(raw.toString()); } catch { return; }
      if (!msg || typeof msg !== 'object') return;
      if (msg.type === 'ping') {
        ws.send(JSON.stringify({ type: 'pong', ts: msg.ts ?? Date.now() }));
        return;
      }
      const { service, action, ...data } = msg;
      const svc = services.get(service);
      if (!svc) {
        ws.send(JSON.stringify({ type: 'error', code: 'SERVICE_NOT_AVAILABLE', service }));
        return;
      }
      // Same dispatch shape as DistributedWebSocketServer.handleMessage.
      Promise.resolve(svc.handleAction(clientId, action, data)).catch((err) => {
        logger.error('handleAction failed', service, action, err && err.message);
      });
    });

    ws.on('close', () => {
      for (const svc of services.values()) {
        const h = svc.handleDisconnect || svc.onClientDisconnect;
        if (h) { try { h.call(svc, clientId); } catch { /* noop */ } }
      }
      void messageRouter.unregisterLocalClient(clientId);
    });
  });

  await new Promise((resolve, reject) => {
    httpServer.once('error', reject);
    httpServer.listen(PORT, '127.0.0.1', resolve);
  });
  if (typeof nodeManager.markHttpReady === 'function') nodeManager.markHttpReady(true);

  console.log(JSON.stringify({
    msg: 'ws-swarm-server ready',
    url: `ws://127.0.0.1:${PORT}`,
    coalesceFanout: process.env.WSG_COALESCE_FANOUT === 'true',
    coalesceWindowMs: messageRouter._fanoutCoalescer
      ? messageRouter._fanoutCoalescer.windowMs : null,
    cursorThrottleMs: CURSOR_THROTTLE_MS,
    nodeId: nodeManager.nodeId,
  }));

  const shutdown = async () => {
    for (const client of wss.clients) { try { client.close(1001); } catch { /* noop */ } }
    wss.close();
    httpServer.close();
    for (const svc of services.values()) {
      if (typeof svc.shutdown === 'function') { try { await svc.shutdown(); } catch { /* noop */ } }
    }
    if (messageRouter._fanoutCoalescer) messageRouter._fanoutCoalescer.shutdown();
    try { await nodeManager.shutdown(); } catch { /* noop */ }
    process.exit(0);
  };
  process.on('SIGINT', shutdown);
  process.on('SIGTERM', shutdown);
}

main().catch((err) => {
  console.error('[swarm-server] boot failed:', err);
  process.exit(1);
});
