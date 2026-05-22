'use strict';
// test/control-plane/capability-platform-e2e.test.js
//
// Real round-trip integration test for the capability-platform wire-up.
//
// Full stack under test (no stubs at the DC layer):
//   real FakeRedisServer (psubscribe-capable)
//     → real RedisPubSubManager (operator + gateway share one server)
//       → real ControlPlaneChannel.publish()  (operator side)
//         → real ControlPlaneChannel.subscribePattern()  (gateway side)
//           → real GatewayControlPlane handler
//             → real MessageRouter.registerChannelConfig()
//             → real InMemoryChannelAwareChatStore.registerChannelTable()
//
// Topic format (post-fix): feature.<kind-kebab>.<namespace>.<name>
//   e.g. feature.realtime-channel.default.my-room
//
// Wire-up bug fixed in this session:
//   Previously: gateway used subscribe() with a literal wildcard string;
//               operator published to 'Kind/namespace/name' keys → never matched.
//   Now: gateway uses subscribePattern() with Redis PSUBSCRIBE; operator publishes
//        to feature.<kind>.<ns>.<name> → matched by pattern subscription.

const EventEmitter = require('events');
const { ControlPlaneChannel, RedisPubSubManager } = require('distributed-core');
const { GatewayControlPlane } = require('../../src/control-plane/control-plane-subscriber');
const MessageRouter = require('../../src/core/message-router');

// ---------------------------------------------------------------------------
// Fake in-memory Redis infrastructure (with psubscribe support)
// ---------------------------------------------------------------------------

/** Convert a Redis glob pattern to a JS RegExp (only * wildcard is supported). */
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
// InMemoryChannelAwareChatStore — minimal test double
// ---------------------------------------------------------------------------

class InMemoryChannelAwareChatStore {
  constructor({ defaultTableName } = {}) {
    this._defaultTableName = defaultTableName ?? 'chat-messages';
    this._channelToTable = new Map();
    this._tables = new Map();
  }

  registerChannelTable(channel, tableName) {
    if (this._channelToTable.has(channel)) return; // idempotent
    this._channelToTable.set(channel, tableName);
  }

  unregisterChannel(channel) {
    this._channelToTable.delete(channel);
  }

  async putMessage(message) {
    const tableName = this._channelToTable.get(message.channel) ?? this._defaultTableName;
    const table = this._tables.get(tableName) ?? [];
    table.push({ ...message });
    this._tables.set(tableName, table);
  }

  async listMessages(channel, limit) {
    const tableName = this._channelToTable.get(channel) ?? this._defaultTableName;
    const table = this._tables.get(tableName) ?? [];
    const relevant = table.filter(m => m.channel === channel);
    return relevant.slice(-Math.max(0, limit));
  }

  getTableForChannel(channel) { return this._channelToTable.get(channel); }
  _inspectTable(tableName) { return this._tables.get(tableName) ?? []; }
  _reset() { this._channelToTable.clear(); this._tables.clear(); }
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
  throw new Error('waitFor: timed out after ' + timeoutMs + 'ms');
}

/** Build a FeatureManifest as the operator would publish it. */
function makeManifest(kind, namespace, name, spec) {
  return { kind, namespace, name, spec, schemaFingerprint: `fp-${name}` };
}

// ---------------------------------------------------------------------------
// Tests
// ---------------------------------------------------------------------------

describe('Capability platform — real round-trip (no ControlPlaneClient stub)', () => {
  let server;
  let store;
  let publisher;
  let gateway;
  let messageRouter;
  let chatStore;

  beforeEach(async () => {
    server = new FakeRedisServer();
    store  = new FakeRedisStore();

    messageRouter = new MessageRouter(
      makeNodeManager(),
      null,
      null,
      new NoopLogger(),
    );

    chatStore = new InMemoryChannelAwareChatStore({ defaultTableName: 'chat-messages' });

    const gatewayPubSub = makePubSub(server, 'gateway-test');
    gateway = new GatewayControlPlane({
      pubSub: gatewayPubSub,
      redisClient: store,
      nodeId: 'gateway-test',
      messageRouter,
      chatStore,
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
    if (publisher) await publisher.stop().catch(() => {});
  });

  // ── RealtimeChannel path ───────────────────────────────────────────────────

  describe('RealtimeChannel config', () => {
    it('operator publishes RealtimeChannel config → gateway registers it on messageRouter', async () => {
      const manifest = makeManifest('RealtimeChannel', 'default', 'chat-test-room', {
        channelName: 'chat-test-room',
        permissions: { publishers: ['role:member'], subscribers: ['role:member'] },
        persistence: { backend: 'ddb', maxHistory: 100 },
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

    it('multiple CRs in different namespaces all registered', async () => {
      await publisher.publish('feature.realtime-channel.ns-a.room-a',
        makeManifest('RealtimeChannel', 'ns-a', 'room-a', { channelName: 'room-a', permissions: {}, persistence: { backend: 'none' } }));
      await publisher.publish('feature.realtime-channel.ns-b.room-b',
        makeManifest('RealtimeChannel', 'ns-b', 'room-b', { channelName: 'room-b', permissions: {}, persistence: { backend: 'none' } }));

      await waitFor(() =>
        messageRouter.getChannelConfig('room-a') !== null &&
        messageRouter.getChannelConfig('room-b') !== null,
      );

      expect(messageRouter.getChannelConfig('room-a')).toMatchObject({ name: 'room-a' });
      expect(messageRouter.getChannelConfig('room-b')).toMatchObject({ name: 'room-b' });
    });

    it('multiple publishes to the same CR topic update the registered config', async () => {
      const base = makeManifest('RealtimeChannel', 'default', 'chat-versioned', {
        channelName: 'chat-versioned',
        permissions: { publishers: ['role:member'] },
        persistence: { backend: 'none' },
      });

      await publisher.publish('feature.realtime-channel.default.chat-versioned', base);
      await waitFor(() => messageRouter.getChannelConfig('chat-versioned') !== null);

      const v2 = makeManifest('RealtimeChannel', 'default', 'chat-versioned', {
        ...base.spec,
        permissions: { publishers: ['role:admin'] },
      });
      await publisher.publish('feature.realtime-channel.default.chat-versioned', v2);
      await waitFor(() => {
        const c = messageRouter.getChannelConfig('chat-versioned');
        return c !== null && c.permissions.publishers[0] === 'role:admin';
      });

      expect(messageRouter.getChannelConfig('chat-versioned').permissions.publishers)
        .toEqual(['role:admin']);
    });
  });

  // ── ChatRoom path ──────────────────────────────────────────────────────────

  describe('ChatRoom config', () => {
    it('operator publishes ChatRoom config → gateway registers per-channel DDB table', async () => {
      const manifest = makeManifest('ChatRoom', 'orgiq', 'general', {
        channel: 'chat:orgiq:general',
        permissions: { publishers: ['role:member'], subscribers: ['role:member'] },
        persistence: { backend: 'ddb', tableName: 'chat-messages-orgiq-general' },
        childRealtimeChannel: 'general-channel',
      });

      await publisher.publish('feature.chat-room.orgiq.general', manifest);

      await waitFor(() =>
        chatStore.getTableForChannel('chat:orgiq:general') !== undefined,
      );

      expect(chatStore.getTableForChannel('chat:orgiq:general'))
        .toBe('chat-messages-orgiq-general');
    });

    it('writes to a configured ChatRoom channel go to the per-channel table', async () => {
      const manifest = makeManifest('ChatRoom', 'orgiq', 'general', {
        channel: 'chat:orgiq:general',
        permissions: {},
        persistence: { backend: 'ddb', tableName: 'chat-messages-orgiq-general' },
      });

      await publisher.publish('feature.chat-room.orgiq.general', manifest);
      await waitFor(() => chatStore.getTableForChannel('chat:orgiq:general') !== undefined);

      await chatStore.putMessage({
        channel: 'chat:orgiq:general',
        messageId: 'msg-1',
        clientId: 'user-1',
        message: 'hello from orgiq general',
        timestamp: new Date().toISOString(),
      });

      const customRows = chatStore._inspectTable('chat-messages-orgiq-general');
      expect(customRows).toHaveLength(1);
      expect(customRows[0].message).toBe('hello from orgiq general');

      const defaultRows = chatStore._inspectTable('chat-messages');
      expect(defaultRows).toHaveLength(0);
    });

    it('writes to unconfigured channel fall back to global default table', async () => {
      await chatStore.putMessage({
        channel: 'chat:unconfigured',
        messageId: 'msg-fallback',
        clientId: 'user-2',
        message: 'fallback message',
        timestamp: new Date().toISOString(),
      });

      const defaultRows = chatStore._inspectTable('chat-messages');
      expect(defaultRows).toHaveLength(1);
    });

    it('multiple ChatRoom configs do not overwrite each other', async () => {
      await publisher.publish('feature.chat-room.team-a.general',
        makeManifest('ChatRoom', 'team-a', 'general', {
          channel: 'chat:team-a:general',
          persistence: { backend: 'ddb', tableName: 'chat-messages-team-a' },
          permissions: {},
        }));
      await publisher.publish('feature.chat-room.team-b.announcements',
        makeManifest('ChatRoom', 'team-b', 'announcements', {
          channel: 'chat:team-b:announcements',
          persistence: { backend: 'ddb', tableName: 'chat-messages-team-b' },
          permissions: {},
        }));

      await waitFor(() =>
        chatStore.getTableForChannel('chat:team-a:general') !== undefined &&
        chatStore.getTableForChannel('chat:team-b:announcements') !== undefined,
      );

      expect(chatStore.getTableForChannel('chat:team-a:general')).toBe('chat-messages-team-a');
      expect(chatStore.getTableForChannel('chat:team-b:announcements')).toBe('chat-messages-team-b');
    });
  });

  // ── PresenceGroup path ─────────────────────────────────────────────────────

  describe('PresenceGroup config', () => {
    it('operator publishes PresenceGroup config → gateway registers channel with presence defaults', async () => {
      const manifest = makeManifest('PresenceGroup', 'orgiq', 'workspace', {
        channel: 'workspace',
        childRealtimeChannel: 'workspace-channel',
        heartbeatInterval: 15000,
        staleTimeout: 45000,
      });

      await publisher.publish('feature.presence-group.orgiq.workspace', manifest);

      await waitFor(() => messageRouter.getChannelConfig('workspace') !== null);

      const cfg = messageRouter.getChannelConfig('workspace');
      expect(cfg).toMatchObject({
        name: 'workspace',
        enabled: true,
        persistence: 'none',
        permissions: { publishers: ['role:service'], subscribers: ['role:member'] },
      });
    });
  });

  // ── Topic naming alignment gate ────────────────────────────────────────────

  describe('Topic naming alignment (regression gate)', () => {
    it('pattern subscriber receives messages matching the pattern', async () => {
      const received = [];
      const pubSub = makePubSub(server, 'alignment-test');
      await pubSub.start();
      await new Promise(r => setImmediate(r));

      const subId = pubSub.subscribePattern('test.channel.match.*', (_topic, payload) => {
        received.push(payload);
      });
      await new Promise(r => setImmediate(r));

      // Publish to a topic that matches the pattern
      await pubSub.publish('test.channel.match.specific-name', { test: true });
      await waitFor(() => received.length > 0, 1000);

      expect(received).toHaveLength(1);
      expect(received[0]).toEqual(expect.objectContaining({ test: true }));

      pubSub.unsubscribePattern(subId);
      await pubSub.stop();
    });

    it('exact subscribe does NOT match per-CR topics (confirms old bug was real)', async () => {
      // Prove that exact subscribe('feature.realtime-channel.*') would NOT
      // receive a publish to 'feature.realtime-channel.default.my-room'.
      // This confirms the subscribePattern fix was necessary.
      const received = [];
      const pubSub = makePubSub(server, 'exact-bug-test');
      await pubSub.start();
      await new Promise(r => setImmediate(r));

      // Old (broken) approach: exact subscribe to the wildcard literal
      const subId = pubSub.subscribe('feature.realtime-channel.*', (_topic, payload) => {
        received.push(payload);
      });
      await new Promise(r => setImmediate(r));

      // New operator publishes to per-CR topic
      await pubSub.publish('feature.realtime-channel.default.my-room', { test: true });

      // Nothing delivered — confirms the old bug was silent
      await new Promise(r => setTimeout(r, 100));
      expect(received).toHaveLength(0);

      pubSub.unsubscribe(subId);
      await pubSub.stop();
    });

    it('subscribePattern DOES match per-CR topics (confirms the fix works)', async () => {
      const received = [];
      const pubSub = makePubSub(server, 'pattern-fix-test');
      await pubSub.start();
      await new Promise(r => setImmediate(r));

      // New (fixed) approach: pattern subscribe
      const subId = pubSub.subscribePattern('feature.realtime-channel.*', (_topic, payload) => {
        received.push(payload);
      });
      await new Promise(r => setImmediate(r));

      await pubSub.publish('feature.realtime-channel.default.my-room', { test: true });
      await waitFor(() => received.length > 0, 1000);

      expect(received).toHaveLength(1);
      expect(received[0]).toEqual(expect.objectContaining({ test: true }));

      pubSub.unsubscribePattern(subId);
      await pubSub.stop();
    });
  });
});
