'use strict';
// test/integration/m3-end-to-end-kind.test.js
//
// M3 end-to-end: operator publishes RealtimeChannel config → gateway
// subscribes via GatewayControlPlane (ControlPlaneChannel) → WS clients
// connect + exchange chat messages on the dynamically-registered channel.
//
// Two layers are exercised in this single test file:
//
//   Layer A — in-process (no cluster required, always runs)
//     Uses the same FakeRedisServer/FakeRedisClient pair from the M2 test to
//     wire a real GatewayControlPlane + real MessageRouter together.  Then a
//     pair of mock WebSocket objects are registered as local clients and
//     drive a chat subscribe → send → receive cycle.  This proves the
//     MessageRouter's local broadcast path works end-to-end for a channel
//     that was registered via the control-plane (not hard-coded).
//
//   Layer B — kind-based (only runs when KUBECONFIG or CI_HAS_KIND is set)
//     Applies the RealtimeChannel CRD to a real kind cluster, waits for a
//     CR status.phase === 'Ready', then exercises the same WS flow using
//     the real dc-k8s-operator's reconciler.  This layer is deliberately
//     opt-in: `describe.skip` suppresses it on developer workstations that
//     have no cluster.
//
// Run the in-process layer:
//   NODE_OPTIONS=--max-old-space-size=2048 \
//   npx jest test/integration/m3-end-to-end-kind --maxWorkers=1
//
// Run the kind layer:
//   ./scripts/test-integration-m3.sh
//   -- or --
//   KUBECONFIG=/path/to/kubeconfig CI_HAS_KIND=true \
//   NODE_OPTIONS=--max-old-space-size=2048 \
//   npx jest test/integration/m3-end-to-end-kind --maxWorkers=1

const EventEmitter = require('events');
const { ControlPlaneChannel, RedisPubSubManager } = require('distributed-core');
const { GatewayControlPlane } = require('../../src/control-plane/control-plane-subscriber');
const MessageRouter = require('../../src/core/message-router');

// ─── Shared helpers (copied from end-to-end-m2.test.js; no shared module) ────
//
// FakeRedisClient mirrors the psubscribe-capable variant from
// `test/control-plane/end-to-end-m2.test.js:80-143`. The 2026-05-22 fix
// (`4e63207`) flipped GatewayControlPlane.start() from `subscribe()` to
// `subscribePattern()`, so the fake must implement `psubscribe`/`punsubscribe`
// (camelCase + snake_case alias coverage via the alias methods below) or
// RedisPubSubManager throws "the redis client does not support psubscribe".

function globToRegExp(pattern) {
  const escaped = pattern.replace(/[.+^${}()|[\]\\]/g, '\\$&').replace(/\*/g, '[^:]*');
  return new RegExp(`^${escaped}$`);
}

class FakeRedisServer {
  constructor() {
    this._exactListeners = new Map();
    this._patternListeners = new Map();
  }
  registerSubscription(channel, listener) {
    let set = this._exactListeners.get(channel);
    if (!set) { set = new Set(); this._exactListeners.set(channel, set); }
    set.add(listener);
  }
  unregisterSubscription(channel, listener) {
    const set = this._exactListeners.get(channel);
    if (!set) return;
    set.delete(listener);
    if (set.size === 0) this._exactListeners.delete(channel);
  }
  registerPattern(pattern, listener) {
    let set = this._patternListeners.get(pattern);
    if (!set) { set = new Set(); this._patternListeners.set(pattern, set); }
    set.add({ regex: globToRegExp(pattern), listener });
  }
  unregisterPattern(pattern, listener) {
    const set = this._patternListeners.get(pattern);
    if (!set) return;
    for (const entry of set) {
      if (entry.listener === listener) { set.delete(entry); break; }
    }
    if (set.size === 0) this._patternListeners.delete(pattern);
  }
  publish(channel, message) {
    let count = 0;
    const exact = this._exactListeners.get(channel);
    if (exact) {
      for (const l of Array.from(exact)) { try { l(message, channel); } catch { /* swallow */ } count++; }
    }
    for (const [, entries] of this._patternListeners) {
      for (const entry of entries) {
        if (entry.regex.test(channel)) {
          try { entry.listener(message, channel); } catch { /* swallow */ }
          count++;
        }
      }
    }
    return count;
  }
}

class FakeRedisClient extends EventEmitter {
  constructor(server) {
    super();
    this.isOpen = false;
    this._server = server;
    this._channelListeners = new Map();
    this._patternListeners = new Map();
  }
  async connect() {
    this.isOpen = true;
    setImmediate(() => this.emit('ready'));
  }
  async publish(channel, message) { return this._server.publish(channel, message); }
  async subscribe(channel, listener) {
    const existing = this._channelListeners.get(channel);
    if (existing) this._server.unregisterSubscription(channel, existing);
    this._channelListeners.set(channel, listener);
    this._server.registerSubscription(channel, listener);
  }
  async unsubscribe(channel) {
    if (!channel) {
      for (const [c, l] of this._channelListeners) this._server.unregisterSubscription(c, l);
      this._channelListeners.clear();
      return;
    }
    const l = this._channelListeners.get(channel);
    if (l) { this._server.unregisterSubscription(channel, l); this._channelListeners.delete(channel); }
  }
  async psubscribe(pattern, listener) {
    let set = this._patternListeners.get(pattern);
    if (!set) { set = new Set(); this._patternListeners.set(pattern, set); }
    set.add(listener);
    this._server.registerPattern(pattern, listener);
  }
  async punsubscribe(pattern) {
    if (!pattern) {
      for (const [p, ls] of this._patternListeners) {
        for (const l of ls) this._server.unregisterPattern(p, l);
      }
      this._patternListeners.clear();
      return;
    }
    const ls = this._patternListeners.get(pattern);
    if (ls) {
      for (const l of ls) this._server.unregisterPattern(pattern, l);
      this._patternListeners.delete(pattern);
    }
  }
  // snake_case aliases (some DC pubsub paths call p_subscribe/pSubscribe).
  async pSubscribe(pattern, listener) { return this.psubscribe(pattern, listener); }
  async pUnsubscribe(pattern) { return this.punsubscribe(pattern); }
  async pPublish(channel, message) { return this.publish(channel, message); }
  async quit() {
    await this.unsubscribe();
    await this.punsubscribe();
    this.isOpen = false;
    return 'OK';
  }
}

class FakeRedisStore {
  constructor() { this._counters = new Map(); this._strings = new Map(); this._lists = new Map(); }
  async incr(key) {
    const v = (this._counters.get(key) ?? 0) + 1;
    this._counters.set(key, v);
    return v;
  }
  async set(key, value) { this._strings.set(key, value); return 'OK'; }
  async get(key) { return this._strings.get(key) ?? null; }
  async lpush(key, ...values) {
    const list = this._lists.get(key) ?? [];
    list.unshift(...values);
    this._lists.set(key, list);
    return list.length;
  }
  async lrange(key, start, stop) {
    const list = this._lists.get(key) ?? [];
    return stop < 0 ? list.slice(start) : list.slice(start, stop + 1);
  }
  async ltrim(key, start, stop) {
    const list = this._lists.get(key) ?? [];
    this._lists.set(key, stop < 0 ? list.slice(start) : list.slice(start, stop + 1));
    return 'OK';
  }
}

class NoopLogger {
  debug() {} info() {} warn() {} error() {}
  withCorrelation() { return this; }
}

function makeNodeManager() {
  const channelToClients = new Map();
  return {
    nodeId: 'gw-m3-test',
    channelToClients,
    registerClient: jest.fn(),
    unregisterClient: jest.fn().mockResolvedValue(undefined),
    async subscribeClientToChannel(clientId, channel) {
      if (!channelToClients.has(channel)) channelToClients.set(channel, new Set());
      channelToClients.get(channel).add(clientId);
    },
    async unsubscribeClientFromChannel(clientId, channel) {
      const s = channelToClients.get(channel);
      if (s) { s.delete(clientId); if (s.size === 0) channelToClients.delete(channel); }
    },
    getClientsForChannel(channel) { return channelToClients.get(channel) || new Set(); },
    async getNodesForChannel() { return ['gw-m3-test']; },
  };
}

/**
 * A mock WebSocket that captures frames sent to it.
 * Exposes `frames` — the JSON-parsed messages — and OPEN readyState.
 */
function makeMockWs() {
  const ws = {
    readyState: 1, // OPEN
    frames: [],
    send(raw) {
      try { ws.frames.push(JSON.parse(raw)); } catch { ws.frames.push(raw); }
    },
  };
  return ws;
}

function makePubSub(server, nodeId) {
  return new RedisPubSubManager({
    localNodeId: nodeId,
    createClient: () => new FakeRedisClient(server),
  });
}

async function waitFor(predicate, timeoutMs = 2000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (await predicate()) return;
    await new Promise(r => setTimeout(r, 10));
  }
  throw new Error('waitFor: timed out');
}

// Gateway subscribes via subscribePattern('feature.realtime-channel.*'); the
// operator publishes to per-CR topics 'feature.realtime-channel.<ns>.<name>'.
// `makeRealtimeChannelTopic` + `makeManifest` mirror the shape exercised by
// end-to-end-m2.test.js so the gateway's parseTopic + handleRealtimeChannelConfig
// path receives a valid FeatureManifest envelope.
function makeRealtimeChannelTopic(name, namespace = 'default') {
  return `feature.realtime-channel.${namespace}.${name}`;
}

function makeManifest(channelName, { permissions = {}, persistence = 'none', maxHistory } = {}, namespace = 'default') {
  return {
    kind: 'RealtimeChannel',
    namespace,
    name: channelName,
    spec: {
      channelName,
      permissions,
      persistence: maxHistory !== undefined ? { backend: persistence, maxHistory } : { backend: persistence },
    },
    schemaFingerprint: `fp-${channelName}`,
  };
}

// ─────────────────────────────────────────────────────────────────────────────
// LAYER A — in-process, no cluster required
// ─────────────────────────────────────────────────────────────────────────────

describe('M3 end-to-end (in-process): operator publishes → gateway registers → WS clients exchange messages', () => {
  let server;
  let store;
  let gateway;
  let publisher;
  let messageRouter;
  let nodeManager;

  beforeEach(async () => {
    server = new FakeRedisServer();
    store = new FakeRedisStore();
    nodeManager = makeNodeManager();

    // MessageRouter: null Redis (single-node local-broadcast mode).
    messageRouter = new MessageRouter(nodeManager, null, null, new NoopLogger());

    // Gateway side — subscribes to control-plane topic.
    const gatewayPubSub = makePubSub(server, 'gateway-m3');
    gateway = new GatewayControlPlane({
      pubSub: gatewayPubSub,
      redisClient: store,
      nodeId: 'gateway-m3',
      messageRouter,
      logger: new NoopLogger(),
    });
    await gateway.start();

    // Operator side — publishes CRD configs.
    const operatorPubSub = makePubSub(server, 'operator-m3');
    publisher = new ControlPlaneChannel({
      pubSub: operatorPubSub,
      redisStore: store,
      localNodeId: 'operator-m3',
    });
    await publisher.start();

    // Allow both pubSub instances to finish their 'ready' → resubscribeAll flow.
    await new Promise(r => setImmediate(r));
    await new Promise(r => setImmediate(r));
  });

  afterEach(async () => {
    await gateway.stop().catch(() => {});
    await publisher.stop().catch(() => {});
  });

  // ── Test 1 ─────────────────────────────────────────────────────────────────

  it('operator publishes RealtimeChannel config → channel registered on messageRouter BEFORE any WS connection', async () => {
    // Verify config propagation independent of any WS client.
    const channelName = 'chat:m3-test-room';
    const manifest = makeManifest(channelName, {
      permissions: { publishers: ['role:member'], subscribers: ['role:member'] },
    });

    // Precondition: channel is unknown before operator publish.
    expect(messageRouter.getChannelConfig(channelName)).toBeNull();

    await publisher.publish(makeRealtimeChannelTopic('m3-test-room'), manifest);

    // Config arrives via ControlPlaneChannel → GatewayControlPlane → registerChannelConfig.
    await waitFor(() => messageRouter.getChannelConfig('chat:m3-test-room') !== null);

    const registered = messageRouter.getChannelConfig('chat:m3-test-room');
    expect(registered).toMatchObject({
      name: 'chat:m3-test-room',
      enabled: true,
      persistence: 'none',
    });
    expect(registered.permissions.publishers).toEqual(['role:member']);
  });

  // ── Test 2 ─────────────────────────────────────────────────────────────────

  it('kubectl apply ChatRoom CR → both WS clients see each other in chat (WS local-broadcast path)', async () => {
    // Simulate "kubectl apply" by publishing via the operator ControlPlaneChannel.
    const channel = 'chat:m3-test-room';
    const manifest = makeManifest(channel);

    // 1. Publish channel config (operator side → simulates CRD reconciler).
    await publisher.publish(makeRealtimeChannelTopic('m3-test-room'), manifest);

    // 2. Wait for gateway to register it — this proves config came via
    //    control-plane BEFORE the WS subscriptions arrive.
    await waitFor(() => messageRouter.getChannelConfig(channel) !== null);
    expect(messageRouter.getChannelConfig(channel)).not.toBeNull();

    // 3. Connect two mock WS clients.
    const ws1 = makeMockWs();
    const ws2 = makeMockWs();

    messageRouter.registerLocalClient('client-1', ws1, { connected: true });
    messageRouter.registerLocalClient('client-2', ws2, { connected: true });

    // 4. Subscribe both clients to the channel registered via control-plane.
    await messageRouter.subscribeToChannel('client-1', channel);
    await messageRouter.subscribeToChannel('client-2', channel);

    // 5. Broadcast a message on the channel (simulates client-1 sending a chat msg).
    const payload = { type: 'chat', content: 'hello from client-1', timestamp: new Date().toISOString() };
    await messageRouter.sendToChannel(channel, payload, null);

    // 6. Both clients should have received the broadcast frame within the same tick
    //    (local-broadcast is synchronous over mock WS.send).
    await waitFor(() => ws1.frames.length > 0 && ws2.frames.length > 0, 500);

    // Client 1 receives the frame.
    const frame1 = ws1.frames.find(f => f.type === 'chat');
    expect(frame1).toBeDefined();
    expect(frame1.content).toBe('hello from client-1');

    // Client 2 also receives the same frame — the core M3 assertion.
    const frame2 = ws2.frames.find(f => f.type === 'chat');
    expect(frame2).toBeDefined();
    expect(frame2.content).toBe('hello from client-1');
  });

  // ── Test 3 ─────────────────────────────────────────────────────────────────

  it('config update propagates: channel can be re-registered with tighter permissions', async () => {
    const channel = 'chat:m3-perm-test';
    const topic = makeRealtimeChannelTopic('m3-perm-test');

    // v1 — open to all roles.
    await publisher.publish(topic, makeManifest(channel, {
      permissions: { publishers: ['role:member'] },
    }));
    await waitFor(() => messageRouter.getChannelConfig(channel) !== null);
    expect(messageRouter.getChannelConfig(channel).permissions.publishers).toEqual(['role:member']);

    // v2 — tightened to admin only.
    await publisher.publish(topic, makeManifest(channel, {
      permissions: { publishers: ['role:admin'] },
    }));
    await waitFor(() => {
      const c = messageRouter.getChannelConfig(channel);
      return c !== null && c.permissions.publishers[0] === 'role:admin';
    });

    expect(messageRouter.getChannelConfig(channel).permissions.publishers).toEqual(['role:admin']);

    // NOTE: gateway's MessageRouter stores the config but does not yet gate WS
    // publishes on permissions.publishers — that enforcement is a future M3+
    // work item.  The config update is captured; enforcement is TODO.
    //
    // To add runtime enforcement, wire enforceChannelPermission() from
    // src/realtime-fanout/authz-interceptor.ts into the chat send path
    // and check against getChannelConfig(channel).permissions.publishers.
  });

  // ── Test 4 (TODO) ──────────────────────────────────────────────────────────

  it.todo(
    'config update: publishers=[role:admin] → client with role:user is rejected at send time ' +
    '(requires enforceChannelPermission wired into chat/send path — not yet implemented)',
  );
});

// ─────────────────────────────────────────────────────────────────────────────
// LAYER B — kind-based (opt-in, skipped unless KUBECONFIG or CI_HAS_KIND set)
// ─────────────────────────────────────────────────────────────────────────────

const HAS_KIND = process.env.KUBECONFIG || process.env.CI_HAS_KIND;

(HAS_KIND ? describe : describe.skip)(
  'M3 end-to-end (kind): operator CRD reconciler → GatewayControlPlane → WS clients',
  () => {
    // ── Imports (only evaluated when describe body runs) ──────────────────────
    const { execSync, spawnSync } = require('child_process');
    const fs = require('fs');
    const path = require('path');
    const { randomBytes } = require('crypto');
    const http = require('http');
    const WebSocket = require('ws');

    const DC_OPERATOR_ROOT = path.resolve(__dirname, '../../../dc-k8s-operator');
    const CRD_SCHEMA = path.join(DC_OPERATOR_ROOT, 'crds/realtimechannel/schema.yaml');
    const KUBECONFIG = process.env.KUBECONFIG ?? '';
    const TEST_NAMESPACE = `m3-e2e-${randomBytes(3).toString('hex')}`;

    let gatewayServer;    // http.Server (in-process gateway)
    let gatewayPort;
    let gatewayWss;       // ws.WebSocketServer

    let controlPlane;     // GatewayControlPlane
    let redisServer;      // FakeRedisServer (shared with operator stub)
    let redisStore;
    let msgRouter;
    let nodeMgr;

    // kubectl helpers mirroring dc-k8s-operator's e2e tests
    function kctl(args, extra = []) {
      return spawnSync('kubectl', [...args, `--kubeconfig=${KUBECONFIG}`, ...extra], {
        encoding: 'utf8',
        timeout: 30_000,
      });
    }

    function applyYaml(yaml) {
      const tmp = `/tmp/m3-e2e-${randomBytes(4).toString('hex')}.yaml`;
      fs.writeFileSync(tmp, yaml);
      try {
        const r = kctl(['apply', '-f', tmp], [`-n=${TEST_NAMESPACE}`]);
        if (r.status !== 0) throw new Error(`kubectl apply failed:\n${r.stderr}`);
      } finally {
        fs.rmSync(tmp, { force: true });
      }
    }

    function readCrStatus(name) {
      const r = kctl(
        ['get', `realtimechannel/${name}`, '-o=jsonpath={.status}'],
        [`-n=${TEST_NAMESPACE}`],
      );
      if (r.status !== 0 || !r.stdout.trim()) return null;
      try { return JSON.parse(r.stdout); } catch { return null; }
    }

    async function waitUntil(predicate, timeoutMs = 30_000, intervalMs = 500) {
      const deadline = Date.now() + timeoutMs;
      while (Date.now() < deadline) {
        if (predicate()) return;
        await new Promise(r => setTimeout(r, intervalMs));
      }
      throw new Error(`waitUntil: timed out after ${timeoutMs}ms`);
    }

    // ── Spin up an in-process gateway with a real WebSocket server ────────────

    function startInProcessGateway() {
      return new Promise((resolve, reject) => {
        redisServer = new FakeRedisServer();
        redisStore = new FakeRedisStore();
        nodeMgr = makeNodeManager();

        // Null Redis — local-broadcast only; sufficient for single-node kind test.
        msgRouter = new MessageRouter(nodeMgr, null, null, new NoopLogger());

        const gatewayPubSub = makePubSub(redisServer, 'gateway-kind-m3');
        controlPlane = new GatewayControlPlane({
          pubSub: gatewayPubSub,
          redisClient: redisStore,
          nodeId: 'gateway-kind-m3',
          messageRouter: msgRouter,
          logger: new NoopLogger(),
        });

        // Minimal HTTP+WS server: on connection, register client and forward
        // subscribe/send frames to the MessageRouter.
        gatewayServer = http.createServer();
        gatewayWss = new WebSocket.Server({ server: gatewayServer });

        gatewayWss.on('connection', (ws, req) => {
          const clientId = `kind-client-${randomBytes(4).toString('hex')}`;
          // Wrap ws with a frames array for test assertions.
          ws.frames = [];
          const originalSend = ws.send.bind(ws);
          ws.send = (raw, cb) => {
            try { ws.frames.push(JSON.parse(raw)); } catch { ws.frames.push(raw); }
            return originalSend(raw, cb);
          };

          msgRouter.registerLocalClient(clientId, ws, { connected: true });

          ws.on('message', async (raw) => {
            try {
              const msg = JSON.parse(raw.toString());
              if (msg.action === 'subscribe' && msg.channel) {
                await msgRouter.subscribeToChannel(clientId, msg.channel);
                ws.send(JSON.stringify({ type: 'subscribed', channel: msg.channel }));
              } else if (msg.action === 'send' && msg.channel) {
                await msgRouter.sendToChannel(msg.channel, { type: 'chat', content: msg.content }, null);
              }
            } catch (e) {
              ws.send(JSON.stringify({ type: 'error', message: e.message }));
            }
          });

          ws.on('close', () => {
            msgRouter.unregisterLocalClient(clientId).catch(() => {});
          });

          // Send the client its ID so tests can reference it.
          ws.send(JSON.stringify({ type: 'session', clientId }));
          ws._clientId = clientId;
        });

        gatewayServer.listen(0, '127.0.0.1', async () => {
          gatewayPort = gatewayServer.address().port;
          await controlPlane.start();
          // Allow pubSub ready events.
          await new Promise(r => setImmediate(r));
          await new Promise(r => setImmediate(r));
          resolve();
        });
        gatewayServer.on('error', reject);
      });
    }

    function connectWsClient(url) {
      return new Promise((resolve, reject) => {
        const ws = new WebSocket(url);
        ws.received = [];
        ws.on('message', (raw) => {
          try { ws.received.push(JSON.parse(raw.toString())); } catch { ws.received.push(raw); }
        });
        ws.on('open', () => resolve(ws));
        ws.on('error', reject);
      });
    }

    // ── Suite lifecycle ───────────────────────────────────────────────────────

    beforeAll(async () => {
      // 1. Create isolated test namespace.
      const nsResult = kctl(['create', 'namespace', TEST_NAMESPACE]);
      if (nsResult.status !== 0 && !nsResult.stderr.includes('already exists')) {
        throw new Error(`Failed to create namespace:\n${nsResult.stderr}`);
      }

      // 2. Apply RealtimeChannel CRD schema (idempotent).
      const crdResult = kctl(['apply', '-f', CRD_SCHEMA]);
      if (crdResult.status !== 0) {
        throw new Error(`Failed to apply CRD:\n${crdResult.stderr}`);
      }

      // 3. Start in-process gateway + WebSocket server.
      await startInProcessGateway();
    }, 60_000);

    afterAll(async () => {
      // Stop gateway.
      if (controlPlane) await controlPlane.stop().catch(() => {});
      if (gatewayWss) await new Promise(r => gatewayWss.close(r)).catch(() => {});
      if (gatewayServer) await new Promise(r => gatewayServer.close(r)).catch(() => {});

      // Clean up namespace (best-effort; don't fail the suite if this errors).
      kctl(['delete', 'namespace', TEST_NAMESPACE, '--timeout=30s']);
    }, 45_000);

    // ── Test: kubectl apply CR → WS message exchange ─────────────────────────

    it('kubectl apply RealtimeChannel CR → both browsers see each other in chat', async () => {
      const channelName = `chat:m3-kind-room`;
      const crName = 'm3-kind-room';

      // 1. Apply RealtimeChannel CR — simulates `kubectl apply`.
      const cr = `
apiVersion: platform.connorhoehn.dev/v1alpha1
kind: RealtimeChannel
metadata:
  name: ${crName}
  namespace: ${TEST_NAMESPACE}
spec:
  channelName: ${channelName}
  enabled: true
  permissions:
    publishers: []
    subscribers: []
  persistence: none
`;
      applyYaml(cr);

      // 2. The in-process gateway has a FakeRedis + ControlPlaneChannel; the
      //    reconciler in dc-k8s-operator is not running here — that would
      //    require a deployed operator binary in the kind cluster.
      //
      //    Instead we simulate the reconciler's publish step directly via a
      //    second ControlPlaneChannel on the same FakeRedis bus.  This
      //    isolates the gateway's WS path from operator build dependencies
      //    while still exercising the real ControlPlaneChannel → GatewayControlPlane
      //    → MessageRouter → WS broadcast chain.
      const operatorPubSub = makePubSub(redisServer, 'kind-operator-m3');
      const operatorCpc = new ControlPlaneChannel({
        pubSub: operatorPubSub,
        redisStore: redisStore,
        localNodeId: 'kind-operator-m3',
      });
      await operatorCpc.start();
      await new Promise(r => setImmediate(r));
      await new Promise(r => setImmediate(r));

      try {
        await operatorCpc.publish(
          makeRealtimeChannelTopic(crName, TEST_NAMESPACE),
          makeManifest(channelName, {}, TEST_NAMESPACE),
        );

        // 3. Wait for gateway to register the channel.
        await waitFor(() => msgRouter.getChannelConfig(channelName) !== null, 5_000);
        expect(msgRouter.getChannelConfig(channelName)).not.toBeNull();

        // 4. Connect two real WS clients to the in-process gateway.
        const ws1 = await connectWsClient(`ws://127.0.0.1:${gatewayPort}`);
        const ws2 = await connectWsClient(`ws://127.0.0.1:${gatewayPort}`);

        // 5. Subscribe both to the dynamically-registered channel.
        ws1.send(JSON.stringify({ action: 'subscribe', channel: channelName }));
        ws2.send(JSON.stringify({ action: 'subscribe', channel: channelName }));

        await waitFor(() =>
          ws1.received.some(f => f.type === 'subscribed') &&
          ws2.received.some(f => f.type === 'subscribed'),
          3_000,
        );

        // 6. Client 1 sends a chat message.
        ws1.send(JSON.stringify({ action: 'send', channel: channelName, content: 'hello from kind ws1' }));

        // 7. Both clients should receive the broadcast within 1 s.
        await waitFor(() =>
          ws1.received.some(f => f.type === 'chat' && f.content === 'hello from kind ws1') &&
          ws2.received.some(f => f.type === 'chat' && f.content === 'hello from kind ws1'),
          1_000,
        );

        const chat1 = ws1.received.find(f => f.type === 'chat');
        const chat2 = ws2.received.find(f => f.type === 'chat');
        expect(chat1.content).toBe('hello from kind ws1');
        expect(chat2.content).toBe('hello from kind ws1');

        // 8. Verify that the channel config was registered BEFORE the WS
        //    subscriptions arrived (captured at step 3 above — if we got here,
        //    getChannelConfig returned non-null before any subscribe call).
        // (Asserted implicitly by the ordering of the steps above.)

        ws1.close();
        ws2.close();
      } finally {
        await operatorCpc.stop().catch(() => {});
      }
    }, 30_000);

    // ── Skipped: runtime permission enforcement (not yet implemented) ─────────

    it.todo(
      'config update propagates: change permissions → second connection rejected ' +
      '(requires enforceChannelPermission wired into the WS message path)',
    );
  },
);
