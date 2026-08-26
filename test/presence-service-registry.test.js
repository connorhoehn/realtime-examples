// test/presence-service-registry.test.js
//
// Covers EntityRegistry helper branches not exercised by the existing suites:
//   1. _shadowWritePresence — EntityAlreadyExistsError → updateEntity succeeds (write:ok)
//   2. _shadowWritePresence — EntityAlreadyExistsError → updateEntity also throws (write:fail)
//   3. _shadowReleasePresence — EntityNotFoundError treated as ok (release:ok)
//   4. _readClientPresenceFromRegistry — no getEntity method → null
//   5. _readClientPresenceFromRegistry — record with meta.presence → returned directly
//   6. _readClientPresenceFromRegistry — record without meta.presence → legacy synthesised shape
//   7. _readClientPresenceFromRegistry — getEntity throws → warn + null
//   8. _readChannelPresenceFromRegistry — no getEntitiesByPrefix → null
//   9. _readChannelPresenceFromRegistry — record with meta.presence matching channel → included
//  10. _readChannelPresenceFromRegistry — legacy meta.roomId === channel → synthesised
//  11. _readChannelPresenceFromRegistry — throws → warn + null

'use strict';

jest.mock('../src/observability/metrics', () => ({
    recordPresenceShadow: jest.fn(),
    recordPresenceAction: jest.fn(),
}));
jest.mock('../src/realtime-fanout/authz-interceptor', () => ({
    enforceChannelPermission: jest.fn().mockReturnValue(true),
    AuthzError: class AuthzError extends Error {},
}));

const PresenceService = require('../src/realtime-fanout/presence-service');
const metrics = require('../src/observability/metrics');

class NoopLogger {
    debug() {} info() {} warn() {} error() {}
}
class WarnLogger {
    debug() {} info() {}
    warn = jest.fn();
    error() {}
}

class MockRouter {
    constructor() { this.redisAvailable = false; }
    sendToClient() {}
    async sendToChannel() {}
    async subscribeToChannel() {}
    async unsubscribeFromChannel() {}
    getClientData() { return null; }
}

function makePresenceData(clientId) {
    return {
        clientId,
        status: 'online',
        metadata: { userId: `user-${clientId}` },
        channels: ['room:1'],
        nodeId: 'local',
        timestamp: new Date().toISOString(),
        lastSeen: new Date().toISOString(),
        lastHeartbeat: Date.now(),
    };
}

function makeService(registryOverrides) {
    return new PresenceService(new MockRouter(), null, new NoopLogger(), null, {
        presenceRegistry: registryOverrides,
    });
}

// ─── _shadowWritePresence — EntityAlreadyExists branch ────────────────────────

describe('PresenceService — _shadowWritePresence EntityAlreadyExists', () => {
    afterEach(async () => {
        metrics.recordPresenceShadow.mockClear();
    });

    test('updateEntity success after EntityAlreadyExistsError → records write:ok', async () => {
        const alreadyExists = Object.assign(new Error('already exists'), {
            name: 'EntityAlreadyExistsError',
        });
        const updateEntity = jest.fn().mockResolvedValue(undefined);
        const svc = makeService({
            proposeEntity: jest.fn().mockRejectedValue(alreadyExists),
            updateEntity,
        });
        await svc._shadowWritePresence('c-1', makePresenceData('c-1'));
        expect(updateEntity).toHaveBeenCalledWith(
            'presence:c-1',
            expect.any(Object),
            expect.objectContaining({ ttlMs: expect.any(Number) }),
        );
        expect(metrics.recordPresenceShadow).toHaveBeenCalledWith('write', 'ok');
        await svc.shutdown();
    });

    test('updateEntity throw after EntityAlreadyExistsError → records write:fail and logs warn', async () => {
        const alreadyExists = Object.assign(new Error('already exists'), {
            code: 'ENTITY_ALREADY_EXISTS',
        });
        const updateEntity = jest.fn().mockRejectedValue(new Error('update failed'));
        const logger = new WarnLogger();
        const svc = new PresenceService(new MockRouter(), null, logger, null, {
            presenceRegistry: {
                proposeEntity: jest.fn().mockRejectedValue(alreadyExists),
                updateEntity,
            },
        });
        await svc._shadowWritePresence('c-2', makePresenceData('c-2'));
        expect(metrics.recordPresenceShadow).toHaveBeenCalledWith('write', 'fail');
        expect(logger.warn).toHaveBeenCalledWith(
            expect.stringContaining('updateEntity failed'),
            expect.any(Object),
        );
        await svc.shutdown();
    });
});

// ─── _shadowReleasePresence — EntityNotFound treated as ok ────────────────────

describe('PresenceService — _shadowReleasePresence EntityNotFound', () => {
    afterEach(() => metrics.recordPresenceShadow.mockClear());

    test('EntityNotFoundError from releaseEntity → records release:ok (benign miss)', async () => {
        const notFound = Object.assign(new Error('entity not found'), {
            name: 'EntityNotFoundError',
        });
        const svc = makeService({
            proposeEntity: jest.fn().mockResolvedValue(undefined),
            releaseEntity: jest.fn().mockRejectedValue(notFound),
        });
        await svc._shadowReleasePresence('c-gone');
        expect(metrics.recordPresenceShadow).toHaveBeenCalledWith('release', 'ok');
        await svc.shutdown();
    });

    test('ENTITY_NOT_FOUND code from releaseEntity → records release:ok', async () => {
        const notFound = Object.assign(new Error('entity not found'), {
            code: 'ENTITY_NOT_FOUND',
        });
        const svc = makeService({
            proposeEntity: jest.fn().mockResolvedValue(undefined),
            releaseEntity: jest.fn().mockRejectedValue(notFound),
        });
        await svc._shadowReleasePresence('c-gone2');
        expect(metrics.recordPresenceShadow).toHaveBeenCalledWith('release', 'ok');
        await svc.shutdown();
    });
});

// ─── _readClientPresenceFromRegistry ─────────────────────────────────────────

describe('PresenceService — _readClientPresenceFromRegistry', () => {
    test('returns null when presenceRegistry has no getEntity method', () => {
        const svc = makeService({ proposeEntity: jest.fn() }); // no getEntity
        expect(svc._readClientPresenceFromRegistry('c-1')).toBeNull();
        svc.shutdown();
    });

    test('returns null when getEntity returns null', () => {
        const svc = makeService({
            proposeEntity: jest.fn(),
            getEntity: jest.fn().mockReturnValue(null),
        });
        expect(svc._readClientPresenceFromRegistry('c-1')).toBeNull();
        svc.shutdown();
    });

    test('returns meta.presence directly when present', () => {
        const presence = { clientId: 'c-1', channels: ['room:1'], status: 'online' };
        const svc = makeService({
            proposeEntity: jest.fn(),
            getEntity: jest.fn().mockReturnValue({
                metadata: { presence },
            }),
        });
        const result = svc._readClientPresenceFromRegistry('c-1');
        expect(result).toBe(presence);
        svc.shutdown();
    });

    test('synthesises legacy shape when meta.presence is absent', () => {
        const svc = makeService({
            proposeEntity: jest.fn(),
            getEntity: jest.fn().mockReturnValue({
                entityId: 'presence:c-leg',
                metadata: {
                    roomId: 'room:legacy',
                    metadata: { userId: 'u-leg' },
                    lastHeartbeat: 1000,
                },
            }),
        });
        const result = svc._readClientPresenceFromRegistry('c-leg');
        expect(result).toMatchObject({
            clientId: 'c-leg',
            channels: ['room:legacy'],
        });
        svc.shutdown();
    });

    test('returns null and logs warn when getEntity throws', () => {
        const logger = new WarnLogger();
        const svc = new PresenceService(new MockRouter(), null, logger, null, {
            presenceRegistry: {
                proposeEntity: jest.fn(),
                getEntity: jest.fn(() => { throw new Error('registry crash'); }),
            },
        });
        const result = svc._readClientPresenceFromRegistry('c-crash');
        expect(result).toBeNull();
        expect(logger.warn).toHaveBeenCalledWith(
            expect.stringContaining('registry-read failed'),
            expect.any(Object),
        );
        svc.shutdown();
    });
});

// ─── _readChannelPresenceFromRegistry ────────────────────────────────────────

describe('PresenceService — _readChannelPresenceFromRegistry', () => {
    test('returns null when presenceRegistry has no getEntitiesByPrefix method', () => {
        const svc = makeService({ proposeEntity: jest.fn() }); // no getEntitiesByPrefix
        expect(svc._readChannelPresenceFromRegistry('room:1')).toBeNull();
        svc.shutdown();
    });

    test('includes records whose meta.presence.channels contains the channel', () => {
        const p1 = { clientId: 'c-1', channels: ['room:A'], status: 'online' };
        const p2 = { clientId: 'c-2', channels: ['room:B'], status: 'online' };
        const svc = makeService({
            proposeEntity: jest.fn(),
            getEntitiesByPrefix: jest.fn().mockReturnValue([
                { metadata: { presence: p1 } },
                { metadata: { presence: p2 } },
            ]),
        });
        const result = svc._readChannelPresenceFromRegistry('room:A');
        expect(result).toHaveLength(1);
        expect(result[0]).toBe(p1);
        svc.shutdown();
    });

    test('synthesises legacy shape for records with meta.roomId matching channel', () => {
        const svc = makeService({
            proposeEntity: jest.fn(),
            getEntitiesByPrefix: jest.fn().mockReturnValue([
                {
                    entityId: 'presence:c-leg',
                    metadata: {
                        roomId: 'room:legacy',
                        metadata: { userId: 'u-1' },
                        // Must be recent: stale registry rows are now filtered
                        // out of this read (ghost-roster fix 2026-08-25).
                        lastHeartbeat: Date.now(),
                    },
                },
            ]),
        });
        const result = svc._readChannelPresenceFromRegistry('room:legacy');
        expect(result).toHaveLength(1);
        expect(result[0]).toMatchObject({
            clientId: 'c-leg',
            channels: ['room:legacy'],
        });
        svc.shutdown();
    });

    test('drops registry rows whose heartbeat is past the stale threshold', () => {
        // TTL expiry is lazy/best-effort in every store we run on, so the
        // registry keeps rows for sessions that ended long ago. Serving those
        // back into the subscribe snapshot is what kept dead identities
        // "Online" indefinitely (audit 2026-08-25).
        const svc = makeService({
            proposeEntity: jest.fn(),
            getEntitiesByPrefix: jest.fn().mockReturnValue([
                {
                    entityId: 'presence:c-fresh',
                    metadata: {
                        roomId: 'room:X',
                        metadata: { userId: 'u-fresh' },
                        lastHeartbeat: Date.now(),
                    },
                },
                {
                    entityId: 'presence:c-ghost',
                    metadata: {
                        roomId: 'room:X',
                        metadata: { userId: 'u-ghost' },
                        // PRESENCE_STALE_THRESHOLD_MS (90s) + slack
                        lastHeartbeat: Date.now() - 150_000,
                    },
                },
            ]),
        });
        const result = svc._readChannelPresenceFromRegistry('room:X');
        expect(result.map((r) => r.clientId)).toEqual(['c-fresh']);
        svc.shutdown();
    });

    test('keeps rows with no usable heartbeat (in-memory sweep is the backstop)', () => {
        const svc = makeService({
            proposeEntity: jest.fn(),
            getEntitiesByPrefix: jest.fn().mockReturnValue([
                {
                    entityId: 'presence:c-notime',
                    metadata: { roomId: 'room:Y', metadata: { userId: 'u-1' } },
                },
            ]),
        });
        expect(svc._readChannelPresenceFromRegistry('room:Y')).toHaveLength(1);
        svc.shutdown();
    });

    test('returns null and logs warn when getEntitiesByPrefix throws', () => {
        const logger = new WarnLogger();
        const svc = new PresenceService(new MockRouter(), null, logger, null, {
            presenceRegistry: {
                proposeEntity: jest.fn(),
                getEntitiesByPrefix: jest.fn(() => { throw new Error('prefix scan failed'); }),
            },
        });
        const result = svc._readChannelPresenceFromRegistry('room:boom');
        expect(result).toBeNull();
        expect(logger.warn).toHaveBeenCalledWith(
            expect.stringContaining('registry-read-channel failed'),
            expect.any(Object),
        );
        svc.shutdown();
    });
});
