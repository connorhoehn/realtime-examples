// test/presence-service-shadow-metrics.test.js
//
// Asserts that PresenceService._shadowWritePresence and
// _shadowReleasePresence emit the wsg_presence_shadow_total counter on
// both the success and failure paths (R3 quick win #4). The counter
// makes shadow-write divergence rate observable before flipping
// authoritative-reads on the registry.

const PresenceService = require('../src/realtime-fanout/presence-service');
const metrics = require('../src/observability/metrics');

class NoopLogger {
    debug() {} info() {} warn() {} error() {}
}

class MockRouter {
    constructor() { this.redisAvailable = false; }
    sendToClient() {}
    async sendToChannel() {}
    async subscribeToChannel() {}
    async unsubscribeFromChannel() {}
    getClientData() { return null; }
}

function getCount(op, outcome) {
    const snapshot = metrics.getRegistry().getSnapshot();
    const sample = snapshot.metrics.find((m) => {
        if (m.name !== 'wsg_presence_shadow_total' || m.type !== 'counter') return false;
        const labels = m.labels || {};
        return labels.op === op && labels.outcome === outcome;
    });
    return sample ? sample.value : 0;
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

describe('PresenceService — shadow-write metrics (R3 #4)', () => {
    test('_shadowWritePresence success path increments {op:write, outcome:ok}', async () => {
        const svc = new PresenceService(new MockRouter(), null, new NoopLogger(), null, {
            presenceRegistry: {
                proposeEntity: jest.fn().mockResolvedValue(undefined),
                releaseEntity: jest.fn().mockResolvedValue(undefined),
            },
        });
        const before = getCount('write', 'ok');
        await svc._shadowWritePresence('c-ok', makePresenceData('c-ok'));
        expect(getCount('write', 'ok')).toBe(before + 1);
        await svc.shutdown();
    });

    test('_shadowWritePresence failure path increments {op:write, outcome:fail}', async () => {
        const svc = new PresenceService(new MockRouter(), null, new NoopLogger(), null, {
            presenceRegistry: {
                proposeEntity: jest.fn().mockRejectedValue(new Error('boom')),
                releaseEntity: jest.fn().mockResolvedValue(undefined),
            },
        });
        const before = getCount('write', 'fail');
        await svc._shadowWritePresence('c-fail', makePresenceData('c-fail'));
        expect(getCount('write', 'fail')).toBe(before + 1);
        await svc.shutdown();
    });

    test('_shadowReleasePresence success path increments {op:release, outcome:ok}', async () => {
        const svc = new PresenceService(new MockRouter(), null, new NoopLogger(), null, {
            presenceRegistry: {
                proposeEntity: jest.fn().mockResolvedValue(undefined),
                releaseEntity: jest.fn().mockResolvedValue(undefined),
            },
        });
        const before = getCount('release', 'ok');
        await svc._shadowReleasePresence('c-rel-ok');
        expect(getCount('release', 'ok')).toBe(before + 1);
        await svc.shutdown();
    });

    test('_shadowReleasePresence failure path increments {op:release, outcome:fail}', async () => {
        const svc = new PresenceService(new MockRouter(), null, new NoopLogger(), null, {
            presenceRegistry: {
                proposeEntity: jest.fn().mockResolvedValue(undefined),
                releaseEntity: jest.fn().mockRejectedValue(new Error('redis-down')),
            },
        });
        const before = getCount('release', 'fail');
        await svc._shadowReleasePresence('c-rel-fail');
        expect(getCount('release', 'fail')).toBe(before + 1);
        await svc.shutdown();
    });
});
