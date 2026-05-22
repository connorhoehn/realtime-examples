'use strict';
// test/control-plane/real-pattern-subscription.test.js
//
// Real (non-stub) integration test for the control-plane wire-up:
//   operator publish → ControlPlaneChannel subscribePattern → GatewayControlPlane handler
//
// Uses real DC ControlPlaneChannel + RedisPubSubManager with an in-memory
// FakeRedisClient that implements psubscribe (glob pattern matching).
// No Redis process required.
//
// Covers:
//   1. RealtimeChannel topic pattern match + handler fires
//   2. ChatRoom topic pattern match + handler fires
//   3. PresenceGroup topic pattern match + handler fires
//   4. topic-prefix dispatcher correctly identifies kind from payload.channel
//   5. Non-matching topics do NOT trigger wrong handlers

const EventEmitter = require('events');
const { ControlPlaneChannel, RedisPubSubManager } = require('distributed-core');
const { GatewayControlPlane } = require('../../src/control-plane/control-plane-subscriber');
const MessageRouter = require('../../src/core/message-router');

// ---------------------------------------------------------------------------
// Fake in-memory Redis with psubscribe (glob matching via minimatch-style *)
// ---------------------------------------------------------------------------

/** Convert a Redis glob pattern to a JS RegExp (only * wildcard supported here). */
function globToRegExp(pattern) {
  const escaped = pattern.replace(/[.+^${}()|[\]\\]/g, '\\$&').replace(/\*/g, '[^:]*');
  return new RegExp(`^${escaped}$`);
}

class FakeRedisServer {
  constructor() {
    this._exactListeners = new Map();   // channel -> Set<listener>
    this._patternListeners = new Map(); // pattern -> Set<{regex, listener}>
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

    // Exact subscriptions
    const exact = this._exactListeners.get(channel);
    if (exact) {
      for (const l of exact) { try { l(message, channel); } catch { /* swallow */ } count++; }
    }

    // Pattern subscriptions — iterate all registered patterns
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
    this._patternListeners = new Map(); // pattern -> listener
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

  /** Redis psubscribe: listener receives (message, matchedChannel) */
  async psubscribe(pattern, listener) {
    // Allow multiple patterns; store by pattern string
    let listeners = this._patternListeners.get(pattern);
    if (!listeners) { listeners = new Set(); this._patternListeners.set(pattern, listeners); }
    listeners.add(listener);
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

// In-memory implementation of ControlPlaneRedisStore (version counters + snapshots + acks)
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

async function waitFor(predicate, timeoutMs = 3000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (await predicate()) return;
    await new Promise(r => setTimeout(r, 10));
  }
  throw new Error('waitFor: timed out');
}

// ---------------------------------------------------------------------------
// Tests
// ---------------------------------------------------------------------------

describe('real-pattern-subscription: operator publish → subscribePattern → handler fires', () => {
  let server;
  let store;
  let publisher;  // ControlPlaneChannel acting as the operator
  let gateway;    // GatewayControlPlane acting as the gateway node
  let messageRouter;

  beforeEach(async () => {
    server = new FakeRedisServer();
    store = new FakeRedisStore();

    messageRouter = new MessageRouter(
      makeNodeManager(),
      null, // redisPublisher — unused
      null, // redisSubscriber — unused
      new NoopLogger(),
    );

    // Gateway side
    const gatewayPubSub = makePubSub(server, 'gateway-test');
    gateway = new GatewayControlPlane({
      pubSub: gatewayPubSub,
      redisClient: store,
      nodeId: 'gateway-test',
      messageRouter,
      logger: new NoopLogger(),
    });
    await gateway.start();

    // Operator side — separate pubSub on the same server
    const operatorPubSub = makePubSub(server, 'operator-test');
    publisher = new ControlPlaneChannel({
      pubSub: operatorPubSub,
      redisStore: store,
      localNodeId: 'operator-test',
    });
    await publisher.start();

    // Allow 'ready' events to fire so both pubSub instances resubscribeAll
    await new Promise(r => setImmediate(r));
    await new Promise(r => setImmediate(r));
    await new Promise(r => setImmediate(r));
  });

  afterEach(async () => {
    await gateway.stop().catch(() => {});
    await publisher.stop().catch(() => {});
  });

  // ── RealtimeChannel ────────────────────────────────────────────────────────

  it('RealtimeChannel: publish to feature.realtime-channel.default.test-room → handler fires', async () => {
    const spec = {
      channelName: 'test-room',
      permissions: { publishers: ['role:member'], subscribers: ['role:member'] },
      persistence: { backend: 'redis' },
    };

    await publisher.publish('feature.realtime-channel.default.test-room', { spec, kind: 'RealtimeChannel', namespace: 'default', name: 'test-room', schemaFingerprint: 'fp-1' });

    await waitFor(() => messageRouter.getChannelConfig('test-room') !== null);

    const cfg = messageRouter.getChannelConfig('test-room');
    expect(cfg).toMatchObject({ name: 'test-room', enabled: true, persistence: 'redis' });
    expect(cfg.permissions.publishers).toEqual(['role:member']);
  });

  it('RealtimeChannel: multiple CRs in same namespace all registered', async () => {
    const makeSpec = (channelName) => ({
      channelName,
      permissions: {},
      persistence: { backend: 'none' },
    });

    await publisher.publish('feature.realtime-channel.default.room-a', { spec: makeSpec('room-a'), kind: 'RealtimeChannel', namespace: 'default', name: 'room-a', schemaFingerprint: 'fp-a' });
    await publisher.publish('feature.realtime-channel.default.room-b', { spec: makeSpec('room-b'), kind: 'RealtimeChannel', namespace: 'default', name: 'room-b', schemaFingerprint: 'fp-b' });

    await waitFor(() =>
      messageRouter.getChannelConfig('room-a') !== null &&
      messageRouter.getChannelConfig('room-b') !== null,
    );

    expect(messageRouter.getChannelConfig('room-a')).toMatchObject({ name: 'room-a' });
    expect(messageRouter.getChannelConfig('room-b')).toMatchObject({ name: 'room-b' });
  });

  // ── ChatRoom ───────────────────────────────────────────────────────────────

  it('ChatRoom: publish to feature.chat-room.orgiq.general → handler fires', async () => {
    const spec = {
      channel: 'general',
      permissions: { publishers: ['role:member'], subscribers: ['role:member'] },
      persistence: { backend: 'ddb' },
      childRealtimeChannel: 'general-channel',
    };

    await publisher.publish('feature.chat-room.orgiq.general', { spec, kind: 'ChatRoom', namespace: 'orgiq', name: 'general', schemaFingerprint: 'fp-chat' });

    await waitFor(() => messageRouter.getChannelConfig('general') !== null);

    const cfg = messageRouter.getChannelConfig('general');
    expect(cfg).toMatchObject({ name: 'general', enabled: true, persistence: 'ddb' });
  });

  // ── PresenceGroup ──────────────────────────────────────────────────────────

  it('PresenceGroup: publish to feature.presence-group.orgiq.workspace → handler fires', async () => {
    const spec = {
      channel: 'workspace',
      childRealtimeChannel: 'workspace-channel',
      heartbeatInterval: 15000,
      staleTimeout: 45000,
    };

    await publisher.publish('feature.presence-group.orgiq.workspace', { spec, kind: 'PresenceGroup', namespace: 'orgiq', name: 'workspace', schemaFingerprint: 'fp-pg' });

    await waitFor(() => messageRouter.getChannelConfig('workspace') !== null);

    const cfg = messageRouter.getChannelConfig('workspace');
    expect(cfg).toMatchObject({
      name: 'workspace',
      enabled: true,
      persistence: 'none',
      permissions: { publishers: ['role:service'], subscribers: ['role:member'] },
    });
  });

  // ── Kind isolation ─────────────────────────────────────────────────────────

  it('RealtimeChannel topic does NOT trigger ChatRoom or PresenceGroup handler', async () => {
    const registerSpy = jest.spyOn(messageRouter, 'registerChannelConfig');

    await publisher.publish('feature.realtime-channel.default.isolated', {
      spec: { channelName: 'isolated', permissions: {}, persistence: { backend: 'none' } },
      kind: 'RealtimeChannel', namespace: 'default', name: 'isolated', schemaFingerprint: 'fp-iso',
    });

    await waitFor(() => messageRouter.getChannelConfig('isolated') !== null);

    // Only one registerChannelConfig call for this publish
    const calls = registerSpy.mock.calls.filter(([cfg]) => cfg.name === 'isolated');
    expect(calls).toHaveLength(1);
    registerSpy.mockRestore();
  });
});
