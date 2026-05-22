'use strict';
// test/control-plane/end-to-end-m2.test.js
//
// End-to-end M2 verification: operator publish → GatewayControlPlane receives
// via real ControlPlaneChannel → MessageRouter.registerChannelConfig is stored.
//
// Post-fix (2026-05-22): gateway uses subscribePattern (Redis PSUBSCRIBE);
// operator publishes to per-CR topics: feature.<kind>.<ns>.<name>.
//
// Uses a psubscribe-capable FakeRedisClient (in-memory pub/sub bus) so no real
// Redis is required. ControlPlaneChannel and RedisPubSubManager are the real
// DC implementations — nothing is mocked at that layer.

const EventEmitter = require('events');
const { ControlPlaneChannel, RedisPubSubManager } = require('distributed-core');
const { GatewayControlPlane } = require('../../src/control-plane/control-plane-subscriber');
const MessageRouter = require('../../src/core/message-router');

// ---------------------------------------------------------------------------
// Fake in-memory Redis infrastructure (with psubscribe support)
// ---------------------------------------------------------------------------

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
      for (const l of exact) { try { l(message, channel); } catch { /* swallow */ } count++; }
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

  async quit() {
    await this.unsubscribe();
    await this.punsubscribe();
    this.isOpen = false;
    return 'OK';
  }
}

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
  async set(key, value, _ex, _ttl) { this._strings.set(key, value); return 'OK'; }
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

/** Build a FeatureManifest as the operator publishes. */
function makeManifest(channelName, spec = {}) {
  return {
    kind: 'RealtimeChannel',
    namespace: 'default',
    name: channelName,
    spec: {
      channelName,
      permissions: { publishers: ['role:member'], subscribers: ['role:member'] },
      persistence: { backend: 'none' },
      ...spec,
    },
    schemaFingerprint: `fp-${channelName}`,
  };
}

// ---------------------------------------------------------------------------
// Tests
// ---------------------------------------------------------------------------

describe('M2 end-to-end: operator publish → gateway subscribe → channel registered', () => {
  let server;
  let store;
  let publisher;
  let gateway;
  let messageRouter;

  beforeEach(async () => {
    server = new FakeRedisServer();
    store = new FakeRedisStore();

    messageRouter = new MessageRouter(
      makeNodeManager(),
      null,
      null,
      new NoopLogger(),
    );

    const gatewayPubSub = makePubSub(server, 'gateway-test');
    gateway = new GatewayControlPlane({
      pubSub: gatewayPubSub,
      redisClient: store,
      nodeId: 'gateway-test',
      messageRouter,
      logger: new NoopLogger(),
    });
    await gateway.start();

    const operatorPubSub = makePubSub(server, 'operator-test');
    publisher = new ControlPlaneChannel({
      pubSub: operatorPubSub,
      redisStore: store,
      localNodeId: 'operator-test',
    });
    await publisher.start();

    await new Promise(r => setImmediate(r));
    await new Promise(r => setImmediate(r));
    await new Promise(r => setImmediate(r));
  });

  afterEach(async () => {
    await gateway.stop().catch(() => {});
    await publisher.stop().catch(() => {});
  });

  // ─────────────────────────────────────────────────────────────────────────
  it('operator publishes RealtimeChannel config → gateway registers it on messageRouter', async () => {
    const manifest = makeManifest('chat-test-room', {
      persistence: { backend: 'ddb', maxHistory: 100 },
      permissions: { publishers: ['role:member'], subscribers: ['role:member'] },
    });

    await publisher.publish('feature.realtime-channel.default.chat-test-room', manifest);

    await waitFor(() => messageRouter.getChannelConfig('chat-test-room') !== null);

    const registered = messageRouter.getChannelConfig('chat-test-room');
    expect(registered).toEqual(expect.objectContaining({
      name: 'chat-test-room',
      persistence: 'ddb',
    }));
    expect(registered.permissions.publishers).toEqual(['role:member']);
  });

  // ─────────────────────────────────────────────────────────────────────────
  it('multiple subsequent publishes update the registered config', async () => {
    const v1 = makeManifest('chat-versioned', {
      permissions: { publishers: ['role:member'], subscribers: ['role:member'] },
    });

    await publisher.publish('feature.realtime-channel.default.chat-versioned', v1);
    await waitFor(() => messageRouter.getChannelConfig('chat-versioned') !== null);

    expect(messageRouter.getChannelConfig('chat-versioned').permissions.publishers)
      .toEqual(['role:member']);

    const v2 = {
      ...v1,
      spec: { ...v1.spec, permissions: { publishers: ['role:admin'], subscribers: ['role:member'] } },
    };
    await publisher.publish('feature.realtime-channel.default.chat-versioned', v2);
    await waitFor(() => {
      const c = messageRouter.getChannelConfig('chat-versioned');
      return c !== null && c.permissions.publishers[0] === 'role:admin';
    });

    expect(messageRouter.getChannelConfig('chat-versioned').permissions.publishers)
      .toEqual(['role:admin']);
  });

  // ─────────────────────────────────────────────────────────────────────────
  it('multiple distinct CRs all register independently', async () => {
    const names = ['room-alpha', 'room-beta', 'room-gamma'];
    for (const name of names) {
      await publisher.publish(`feature.realtime-channel.default.${name}`, makeManifest(name));
    }

    await waitFor(() =>
      names.every(n => messageRouter.getChannelConfig(n) !== null),
    );

    for (const name of names) {
      expect(messageRouter.getChannelConfig(name)).toMatchObject({ name });
    }
  });
});
