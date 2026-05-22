'use strict';
// test/control-plane/capability-platform-e2e.test.js
//
// This test is the "definition of done" for capability-platform wire-up.
//
// AUDIT GAP CLOSED: Every prior "e2e" test stubbed the ControlPlaneChannel
// with an in-memory Map.  This test exercises the full stack:
//
//   real FakeRedisServer
//     → real RedisPubSubManager (both operator + gateway share one server)
//       → real ControlPlaneChannel.publish()
//         → real ControlPlaneChannel.subscribe() on the gateway side
//           → real GatewayControlPlane handler
//             → real MessageRouter.registerChannelConfig()  (RealtimeChannel path)
//             → real ChannelAwareChatStore.registerChannelTable()  (ChatRoom path)
//               → per-channel routing: writes go to the correct DDB table
//
// The wire mismatches that motivated this test (subscribe vs subscribePattern,
// topic naming drift, ChatRoom topic never subscribed) would ALL have been
// caught here before going undetected.
//
// PENDING SIBLING FIXES (Wave 15):
//   1. GatewayControlPlane must accept a `chatStore` option and subscribe to
//      'feature.chat-room.*' topic, calling chatStore.registerChannelTable()
//      when a ChatRoom CR config arrives.
//   2. The ChatRoom subscription topic must match what the operator publishes
//      ('feature.chat-room.*' literal string used as exact key today, or
//      subscribePattern once DC upgrades to a version that exposes it).
//
// Tests marked "PENDING SIBLING FIX" currently FAIL because GatewayControlPlane
// does not yet subscribe to ChatRoom configs or accept a chatStore dependency.
// The RealtimeChannel tests (no such label) pass today — they validate the
// existing wire is intact and serves as regression coverage.
//
// As of 2026-05-22: pending fixes from Wave 15 agents (gateway-side ChatRoom
// subscription + per-channel ChatStore wiring).
//
// Usage:
//   NODE_OPTIONS=--max-old-space-size=2048 \
//     npx jest test/control-plane/capability-platform-e2e --maxWorkers=2 --bail=1

const EventEmitter = require('events');
const { ControlPlaneChannel, RedisPubSubManager } = require('distributed-core');
const { GatewayControlPlane } = require('../../src/control-plane/control-plane-subscriber');
const MessageRouter = require('../../src/core/message-router');

// ---------------------------------------------------------------------------
// Fake in-memory Redis infrastructure (identical to end-to-end-m2.test.js —
// kept inline so this file is self-contained and the test story is readable).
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

// In-memory implementation of the ControlPlaneRedisStore interface
// (version counters + snapshot cache + ack list).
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
// InMemoryChannelAwareChatStore
//
// Minimal test double for ChannelAwareChatStore.  Does NOT import the real
// class (which requires DdbChatStore + DynamoDB client) — instead it exposes
// the same public surface (registerChannelTable, unregisterChannel,
// putMessage, listMessages) plus test-inspection helpers.
//
// This is the "fake DDB" backing that lets us assert:
//   - Which table a write was routed to.
//   - Which channel→table mappings were registered by the control-plane.
// ---------------------------------------------------------------------------

class InMemoryChannelAwareChatStore {
  constructor({ defaultTableName } = {}) {
    this._defaultTableName = defaultTableName ?? 'chat-messages';
    // channel -> tableName
    this._channelToTable = new Map();
    // tableName -> [message, ...]
    this._tables = new Map();
  }

  // Called by GatewayControlPlane when a ChatRoom CR config arrives.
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

  // ── Test inspection helpers ──────────────────────────────────────────────

  /** Return the DDB table name registered for `channel`, or undefined. */
  getTableForChannel(channel) {
    return this._channelToTable.get(channel);
  }

  /** Return all messages stored in `tableName` (for table-routing assertions). */
  _inspectTable(tableName) {
    return this._tables.get(tableName) ?? [];
  }

  /** Clear all state between tests. */
  _reset() {
    this._channelToTable.clear();
    this._tables.clear();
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
  throw new Error('waitFor: timed out after ' + timeoutMs + 'ms');
}

// Topic keys — ControlPlaneChannel uses these literal strings as the Redis
// pub/sub channel (with a 'cp:' prefix added by the channel internally).
// The '*' suffix is a naming convention for "wildcard namespace" but the
// current DC build treats this as an EXACT key, not a glob.
const REALTIME_CHANNEL_TOPIC = 'feature.realtime-channel.*';
const CHAT_ROOM_TOPIC = 'feature.chat-room.*';

// ---------------------------------------------------------------------------
// Test suite
// ---------------------------------------------------------------------------

describe('Capability platform — real round-trip (no ControlPlaneClient stub)', () => {
  let server;   // shared FakeRedisServer
  let store;    // shared FakeRedisStore (snapshot + ack persistence)
  let publisher;        // ControlPlaneChannel acting as the operator
  let gateway;          // GatewayControlPlane acting as the gateway node
  let messageRouter;
  let chatStore;

  beforeEach(async () => {
    server = new FakeRedisServer();
    store  = new FakeRedisStore();

    messageRouter = new MessageRouter(
      makeNodeManager(),
      null, // redisPublisher — unused for this test
      null, // redisSubscriber — unused for this test
      new NoopLogger(),
    );

    chatStore = new InMemoryChannelAwareChatStore({ defaultTableName: 'chat-messages' });

    // Gateway side: its own pubSub connection to the shared in-memory server.
    const gatewayPubSub = makePubSub(server, 'gateway-test');
    gateway = new GatewayControlPlane({
      pubSub: gatewayPubSub,
      redisClient: store,
      nodeId: 'gateway-test',
      messageRouter,
      // PENDING SIBLING FIX: GatewayControlPlane must accept and wire chatStore.
      // When the fix lands, passing chatStore here causes the control-plane to
      // subscribe to 'feature.chat-room.*' and call
      // chatStore.registerChannelTable(channel, tableName) on receipt.
      chatStore,
      logger: new NoopLogger(),
    });
    await gateway.start();

    // Operator side: separate pubSub on the same server.
    const operatorPubSub = makePubSub(server, 'operator-test');
    publisher = new ControlPlaneChannel({
      pubSub: operatorPubSub,
      redisStore: store,
      localNodeId: 'operator-test',
    });
    await publisher.start();

    // Allow setImmediate-based 'ready' events to fire before any test publishes.
    await new Promise(r => setImmediate(r));
    await new Promise(r => setImmediate(r));
  });

  afterEach(async () => {
    await gateway.stop().catch(() => {});
    await publisher.stop().catch(() => {});
  });

  // ─────────────────────────────────────────────────────────────────────────
  // RealtimeChannel path — exercises the existing wire.
  // These tests should PASS today (same path as end-to-end-m2.test.js).
  // They are included here so the full capability-platform story is in one
  // file and regressions on the existing wire are caught alongside new gaps.
  // ─────────────────────────────────────────────────────────────────────────

  describe('RealtimeChannel config (existing wire — must pass today)', () => {
    it('operator publishes RealtimeChannel config → gateway registers it on messageRouter', async () => {
      const config = {
        name: 'chat-test-room',
        enabled: true,
        permissions: { publishers: ['role:member'], subscribers: ['role:member'] },
        persistence: 'ddb',
        maxHistory: 100,
      };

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

    it('multiple subsequent publishes update the registered config (last-writer-wins)', async () => {
      const base = {
        name: 'chat-versioned',
        enabled: true,
        permissions: { publishers: ['role:member'], subscribers: ['role:member'] },
        persistence: 'none',
      };

      await publisher.publish(REALTIME_CHANNEL_TOPIC, base);
      await waitFor(() => messageRouter.getChannelConfig('chat-versioned') !== null);

      const v2 = { ...base, permissions: { publishers: ['role:admin'], subscribers: ['role:member'] } };
      await publisher.publish(REALTIME_CHANNEL_TOPIC, v2);
      await waitFor(() => {
        const c = messageRouter.getChannelConfig('chat-versioned');
        return c !== null && c.permissions.publishers[0] === 'role:admin';
      });

      expect(messageRouter.getChannelConfig('chat-versioned').permissions.publishers)
        .toEqual(['role:admin']);
    });

    it('gateway returns ack with status=applied after successful registration', async () => {
      const config = {
        name: 'chat-ack',
        enabled: true,
        permissions: {},
        persistence: 'none',
      };

      await publisher.publish(REALTIME_CHANNEL_TOPIC, config);
      await waitFor(() => messageRouter.getChannelConfig('chat-ack') !== null);

      // Give the ack-routing a tick to persist.
      await new Promise(r => setTimeout(r, 50));

      const acks = await publisher.listAcks(REALTIME_CHANNEL_TOPIC);
      expect(acks.length).toBeGreaterThan(0);
      const gwAck = acks.find(a => a.subscriberNodeId === 'gateway-test');
      expect(gwAck).toBeDefined();
      expect(gwAck.status).toBe('applied');
      expect(gwAck.appliedVersion).toBeGreaterThan(0);
    });

    it('late-joining gateway catches up to existing snapshot on subscribe', async () => {
      const config = {
        name: 'chat-room-late',
        enabled: true,
        permissions: { publishers: ['role:admin'] },
        persistence: 'redis',
      };

      // Publish BEFORE the second gateway starts.
      await publisher.publish(REALTIME_CHANNEL_TOPIC, config);
      await waitFor(() => messageRouter.getChannelConfig('chat-room-late') !== null);

      // Second gateway — fresh pubSub but shared store (can read the snapshot).
      const messageRouter2 = new MessageRouter(
        makeNodeManager(), null, null, new NoopLogger(),
      );
      const chatStore2 = new InMemoryChannelAwareChatStore({ defaultTableName: 'chat-messages' });
      const gateway2 = new GatewayControlPlane({
        pubSub: makePubSub(server, 'gateway-test-2'),
        redisClient: store,
        nodeId: 'gateway-test-2',
        messageRouter: messageRouter2,
        chatStore: chatStore2,
        logger: new NoopLogger(),
      });
      await gateway2.start();

      // Catch-up is synchronous inside ControlPlaneChannel.subscribe().
      expect(messageRouter2.getChannelConfig('chat-room-late')).not.toBeNull();
      expect(messageRouter2.getChannelConfig('chat-room-late')).toEqual(
        expect.objectContaining({ name: 'chat-room-late', persistence: 'redis' }),
      );

      await gateway2.stop();
    });
  });

  // ─────────────────────────────────────────────────────────────────────────
  // ChatRoom config path — PENDING SIBLING FIX
  //
  // These tests validate that GatewayControlPlane, when given a chatStore,
  // subscribes to 'feature.chat-room.*' and calls
  // chatStore.registerChannelTable(channel, tableName) on receipt.
  //
  // Currently FAILING because GatewayControlPlane:
  //   a) does not accept a chatStore option, and
  //   b) does not subscribe to the 'feature.chat-room.*' topic.
  //
  // When the sibling Wave 15 fix lands (GatewayControlPlane chatStore wiring),
  // these tests must pass without modification.
  // ─────────────────────────────────────────────────────────────────────────

  describe('ChatRoom config — PENDING SIBLING FIX: GatewayControlPlane must subscribe to feature.chat-room.*', () => {
    it('operator publishes ChatRoom config → gateway registers per-channel DDB table', async () => {
      // Operator publishes a ChatRoom CR config specifying a per-channel table.
      await publisher.publish(CHAT_ROOM_TOPIC, {
        channel: 'chat:orgiq:general',
        eventBundle: 'chat@1.0.0',
        persistence: {
          backend: 'ddb',
          tableName: 'chat-messages-orgiq-general',
          retentionDays: 90,
        },
        permissions: { publishers: ['role:member'], subscribers: ['role:member'] },
      });

      // Wait for gateway to process the ChatRoom config.
      await waitFor(() =>
        chatStore.getTableForChannel('chat:orgiq:general') !== undefined,
      );

      // The gateway must have registered the per-channel table.
      expect(chatStore.getTableForChannel('chat:orgiq:general'))
        .toBe('chat-messages-orgiq-general');
    });

    it('writes to a configured channel go to the per-channel table, not the global default', async () => {
      // Setup: operator registers a per-channel table.
      await publisher.publish(CHAT_ROOM_TOPIC, {
        channel: 'chat:orgiq:general',
        eventBundle: 'chat@1.0.0',
        persistence: {
          backend: 'ddb',
          tableName: 'chat-messages-orgiq-general',
        },
        permissions: { publishers: ['*'], subscribers: ['*'] },
      });

      await waitFor(() =>
        chatStore.getTableForChannel('chat:orgiq:general') !== undefined,
      );

      // Write a message to the configured channel.
      await chatStore.putMessage({
        channel: 'chat:orgiq:general',
        messageId: 'msg-1',
        clientId: 'user-1',
        message: 'hello from orgiq general',
        timestamp: '2026-05-22T00:00:00Z',
      });

      // Message must appear in the per-channel table.
      const customTableRows = chatStore._inspectTable('chat-messages-orgiq-general');
      expect(customTableRows).toHaveLength(1);
      expect(customTableRows[0].message).toBe('hello from orgiq general');

      // Global default table must be empty (no write leaked there).
      const defaultTableRows = chatStore._inspectTable('chat-messages');
      expect(defaultTableRows).toHaveLength(0);
    });

    it('writes to an unconfigured channel fall back to the global default table', async () => {
      // No ChatRoom CR published for 'chat:unconfigured' — writes must fall
      // through to the default table.
      await chatStore.putMessage({
        channel: 'chat:unconfigured',
        messageId: 'msg-fallback',
        clientId: 'user-2',
        message: 'fallback message',
        timestamp: '2026-05-22T00:00:00Z',
      });

      const defaultTableRows = chatStore._inspectTable('chat-messages');
      expect(defaultTableRows).toHaveLength(1);
      expect(defaultTableRows[0].message).toBe('fallback message');
    });

    it('multiple ChatRoom configs do not overwrite each other (per-channel isolation)', async () => {
      // Register two different rooms to two different tables.
      await publisher.publish(CHAT_ROOM_TOPIC, {
        channel: 'chat:team-a:general',
        persistence: { backend: 'ddb', tableName: 'chat-messages-team-a' },
        permissions: {},
      });
      await publisher.publish(CHAT_ROOM_TOPIC, {
        channel: 'chat:team-b:announcements',
        persistence: { backend: 'ddb', tableName: 'chat-messages-team-b' },
        permissions: {},
      });

      await waitFor(() =>
        chatStore.getTableForChannel('chat:team-a:general') !== undefined &&
        chatStore.getTableForChannel('chat:team-b:announcements') !== undefined,
      );

      expect(chatStore.getTableForChannel('chat:team-a:general')).toBe('chat-messages-team-a');
      expect(chatStore.getTableForChannel('chat:team-b:announcements')).toBe('chat-messages-team-b');

      // Writes are isolated.
      await chatStore.putMessage({ channel: 'chat:team-a:general', messageId: 'a1', clientId: 'u1', message: 'team-a msg', timestamp: new Date().toISOString() });
      await chatStore.putMessage({ channel: 'chat:team-b:announcements', messageId: 'b1', clientId: 'u2', message: 'team-b msg', timestamp: new Date().toISOString() });

      expect(chatStore._inspectTable('chat-messages-team-a')).toHaveLength(1);
      expect(chatStore._inspectTable('chat-messages-team-b')).toHaveLength(1);
      expect(chatStore._inspectTable('chat-messages')).toHaveLength(0);
    });

    it('late-joining gateway catches up to ChatRoom snapshot on subscribe', async () => {
      // Operator publishes BEFORE second gateway starts.
      await publisher.publish(CHAT_ROOM_TOPIC, {
        channel: 'chat:early',
        persistence: { backend: 'ddb', tableName: 'chat-messages-early' },
        permissions: {},
      });

      // Wait for first gateway to process and persist snapshot.
      await waitFor(() =>
        chatStore.getTableForChannel('chat:early') !== undefined,
      );

      // Spin up a fresh gateway — it must catch up via snapshot.
      const chatStore2 = new InMemoryChannelAwareChatStore({ defaultTableName: 'chat-messages' });
      const gateway2 = new GatewayControlPlane({
        pubSub: makePubSub(server, 'gateway-test-3'),
        redisClient: store, // shared store → has the snapshot
        nodeId: 'gateway-test-3',
        messageRouter: new MessageRouter(makeNodeManager(), null, null, new NoopLogger()),
        chatStore: chatStore2,
        logger: new NoopLogger(),
      });
      await gateway2.start();

      // Catch-up is synchronous (snapshot read during subscribe()).
      expect(chatStore2.getTableForChannel('chat:early')).toBe('chat-messages-early');

      await gateway2.stop();
    });
  });

  // ─────────────────────────────────────────────────────────────────────────
  // Topic naming alignment gate
  //
  // This test documents the EXACT Redis channel keys that must match between
  // operator publish and gateway subscribe.  If either side drifts, this test
  // catches it immediately — it's the "canary in the coal mine" for topic
  // naming bugs that the previous stub-based tests could never detect.
  // ─────────────────────────────────────────────────────────────────────────

  describe('Topic naming alignment (regression gate — no stubs)', () => {
    it('RedisPubSubManager routes publish to the exact same key that subscribe registered', async () => {
      // What the test proves: the operator's publish key and the gateway's
      // subscribe key are IDENTICAL.  If one side uses a different string
      // (e.g., 'feature.realtimeChannel.*' vs 'feature.realtime-channel.*'),
      // the message is never delivered and waitFor times out — failing the test.

      // We test this at the RedisPubSubManager level (bypassing
      // ControlPlaneChannel's 'cp:' prefix) to make the assertion direct.
      const received = [];
      const pubSub = makePubSub(server, 'alignment-test');
      await pubSub.start();

      const subId = pubSub.subscribe('feature.realtime-channel.*', (_topic, payload) => {
        received.push(payload);
      });
      await new Promise(r => setImmediate(r)); // let 'ready' fire

      await pubSub.publish('feature.realtime-channel.*', { test: true });
      await waitFor(() => received.length > 0, 1000);

      expect(received).toHaveLength(1);
      expect(received[0]).toEqual(expect.objectContaining({ test: true }));

      pubSub.unsubscribe(subId);
      await pubSub.stop();
    });

    it('mismatched topic names never deliver — documents the class of bug this test catches', async () => {
      // If operator publishes to 'feature.realtime-channel.*' and gateway
      // subscribes to 'feature.realtimeChannel.*' (camelCase bug), the message
      // is never delivered.  This test proves the detection mechanism works.
      const received = [];
      const pubSub = makePubSub(server, 'mismatch-test');
      await pubSub.start();

      // Subscribe to the WRONG key (simulating the bug).
      const subId = pubSub.subscribe('feature.realtimeChannel.*', (_topic, payload) => {
        received.push(payload);
      });
      await new Promise(r => setImmediate(r));

      // Publish to the correct key.
      await pubSub.publish('feature.realtime-channel.*', { test: true });

      // Nothing delivered — the bug is silent without this test.
      await new Promise(r => setTimeout(r, 100));
      expect(received).toHaveLength(0);

      pubSub.unsubscribe(subId);
      await pubSub.stop();
    });
  });
});
