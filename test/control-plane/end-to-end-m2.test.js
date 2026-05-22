'use strict';
// test/control-plane/end-to-end-m2.test.js
//
// End-to-end M2 verification: operator publish → GatewayControlPlane receives
// via real ControlPlaneChannel → MessageRouter.registerChannelConfig is stored.
//
// Uses a FakeRedisServer / FakeRedisClient pair (in-memory pub/sub bus) so no
// real Redis is required.  The ControlPlaneChannel and RedisPubSubManager are
// the real DC implementations — nothing is mocked at that layer.
//
// Key naming convention:
//   - GatewayControlPlane subscribes to the literal topic 'feature.realtime-channel.*'
//     (not a glob — ControlPlaneChannel uses exact topic matching on top of Redis
//     pub/sub; the '*' is just a naming convention for the wildcard namespace).
//   - The operator publishes to the same literal topic.
//   - The config object's `name` field identifies which channel is being configured.

const EventEmitter = require('events');
const { ControlPlaneChannel, RedisPubSubManager } = require('distributed-core');
const { GatewayControlPlane } = require('../../src/control-plane/control-plane-subscriber');
const MessageRouter = require('../../src/core/message-router');

// ---------------------------------------------------------------------------
// Fake in-memory Redis infrastructure (mirrors DC's own test helpers)
// ---------------------------------------------------------------------------

class FakeRedisServer {
  constructor() {
    this._channels = new Map();
  }

  registerSubscription(channel, listener) {
    let set = this._channels.get(channel);
    if (!set) { set = new Set(); this._channels.set(channel, set); }
    set.add(listener);
  }

  unregisterSubscription(channel, listener) {
    const set = this._channels.get(channel);
    if (!set) return;
    set.delete(listener);
    if (set.size === 0) this._channels.delete(channel);
  }

  publish(channel, message) {
    const set = this._channels.get(channel);
    if (!set) return 0;
    const listeners = Array.from(set);
    for (const l of listeners) { try { l(message, channel); } catch { /* swallow */ } }
    return listeners.length;
  }
}

class FakeRedisClient extends EventEmitter {
  constructor(server) {
    super();
    this.isOpen = false;
    this._server = server;
    this._channelListeners = new Map();
  }

  async connect() {
    this.isOpen = true;
    setImmediate(() => this.emit('ready'));
  }

  async publish(channel, message) {
    return this._server.publish(channel, message);
  }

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

  async quit() {
    await this.unsubscribe();
    this.isOpen = false;
    return 'OK';
  }
}

// In-memory implementation of ControlPlaneRedisStore (version counters +
// snapshot cache + ack list).
class FakeRedisStore {
  constructor() {
    this._counters = new Map();
    this._strings = new Map();
    this._lists = new Map();
  }

  async incr(key) {
    const v = (this._counters.get(key) ?? 0) + 1;
    this._counters.set(key, v);
    return v;
  }

  async set(key, value, _ex, _ttl) {
    this._strings.set(key, value);
    return 'OK';
  }

  async get(key) {
    return this._strings.get(key) ?? null;
  }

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

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

class NoopLogger {
  debug() {} info() {} warn() {} error() {}
}

function makeNodeManager() {
  return {
    nodeId: 'gw-node-test',
    channelToClients: new Map(),
    registerClient: jest.fn(),
    unregisterClient: jest.fn().mockResolvedValue(undefined),
    subscribeClientToChannel: jest.fn().mockResolvedValue(undefined),
    unsubscribeClientFromChannel: jest.fn().mockResolvedValue(undefined),
    getClientsForChannel: jest.fn().mockReturnValue(new Set()),
  };
}

/**
 * Build a RedisPubSubManager whose clients share the given FakeRedisServer.
 */
function makePubSub(server, nodeId) {
  return new RedisPubSubManager({
    localNodeId: nodeId,
    createClient: () => new FakeRedisClient(server),
  });
}

/**
 * Poll until predicate() is truthy or timeoutMs elapses.
 */
async function waitFor(predicate, timeoutMs = 2000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (await predicate()) return;
    await new Promise(r => setTimeout(r, 10));
  }
  throw new Error('waitFor: timed out');
}

// The topic key that GatewayControlPlane subscribes to.
// The operator must publish to the same literal string — ControlPlaneChannel
// uses exact topic matching (no glob expansion).
const REALTIME_CHANNEL_TOPIC = 'feature.realtime-channel.*';

// ---------------------------------------------------------------------------
// Tests
// ---------------------------------------------------------------------------

describe('M2 end-to-end: operator publish → gateway subscribe → channel registered', () => {
  let server;   // shared FakeRedisServer
  let store;    // shared FakeRedisStore (snapshot + ack persistence)
  let publisher;          // ControlPlaneChannel acting as the operator
  let gateway;            // GatewayControlPlane acting as the gateway node
  let messageRouter;

  beforeEach(async () => {
    server = new FakeRedisServer();
    store = new FakeRedisStore();

    // MessageRouter needs nodeManager + null Redis (we don't exercise Redis
    // pub/sub here — ControlPlaneChannel handles its own pub/sub).
    messageRouter = new MessageRouter(
      makeNodeManager(),
      null, // redisPublisher — unused for this test
      null, // redisSubscriber — unused for this test
      new NoopLogger(),
    );

    // Gateway side: its own pubSub connection to the shared server.
    const gatewayPubSub = makePubSub(server, 'gateway-test');
    gateway = new GatewayControlPlane({
      pubSub: gatewayPubSub,
      redisClient: store,
      nodeId: 'gateway-test',
      messageRouter,
      logger: new NoopLogger(),
    });
    await gateway.start();

    // Operator side: separate pubSub connection on the same server.
    const operatorPubSub = makePubSub(server, 'operator-test');
    publisher = new ControlPlaneChannel({
      pubSub: operatorPubSub,
      redisStore: store,
      localNodeId: 'operator-test',
    });
    await publisher.start();

    // Allow setImmediate-based 'ready' events to fire and trigger
    // resubscribeAll on both pubSub instances before any test publishes.
    await new Promise(r => setImmediate(r));
    await new Promise(r => setImmediate(r));
  });

  afterEach(async () => {
    await gateway.stop().catch(() => {});
    await publisher.stop().catch(() => {});
  });

  // ─────────────────────────────────────────────────────────────────────────
  it('operator publishes RealtimeChannel config → gateway registers it on messageRouter', async () => {
    const config = {
      name: 'chat-test-room',
      enabled: true,
      permissions: { publishers: ['role:member'], subscribers: ['role:member'] },
      persistence: 'ddb',
      maxHistory: 100,
    };

    // Both gateway and operator use the same literal topic key.
    await publisher.publish(REALTIME_CHANNEL_TOPIC, config);

    await waitFor(() => messageRouter.getChannelConfig('chat-test-room') !== null);

    const registered = messageRouter.getChannelConfig('chat-test-room');
    expect(registered).toEqual(expect.objectContaining({
      name: 'chat-test-room',
      persistence: 'ddb',
      maxHistory: 100,
    }));
    expect(registered.permissions.publishers).toEqual(['role:member']);
  });

  // ─────────────────────────────────────────────────────────────────────────
  it('late-joining gateway catches up to existing snapshot on subscribe', async () => {
    const config = {
      name: 'chat-room-2',
      enabled: true,
      permissions: { publishers: ['role:admin'] },
      persistence: 'redis',
    };

    // Publish BEFORE the second gateway starts.
    await publisher.publish(REALTIME_CHANNEL_TOPIC, config);

    // Let the first gateway (already subscribed) process it so the snapshot
    // is written to the store.
    await waitFor(() => messageRouter.getChannelConfig('chat-room-2') !== null);

    // Second gateway (simulating a restarted node) — uses a fresh pubSub but
    // shares the same store so it can read the snapshot on subscribe.
    const messageRouter2 = new MessageRouter(
      makeNodeManager(), null, null, new NoopLogger(),
    );
    const gatewayPubSub2 = makePubSub(server, 'gateway-test-2');
    const gateway2 = new GatewayControlPlane({
      pubSub: gatewayPubSub2,
      redisClient: store,     // shared store → has the snapshot
      nodeId: 'gateway-test-2',
      messageRouter: messageRouter2,
      logger: new NoopLogger(),
    });
    await gateway2.start();

    // Catch-up is synchronous inside ControlPlaneChannel.subscribe() — the
    // snapshot is read and handler is invoked before subscribe() returns.
    expect(messageRouter2.getChannelConfig('chat-room-2')).not.toBeNull();
    expect(messageRouter2.getChannelConfig('chat-room-2')).toEqual(
      expect.objectContaining({ name: 'chat-room-2', persistence: 'redis' }),
    );

    await gateway2.stop();
  });

  // ─────────────────────────────────────────────────────────────────────────
  it('multiple subsequent publishes update the registered config', async () => {
    const baseConfig = {
      name: 'chat-versioned',
      enabled: true,
      permissions: { publishers: ['role:member'], subscribers: ['role:member'] },
      persistence: 'none',
    };

    // v1
    await publisher.publish(REALTIME_CHANNEL_TOPIC, baseConfig);
    await waitFor(() => messageRouter.getChannelConfig('chat-versioned') !== null);

    expect(messageRouter.getChannelConfig('chat-versioned').permissions.publishers)
      .toEqual(['role:member']);

    // v2 — permissions tightened
    const v2Config = {
      ...baseConfig,
      permissions: { publishers: ['role:admin'], subscribers: ['role:member'] },
    };
    await publisher.publish(REALTIME_CHANNEL_TOPIC, v2Config);
    await waitFor(() => {
      const c = messageRouter.getChannelConfig('chat-versioned');
      return c !== null && c.permissions.publishers[0] === 'role:admin';
    });

    const current = messageRouter.getChannelConfig('chat-versioned');
    expect(current.permissions.publishers).toEqual(['role:admin']);
  });

  // ─────────────────────────────────────────────────────────────────────────
  it('gateway returns ack with status=applied after successful registration', async () => {
    const config = {
      name: 'chat-ack',
      enabled: true,
      permissions: {},
      persistence: 'none',
    };

    await publisher.publish(REALTIME_CHANNEL_TOPIC, config);

    // Wait for the gateway to process the payload.
    await waitFor(() => messageRouter.getChannelConfig('chat-ack') !== null);

    // Give the ack-routing a tick to persist to the store.
    await new Promise(r => setTimeout(r, 50));

    const acks = await publisher.listAcks(REALTIME_CHANNEL_TOPIC);
    expect(acks.length).toBeGreaterThan(0);
    const gwAck = acks.find(a => a.subscriberNodeId === 'gateway-test');
    expect(gwAck).toBeDefined();
    expect(gwAck.status).toBe('applied');
    expect(gwAck.appliedVersion).toBeGreaterThan(0);
  });
});
