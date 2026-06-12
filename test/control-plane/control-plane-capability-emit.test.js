'use strict';
// test/control-plane/control-plane-capability-emit.test.js
//
// Verifies the onCapabilityChange hook added to GatewayControlPlane: when a
// CRD config (RealtimeChannel / ChatRoom / PresenceGroup) is applied, the
// subscriber invokes onCapabilityChange so server.ts can broadcast a
// capability:updated frame (un-betas useCapability).
//
// Uses the same real-DC + FakeRedis round-trip harness as
// capability-platform-e2e.test.js (the jest.mock('distributed-core') path does
// NOT work here because the subscriber resolves a nested
// src/node_modules/distributed-core copy distinct from the test's top-level
// one). Driving the real ControlPlaneChannel is the robust approach.

const EventEmitter = require('events');
const { ControlPlaneChannel, RedisPubSubManager } = require('distributed-core');
const { GatewayControlPlane } = require('../../src/control-plane/control-plane-subscriber');

// ── FakeRedis (psubscribe-capable) — copied from capability-platform-e2e ──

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
        for (const entry of set) { if (entry.listener === listener) { set.delete(entry); break; } }
        if (set.size === 0) this._patternListeners.delete(pattern);
    }
    publish(channel, message) {
        let count = 0;
        const exact = this._exactListeners.get(channel);
        if (exact) for (const l of exact) { try { l(message, channel); } catch { /* swallow */ } count++; }
        for (const [, entries] of this._patternListeners) {
            for (const entry of entries) {
                if (entry.regex.test(channel)) { try { entry.listener(message, channel); } catch { /* swallow */ } count++; }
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
    async connect() { this.isOpen = true; setImmediate(() => this.emit('ready')); }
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
            for (const [p, ls] of this._patternListeners) for (const l of ls) this._server.unregisterPattern(p, l);
            this._patternListeners.clear();
            return;
        }
        const ls = this._patternListeners.get(pattern);
        if (ls) { for (const l of ls) this._server.unregisterPattern(pattern, l); this._patternListeners.delete(pattern); }
    }
    async quit() { await this.unsubscribe(); await this.punsubscribe(); this.isOpen = false; return 'OK'; }
}

class FakeRedisStore {
    constructor() { this._counters = new Map(); this._strings = new Map(); this._lists = new Map(); }
    async incr(key) { const v = (this._counters.get(key) ?? 0) + 1; this._counters.set(key, v); return v; }
    async set(key, value) { this._strings.set(key, value); return 'OK'; }
    async get(key) { return this._strings.get(key) ?? null; }
    async lpush(key, ...values) { const list = this._lists.get(key) ?? []; list.unshift(...values); this._lists.set(key, list); return list.length; }
    async lrange(key, start, stop) { const list = this._lists.get(key) ?? []; return stop < 0 ? list.slice(start) : list.slice(start, stop + 1); }
    async ltrim(key, start, stop) { const list = this._lists.get(key) ?? []; this._lists.set(key, stop < 0 ? list.slice(start) : list.slice(start, stop + 1)); return 'OK'; }
}

class NoopLogger { debug() {} info() {} warn() {} error() {} }

function makePubSub(server, nodeId) {
    return new RedisPubSubManager({ localNodeId: nodeId, createClient: () => new FakeRedisClient(server) });
}

function makeManifest(kind, namespace, name, spec) {
    return { kind, namespace, name, spec, schemaFingerprint: `fp-${name}` };
}

async function waitFor(predicate, timeoutMs = 2000) {
    const deadline = Date.now() + timeoutMs;
    while (Date.now() < deadline) {
        if (await predicate()) return;
        await new Promise((r) => setTimeout(r, 10));
    }
    throw new Error('waitFor: timed out');
}

// ---------------------------------------------------------------------------

describe('GatewayControlPlane — onCapabilityChange emission (real round-trip)', () => {
    let server, store, publisher, gateway, captured;

    beforeEach(async () => {
        server = new FakeRedisServer();
        store = new FakeRedisStore();
        captured = [];

        gateway = new GatewayControlPlane({
            pubSub: makePubSub(server, 'gateway-test'),
            redisClient: store,
            nodeId: 'gateway-test',
            messageRouter: { registerChannelConfig: jest.fn() },
            logger: new NoopLogger(),
            onCapabilityChange: (change) => { captured.push(change); },
        });
        await gateway.start();

        publisher = new ControlPlaneChannel({
            pubSub: makePubSub(server, 'operator-test'),
            redisStore: store,
            localNodeId: 'operator-test',
        });
        await publisher.start();

        await new Promise((r) => setImmediate(r));
        await new Promise((r) => setImmediate(r));
        await new Promise((r) => setImmediate(r));
    });

    afterEach(async () => {
        await gateway.stop().catch(() => {});
        if (publisher) await publisher.stop().catch(() => {});
    });

    it('RealtimeChannel apply → capability:updated change (enabled:true, channel=name)', async () => {
        await publisher.publish(
            'feature.realtime-channel.default.chat-room',
            makeManifest('RealtimeChannel', 'default', 'chat-room', {
                channelName: 'chat-room',
                permissions: { publishers: ['role:member'] },
                persistence: { backend: 'none' },
            }),
        );

        await waitFor(() => captured.length > 0);
        expect(captured[0]).toEqual(
            expect.objectContaining({
                name: 'chat-room',
                enabled: true,
                channel: 'chat-room',
                metadata: expect.objectContaining({ kind: 'realtime-channel' }),
            }),
        );
    });

    it('ChatRoom apply → capability:updated change with kind chat-room', async () => {
        await publisher.publish(
            'feature.chat-room.orgiq.general',
            makeManifest('ChatRoom', 'orgiq', 'general', {
                channel: 'general',
                permissions: {},
                persistence: { backend: 'ddb' },
            }),
        );

        await waitFor(() => captured.some((c) => c.name === 'general'));
        const change = captured.find((c) => c.name === 'general');
        expect(change).toEqual(
            expect.objectContaining({ name: 'general', enabled: true, channel: 'general', metadata: expect.objectContaining({ kind: 'chat-room' }) }),
        );
    });

    it('PresenceGroup apply → capability:updated change with kind presence-group', async () => {
        await publisher.publish(
            'feature.presence-group.orgiq.workspace',
            makeManifest('PresenceGroup', 'orgiq', 'workspace', { channel: 'workspace' }),
        );

        await waitFor(() => captured.some((c) => c.name === 'workspace'));
        const change = captured.find((c) => c.name === 'workspace');
        expect(change).toEqual(
            expect.objectContaining({ name: 'workspace', enabled: true, channel: 'workspace', metadata: expect.objectContaining({ kind: 'presence-group' }) }),
        );
    });
});
