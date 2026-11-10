// test/services/presence-authoritative-read.test.js
/**
 * Authoritative-read tests for PresenceService.
 *
 * Phase 58 / M3 prep: under WSG_PRESENCE_REGISTRY_AUTHORITATIVE (or the
 * `opts.authoritativeReads` ctor flag) the read paths in handleGetPresence
 * consult the EntityRegistry first and fall back to the in-memory maps only
 * when the registry returns no result. Writes ALWAYS dual-write (Maps +
 * registry) regardless of the flag — verified separately by
 * presence-shadow-write.test.js.
 *
 * On a single-node gateway the registry IS the authoritative store for
 * that node, so flag-ON read results MUST equal flag-OFF read results
 * byte-for-byte. The third test confirms the fallback path: when the
 * registry is unwired or returns nothing, reads still succeed via the
 * in-memory map.
 */

const PresenceService = require('../../src/realtime-fanout/presence-service');

class MockMessageRouter {
    constructor() {
        this.redisAvailable = true;
        this.sentMessages = [];
        this.channelMessages = [];
    }
    async sendToChannel(channel, message, excludeClientId) {
        this.channelMessages.push({ channel, message, excludeClientId });
    }
    async subscribeToChannel() {}
    async unsubscribeFromChannel() {}
    // NFR #153: the reader is an admin on these rosters; `get {targetClientId}`
    // answers only through a channel the caller is subscribed to.
    // Other connections carry their own authenticated identity (client-B -> user-B);
    // the frame's metadata.userId is never the source of truth.
    getClientData(clientId) { return { userContext: { userId: clientId === 'reader-client' ? 'reader' : String(clientId).replace(/^client-/, 'user-'), isAdmin: true, channels: [] }, channels: ['presence:general', 'presence:room-42', 'presence:x'] }; }
    checkChannel() { return true; } // these harnesses are not about channel authorization
    sendToClient(clientId, message) {
        this.sentMessages.push({ clientId, message });
    }
}

class MockNodeManager {
    get nodeId() { return 'node-1'; }
}

class SilentLogger {
    constructor() { this.warns = []; }
    debug() {}
    info() {}
    warn(msg, ...args) { this.warns.push({ msg, args }); }
    error() {}
}

/**
 * Mock CrdtEntityRegistry-shaped store. proposeEntity / updateEntity write
 * to an internal map; getEntity / getEntitiesByPrefix serve reads. Mirrors
 * the contract used in production. EntityRecord shape matches DC's
 * cluster/entity/types.ts — most importantly metadata is an arbitrary
 * object that we round-trip verbatim.
 */
function makeMockRegistry() {
    const entries = new Map(); // entityId -> { entityId, ownerNodeId, metadata, lastUpdated }
    return {
        async proposeEntity(entityId, metadata) {
            if (entries.has(entityId)) {
                const err = new Error(`Entity ${entityId} already exists`);
                err.name = 'EntityAlreadyExistsError';
                throw err;
            }
            const record = {
                entityId,
                ownerNodeId: 'node-1',
                metadata: { ...metadata },
                lastUpdated: Date.now(),
            };
            entries.set(entityId, record);
            return record;
        },
        async updateEntity(entityId, metadata) {
            const prev = entries.get(entityId);
            const merged = { ...(prev && prev.metadata), ...metadata };
            const record = {
                entityId,
                ownerNodeId: 'node-1',
                metadata: merged,
                lastUpdated: Date.now(),
            };
            entries.set(entityId, record);
            return record;
        },
        async releaseEntity(entityId) { entries.delete(entityId); },
        getEntity(entityId) { return entries.get(entityId) || null; },
        getEntitiesByPrefix(prefix) {
            const out = [];
            for (const [id, rec] of entries) {
                if (id.startsWith(prefix)) out.push(rec);
            }
            return out;
        },
        _entries: entries,
    };
}

/**
 * Drive the read by capturing what handleGetPresence sends back to the
 * caller via the mock router (the service does not return the data
 * directly).
 */
async function readPresence(svc, router, params) {
    router.sentMessages.length = 0;
    await svc.handleGetPresence('reader-client', params);
    const last = router.sentMessages[router.sentMessages.length - 1];
    return last && last.message;
}

describe('PresenceService authoritative-read flag (WSG_PRESENCE_REGISTRY_AUTHORITATIVE)', () => {
    let messageRouter;
    let logger;
    let registry;
    let svc;

    beforeEach(() => {
        messageRouter = new MockMessageRouter();
        logger = new SilentLogger();
        registry = makeMockRegistry();
        svc = new PresenceService(
            messageRouter,
            new MockNodeManager(),
            logger,
            null,
            { presenceRegistry: registry, authoritativeReads: false }
        );
    });

    afterEach(async () => {
        if (svc) await svc.shutdown();
    });

    test('flag OFF: read returns the in-memory Map result (existing behaviour)', async () => {
        await svc.handleSetPresence('client-A', {
            status: 'online',
            metadata: { userId: 'user-A' },
            channels: ['general'],
        });

        // Wipe the registry to prove the read does NOT touch it.
        registry._entries.clear();

        const reply = await readPresence(svc, messageRouter, { targetClientId: 'client-A' });
        expect(reply).toBeTruthy();
        expect(reply.action).toBe('presence');
        expect(reply.data).toBeTruthy();
        expect(reply.data.clientId).toBe('client-A');
        expect(reply.data.status).toBe('online');
        // Came from the Map, not the (empty) registry.
        expect(svc.clientPresence.has('client-A')).toBe(true);
    });

    test('flag ON: read returns registry result and matches flag-OFF parity (single-node)', async () => {
        // Capture the flag-OFF result first.
        await svc.handleSetPresence('client-B', {
            status: 'online',
            metadata: { userId: 'someone-else', display: 'B' }, // spoofed; must not be honoured
            channels: ['room-42'],
        });
        const flagOff = await readPresence(svc, messageRouter, { targetClientId: 'client-B' });

        // Flip the flag and read again — must equal the prior result.
        svc.setAuthoritativeReads(true);
        const flagOn = await readPresence(svc, messageRouter, { targetClientId: 'client-B' });

        expect(flagOn).toBeTruthy();
        expect(flagOn.action).toBe('presence');
        expect(flagOn.data).toEqual(flagOff.data);
        expect(flagOn.data.status).toBe('online');
        // Authenticated identity of client-B's socket.
        expect(flagOn.data.metadata.userId).toBe('user-B');
        expect(flagOn.data.metadata.userId).not.toBe('someone-else');
        expect(flagOn.data.channels).toEqual(['room-42']);

        // Channel-scoped read also goes through the registry under flag-ON.
        const channelOn = await readPresence(svc, messageRouter, { channel: 'room-42' });
        expect(Array.isArray(channelOn.data)).toBe(true);
        expect(channelOn.data.length).toBe(1);
        expect(channelOn.data[0].clientId).toBe('client-B');
    });

    test('flag ON, registry returns nothing: falls back to the Map (resilience)', async () => {
        await svc.handleSetPresence('client-C', {
            status: 'online',
            metadata: {},
            channels: ['general'],
        });

        // Flip flag ON and wipe the registry to simulate a registry miss
        // (e.g. the entry was never replicated to this fanout replica
        // yet, or TTL-expired). The Map MUST still serve the read.
        svc.setAuthoritativeReads(true);
        registry._entries.clear();

        const targetReply = await readPresence(svc, messageRouter, { targetClientId: 'client-C' });
        expect(targetReply).toBeTruthy();
        expect(targetReply.action).toBe('presence');
        expect(targetReply.data).toBeTruthy();
        expect(targetReply.data.clientId).toBe('client-C');
        expect(targetReply.data.status).toBe('online');

        const channelReply = await readPresence(svc, messageRouter, { channel: 'general' });
        expect(Array.isArray(channelReply.data)).toBe(true);
        expect(channelReply.data.length).toBe(1);
        expect(channelReply.data[0].clientId).toBe('client-C');
    });

    test('flag ON with throwing registry: fallback path swallows the error and serves the Map', async () => {
        await svc.handleSetPresence('client-D', {
            status: 'away',
            metadata: {},
            channels: ['x'],
        });

        // Replace the registry with one whose getEntity / getEntitiesByPrefix
        // throw. Writes already succeeded against the prior registry, so the
        // Map is populated; the throw on read MUST NOT propagate.
        const throwing = {
            async proposeEntity() { throw new Error('boom'); },
            async updateEntity() { throw new Error('boom'); },
            async releaseEntity() { throw new Error('boom'); },
            getEntity() { throw new Error('boom'); },
            getEntitiesByPrefix() { throw new Error('boom'); },
        };
        svc.setPresenceRegistry(throwing);
        svc.setAuthoritativeReads(true);

        const reply = await readPresence(svc, messageRouter, { targetClientId: 'client-D' });
        expect(reply).toBeTruthy();
        expect(reply.data.clientId).toBe('client-D');
        expect(reply.data.status).toBe('away');

        const channelReply = await readPresence(svc, messageRouter, { channel: 'x' });
        expect(Array.isArray(channelReply.data)).toBe(true);
        expect(channelReply.data.length).toBe(1);

        // Logger captured the registry warnings (visibility requirement).
        expect(logger.warns.length).toBeGreaterThan(0);
    });
});

describe('PresenceService authoritative-read flag default (env var)', () => {
    const ORIGINAL = process.env.WSG_PRESENCE_REGISTRY_AUTHORITATIVE;
    afterEach(() => {
        if (ORIGINAL === undefined) delete process.env.WSG_PRESENCE_REGISTRY_AUTHORITATIVE;
        else process.env.WSG_PRESENCE_REGISTRY_AUTHORITATIVE = ORIGINAL;
    });

    // PR-W2.3 (2026-05-28): default flipped ON. Unset env now resolves to
    // authoritative-reads=true. Kill-switch is the explicit "false" string.
    test('defaults to true when env var is unset', () => {
        delete process.env.WSG_PRESENCE_REGISTRY_AUTHORITATIVE;
        const svc = new PresenceService(
            new MockMessageRouter(),
            new MockNodeManager(),
            new SilentLogger()
        );
        expect(svc.authoritativeReads).toBe(true);
        return svc.shutdown();
    });

    test('kill-switch: env="false" rolls back to in-memory-only reads', () => {
        process.env.WSG_PRESENCE_REGISTRY_AUTHORITATIVE = 'false';
        const svc = new PresenceService(
            new MockMessageRouter(),
            new MockNodeManager(),
            new SilentLogger()
        );
        expect(svc.authoritativeReads).toBe(false);
        return svc.shutdown();
    });

    test('reads the env var when no explicit ctor option is provided', () => {
        process.env.WSG_PRESENCE_REGISTRY_AUTHORITATIVE = 'true';
        const svc = new PresenceService(
            new MockMessageRouter(),
            new MockNodeManager(),
            new SilentLogger()
        );
        expect(svc.authoritativeReads).toBe(true);
        return svc.shutdown();
    });
});
