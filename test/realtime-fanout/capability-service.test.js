'use strict';
// test/realtime-fanout/capability-service.test.js
//
// Unit tests for CapabilityService — the broadcast wiring that un-betas
// useCapability / useFeatureFlag. Verifies:
//   - feature-flag store set/delete → feature-flag:updated frame broadcast to ALL
//   - emitCapabilityChange(...) → capability:updated frame broadcast to ALL
//   - frame payload shapes match exactly what the hooks read
//   - broadcast failures are swallowed (best-effort, never throw)
//   - stop() unsubscribes so no further flag pushes fire

const {
    CapabilityService,
    buildFeatureFlagFrame,
    buildCapabilityFrame,
} = require('../../src/realtime-fanout/capability-service');
const { InMemoryFeatureFlagStore } = require('../../src/feature-flags/InMemoryFeatureFlagStore');

function makeRouter() {
    const frames = [];
    return {
        frames,
        broadcastToAll: jest.fn(async (message) => { frames.push(message); }),
    };
}

function silentLogger() {
    return { debug: jest.fn(), info: jest.fn(), warn: jest.fn(), error: jest.fn() };
}

// flush the microtask the listener schedules (broadcast is async/void)
function flush() {
    return new Promise((resolve) => setImmediate(resolve));
}

// ─── frame builders ───────────────────────────────────────────────────

describe('buildFeatureFlagFrame', () => {
    it('maps an enabled evaluation with variant + metadata', () => {
        const frame = buildFeatureFlagFrame({
            name: 'new-ui',
            evaluation: { enabled: true, variant: 'b', metadata: { rollout: 25 } },
        });
        expect(frame).toEqual({
            type: 'feature-flag:updated',
            payload: { name: 'new-ui', enabled: true, variant: 'b', metadata: { rollout: 25 } },
        });
    });

    it('a deleted flag (evaluation:null) becomes enabled:false', () => {
        const frame = buildFeatureFlagFrame({ name: 'kill', evaluation: null });
        expect(frame).toEqual({
            type: 'feature-flag:updated',
            payload: { name: 'kill', enabled: false },
        });
    });

    it('omits variant/metadata when absent', () => {
        const frame = buildFeatureFlagFrame({ name: 'simple', evaluation: { enabled: true } });
        expect(frame.payload).toEqual({ name: 'simple', enabled: true });
        expect('variant' in frame.payload).toBe(false);
        expect('metadata' in frame.payload).toBe(false);
    });
});

describe('buildCapabilityFrame', () => {
    it('wraps the payload under capability:updated', () => {
        const frame = buildCapabilityFrame({ name: 'chat', enabled: true, channel: 'room-1', version: '1.0.0' });
        expect(frame).toEqual({
            type: 'capability:updated',
            payload: { name: 'chat', enabled: true, channel: 'room-1', version: '1.0.0' },
        });
    });
});

// ─── flag-set → push ──────────────────────────────────────────────────

describe('CapabilityService — feature-flag pushes', () => {
    it('broadcasts feature-flag:updated to all clients when a flag is set', async () => {
        const store = new InMemoryFeatureFlagStore();
        const router = makeRouter();
        const svc = new CapabilityService({ messageRouter: router, featureFlags: store, logger: silentLogger() });
        svc.start();

        store.set('checkout-flow', { enabled: true, variant: 'variant-a' });
        await flush();

        expect(router.broadcastToAll).toHaveBeenCalledTimes(1);
        expect(router.frames[0]).toEqual({
            type: 'feature-flag:updated',
            payload: { name: 'checkout-flow', enabled: true, variant: 'variant-a' },
        });
    });

    it('broadcasts enabled:false when a flag is deleted', async () => {
        const store = new InMemoryFeatureFlagStore();
        store.set('legacy', { enabled: true });
        const router = makeRouter();
        const svc = new CapabilityService({ messageRouter: router, featureFlags: store, logger: silentLogger() });
        svc.start();

        store.delete('legacy');
        await flush();

        expect(router.frames[0]).toEqual({
            type: 'feature-flag:updated',
            payload: { name: 'legacy', enabled: false },
        });
    });

    it('stop() unsubscribes — no further pushes after stop', async () => {
        const store = new InMemoryFeatureFlagStore();
        const router = makeRouter();
        const svc = new CapabilityService({ messageRouter: router, featureFlags: store, logger: silentLogger() });
        svc.start();
        svc.stop();

        store.set('flag', { enabled: true });
        await flush();

        expect(router.broadcastToAll).not.toHaveBeenCalled();
    });

    it('non-observable store → start() is a no-op (no throw)', () => {
        const router = makeRouter();
        // bare store with only evaluate() — no subscribe()
        const store = { evaluate: async () => null };
        const svc = new CapabilityService({ messageRouter: router, featureFlags: store, logger: silentLogger() });
        expect(() => svc.start()).not.toThrow();
    });

    it('start() is idempotent — second call does not double-subscribe', async () => {
        const store = new InMemoryFeatureFlagStore();
        const router = makeRouter();
        const svc = new CapabilityService({ messageRouter: router, featureFlags: store, logger: silentLogger() });
        svc.start();
        svc.start();

        store.set('flag', { enabled: true });
        await flush();

        expect(router.broadcastToAll).toHaveBeenCalledTimes(1);
    });
});

// ─── capability emit → push ───────────────────────────────────────────

describe('CapabilityService — capability pushes', () => {
    it('emitCapabilityChange broadcasts capability:updated to all clients', async () => {
        const router = makeRouter();
        const svc = new CapabilityService({ messageRouter: router, logger: silentLogger() });

        await svc.emitCapabilityChange({
            name: 'my-room',
            enabled: true,
            channel: 'my-room',
            version: '2',
            metadata: { kind: 'realtime-channel' },
        });

        expect(router.broadcastToAll).toHaveBeenCalledTimes(1);
        expect(router.frames[0]).toEqual({
            type: 'capability:updated',
            payload: { name: 'my-room', enabled: true, channel: 'my-room', version: '2', metadata: { kind: 'realtime-channel' } },
        });
    });

    it('broadcast failure is swallowed (best-effort, never throws)', async () => {
        const router = {
            broadcastToAll: jest.fn(async () => { throw new Error('redis down'); }),
        };
        const logger = silentLogger();
        const svc = new CapabilityService({ messageRouter: router, logger });

        await expect(svc.emitCapabilityChange({ name: 'x', enabled: true })).resolves.toBeUndefined();
        expect(logger.warn).toHaveBeenCalled();
    });
});
