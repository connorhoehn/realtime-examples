// test/admission-gate.test.js
//
// Tests for wave20-d2: AdmissionGate backpressure for WebSocket connection
// accept path.
//
// Two layers of tests:
//  1. Unit tests for AdmissionGate from distributed-core (canonical behaviour)
//  2. Integration-style tests for the gateway's upgrade-handler gate logic,
//     using a minimal stub that mirrors the pattern in server.ts.

const { AdmissionGate } = require('distributed-core');

// ---------------------------------------------------------------------------
// 1. AdmissionGate — unit tests
// ---------------------------------------------------------------------------

describe('AdmissionGate — unit (wave20-d2)', () => {
    test('throws when maxConcurrent < 1', () => {
        expect(() => new AdmissionGate({ maxConcurrent: 0 })).toThrow();
    });

    test('allows connections when under the limit', () => {
        const gate = new AdmissionGate({ maxConcurrent: 3 });
        expect(gate.acquire()).toBe(true);
        expect(gate.acquire()).toBe(true);
        expect(gate.acquire()).toBe(true);
    });

    test('rejects connections when at the limit', () => {
        const gate = new AdmissionGate({ maxConcurrent: 2 });
        gate.acquire();
        gate.acquire();
        expect(gate.acquire()).toBe(false);
    });

    test('release() decrements inFlight and allows new acquisitions', () => {
        const gate = new AdmissionGate({ maxConcurrent: 1 });
        expect(gate.acquire()).toBe(true);
        expect(gate.acquire()).toBe(false); // saturated

        gate.release();
        expect(gate.acquire()).toBe(true); // slot freed
    });

    test('release() throws when called without matching acquire()', () => {
        const gate = new AdmissionGate({ maxConcurrent: 5 });
        expect(() => gate.release()).toThrow();
    });

    test('isSaturated() returns true only when all slots are taken', () => {
        const gate = new AdmissionGate({ maxConcurrent: 2 });
        expect(gate.isSaturated()).toBe(false);
        gate.acquire();
        expect(gate.isSaturated()).toBe(false);
        gate.acquire();
        expect(gate.isSaturated()).toBe(true);
        gate.release();
        expect(gate.isSaturated()).toBe(false);
    });

    test('getStats() tracks totalAcquired and totalRejected', () => {
        const gate = new AdmissionGate({ maxConcurrent: 2 });
        gate.acquire(); // ok
        gate.acquire(); // ok
        gate.acquire(); // rejected
        gate.acquire(); // rejected

        const stats = gate.getStats();
        expect(stats.totalAcquired).toBe(2);
        expect(stats.totalRejected).toBe(2);
        expect(stats.inFlight).toBe(2);
        expect(stats.maxConcurrent).toBe(2);
    });

    test('utilization() returns a fraction [0,1]', () => {
        const gate = new AdmissionGate({ maxConcurrent: 4 });
        expect(gate.utilization()).toBe(0);
        gate.acquire();
        expect(gate.utilization()).toBe(0.25);
        gate.acquire();
        expect(gate.utilization()).toBe(0.5);
        gate.acquire();
        gate.acquire();
        expect(gate.utilization()).toBe(1);
    });

    test('gate resets correctly after all slots released', () => {
        const gate = new AdmissionGate({ maxConcurrent: 3 });
        gate.acquire();
        gate.acquire();
        gate.acquire();

        gate.release();
        gate.release();
        gate.release();

        const stats = gate.getStats();
        expect(stats.inFlight).toBe(0);
        expect(gate.isSaturated()).toBe(false);
    });
});

// ---------------------------------------------------------------------------
// 2. Gateway upgrade-handler gate pattern (integration-style stub)
// ---------------------------------------------------------------------------
// This mirrors the pattern in server.ts so that the gate logic is exercised
// independently of the full server bootstrap. We create a minimal handler
// factory that captures the gate and the same acquire/release flow.

function makeUpgradeHandler(gate, authFn) {
    /**
     * Minimal stub of the upgrade handler gate logic from server.ts.
     * Returns 'overloaded' | 'auth_failed' | 'ok'.
     */
    return async function upgradeHandler(socket) {
        if (!gate.acquire()) {
            socket.rejectedWith = '503 Service Unavailable';
            return 'overloaded';
        }

        try {
            const ctx = await authFn(socket);
            gate.release();
            socket.userContext = ctx;
            return 'ok';
        } catch (err) {
            gate.release();
            socket.rejectedWith = '401 Unauthorized';
            return 'auth_failed';
        }
    };
}

describe('Gateway upgrade-handler gate pattern (wave20-d2)', () => {
    test('allows connections when gate is under limit', async () => {
        const gate = new AdmissionGate({ maxConcurrent: 10 });
        const handler = makeUpgradeHandler(gate, async () => ({ userId: 'u1' }));

        const socket = {};
        const result = await handler(socket);

        expect(result).toBe('ok');
        expect(socket.userContext).toEqual({ userId: 'u1' });
        // Slot is released after auth
        expect(gate.getStats().inFlight).toBe(0);
    });

    test('rejects connection when gate is at capacity', async () => {
        const gate = new AdmissionGate({ maxConcurrent: 2 });
        // Saturate the gate manually
        gate.acquire();
        gate.acquire();

        const handler = makeUpgradeHandler(gate, async () => ({ userId: 'u1' }));
        const socket = {};
        const result = await handler(socket);

        expect(result).toBe('overloaded');
        expect(socket.rejectedWith).toBe('503 Service Unavailable');
    });

    test('releases gate slot on auth failure', async () => {
        const gate = new AdmissionGate({ maxConcurrent: 5 });
        const handler = makeUpgradeHandler(gate, async () => {
            throw new Error('Invalid token');
        });

        const socket = {};
        const result = await handler(socket);

        expect(result).toBe('auth_failed');
        expect(socket.rejectedWith).toBe('401 Unauthorized');
        // Gate slot must be released after auth failure
        expect(gate.getStats().inFlight).toBe(0);
    });

    test('concurrent requests: gate slot released per request', async () => {
        const gate = new AdmissionGate({ maxConcurrent: 3 });

        let resolveAuth;
        const authFn = () => new Promise((res) => { resolveAuth = res; });
        const handler = makeUpgradeHandler(gate, authFn);

        // Start one request that will hold the slot until we resolve auth
        const socketA = {};
        const promiseA = handler(socketA);

        // Gate has 1 in-flight
        expect(gate.getStats().inFlight).toBe(1);

        // Resolve auth and await
        resolveAuth({ userId: 'u1' });
        const resultA = await promiseA;

        expect(resultA).toBe('ok');
        // Slot released after auth completes
        expect(gate.getStats().inFlight).toBe(0);
    });

    test('gate correctly handles multiple connections in sequence', async () => {
        const gate = new AdmissionGate({ maxConcurrent: 2 });
        const handler = makeUpgradeHandler(gate, async () => ({ userId: 'u1' }));

        const results = await Promise.all([
            handler({}),
            handler({}),
        ]);

        expect(results).toEqual(['ok', 'ok']);
        expect(gate.getStats().inFlight).toBe(0);
        expect(gate.getStats().totalAcquired).toBe(2);
    });

    test('gate rejects excess connections in burst, then recovers', async () => {
        const gate = new AdmissionGate({ maxConcurrent: 2 });
        // Saturate manually to simulate in-flight
        gate.acquire();
        gate.acquire();

        const handler = makeUpgradeHandler(gate, async () => ({ userId: 'u1' }));

        // Two more should be rejected
        const [r1, r2] = await Promise.all([handler({}), handler({})]);
        expect(r1).toBe('overloaded');
        expect(r2).toBe('overloaded');

        // Release both held slots
        gate.release();
        gate.release();

        // Now connections should succeed again
        const r3 = await handler({});
        expect(r3).toBe('ok');
    });
});
