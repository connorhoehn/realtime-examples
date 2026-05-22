// test/server/graceful-shutdown.test.js
/**
 * Tests for the service-runtime createShutdownManager wiring in the gateway.
 *
 * We test the shutdown manager in isolation (not server.ts itself, which has
 * no exports) to verify:
 *   1. Manual trigger() runs all registered hooks
 *   2. Hooks run in REVERSE registration order (LIFO)
 *   3. A throwing hook does not prevent subsequent hooks from running
 *   4. The overall budget fires if hooks take too long
 *   5. Per-hook timeout fires and the error is swallowed (other hooks proceed)
 *   6. trigger() is idempotent — repeated calls are no-ops
 *
 * These mirror the exact semantics relied upon by the gateway's shutdown wiring
 * (pipeline-event-bus-subscriber runs first, event-catalog runs last).
 */

const { createShutdownManager } = require('@connorhoehn/service-runtime');

// Silence [graceful-shutdown] info lines in test output
const silentLogger = { info: () => {}, warn: () => {}, error: () => {} };

describe('createShutdownManager — gateway shutdown contract', () => {
    // Helper: build a manager that calls onDone with exit code instead of
    // calling process.exit(), so tests can assert on the code.
    function makeManager(opts = {}) {
        let doneCode = null;
        const sd = createShutdownManager({
            logger: silentLogger,
            bindSignals: false,
            onDone: (code) => { doneCode = code; },
            ...opts,
        });
        return { sd, getDoneCode: () => doneCode };
    }

    test('trigger() runs all registered hooks', async () => {
        const ran = [];
        const { sd, getDoneCode } = makeManager();

        sd.register('a', () => ran.push('a'));
        sd.register('b', () => ran.push('b'));
        sd.register('c', () => ran.push('c'));

        sd.trigger('test');
        // Allow micro-tasks to flush
        await new Promise((r) => setTimeout(r, 50));

        expect(ran).toHaveLength(3);
        expect(getDoneCode()).toBe(0);
    });

    test('hooks run in LIFO order (last registered = first run)', async () => {
        const order = [];
        const { sd } = makeManager();

        sd.register('first-registered',  () => order.push('first-registered'));
        sd.register('second-registered', () => order.push('second-registered'));
        sd.register('third-registered',  () => order.push('third-registered'));

        sd.trigger('test');
        await new Promise((r) => setTimeout(r, 50));

        expect(order).toEqual([
            'third-registered',
            'second-registered',
            'first-registered',
        ]);
    });

    test('a throwing hook does not prevent later hooks from running', async () => {
        const ran = [];
        const { sd, getDoneCode } = makeManager();

        sd.register('a', () => ran.push('a'));
        sd.register('b', () => { throw new Error('boom'); });
        sd.register('c', () => ran.push('c'));

        sd.trigger('test');
        await new Promise((r) => setTimeout(r, 50));

        // LIFO: c → b(throws) → a
        expect(ran).toEqual(['c', 'a']);
        // Clean exit despite the throw
        expect(getDoneCode()).toBe(0);
    });

    test('async hook that rejects does not prevent later hooks from running', async () => {
        const ran = [];
        const { sd } = makeManager();

        sd.register('a', () => ran.push('a'));
        sd.register('b', async () => { throw new Error('async boom'); });
        sd.register('c', () => ran.push('c'));

        sd.trigger('test');
        await new Promise((r) => setTimeout(r, 100));

        expect(ran).toEqual(['c', 'a']);
    });

    test('trigger() is idempotent — second call is a no-op', async () => {
        const ran = [];
        const { sd, getDoneCode } = makeManager();

        sd.register('a', () => ran.push('a'));

        sd.trigger('first');
        sd.trigger('second'); // no-op
        sd.trigger('third');  // no-op
        await new Promise((r) => setTimeout(r, 50));

        expect(ran).toHaveLength(1);
        expect(getDoneCode()).toBe(0);
    });

    test('per-hook timeout fires: slow hook is aborted and drain continues', async () => {
        const ran = [];
        const { sd, getDoneCode } = makeManager({ hookTimeoutMs: 50 });

        sd.register('a', () => ran.push('a'));
        // b hangs forever — should time out at 50 ms
        sd.register('b', () => new Promise(() => {}));
        sd.register('c', () => ran.push('c'));

        sd.trigger('test');
        await new Promise((r) => setTimeout(r, 300));

        // c ran, b timed out, a ran
        expect(ran).toEqual(['c', 'a']);
        expect(getDoneCode()).toBe(0);
    }, 1000);

    test('overall budget exceeded → onDone(1)', async () => {
        const { sd, getDoneCode } = makeManager({
            budgetMs: 80,
            hookTimeoutMs: 500, // per-hook budget larger than overall
        });

        // Both hooks hang — overall budget should fire first
        sd.register('a', () => new Promise(() => {}));
        sd.register('b', () => new Promise(() => {}));

        sd.trigger('test');
        await new Promise((r) => setTimeout(r, 300));

        expect(getDoneCode()).toBe(1);
    }, 1000);

    test('async hooks are awaited in sequence', async () => {
        const order = [];
        const { sd } = makeManager();

        sd.register('slow-a', async () => {
            await new Promise((r) => setTimeout(r, 20));
            order.push('a');
        });
        sd.register('fast-b', async () => {
            order.push('b');
        });

        sd.trigger('test');
        await new Promise((r) => setTimeout(r, 200));

        // LIFO: b first, then a
        expect(order).toEqual(['b', 'a']);
    });

    test('gateway drain order: pipeline-event-bus-subscriber runs before event-catalog', async () => {
        // Simulate the gateway's 13 registered hooks in forward (registration) order.
        // Reverse (drain) order: pipeline-event-bus-subscriber first, event-catalog last.
        const ran = [];
        const { sd } = makeManager();

        // Registered first = runs last (event-catalog)
        sd.register('event-catalog',                  () => ran.push('event-catalog'));
        sd.register('node-manager',                   () => ran.push('node-manager'));
        sd.register('redis-subscriber',               () => ran.push('redis-subscriber'));
        sd.register('redis-publisher',                () => ran.push('redis-publisher'));
        sd.register('pubsub',                         () => ran.push('pubsub'));
        sd.register('control-plane',                  () => ran.push('control-plane'));
        sd.register('services',                       () => ran.push('services'));
        sd.register('http-server',                    () => ran.push('http-server'));
        sd.register('websocket-clients',              () => ran.push('websocket-clients'));
        sd.register('ingest-bridge',                  () => ran.push('ingest-bridge'));
        sd.register('ingest-relay',                   () => ran.push('ingest-relay'));
        sd.register('pipeline-bridge',                () => ran.push('pipeline-bridge'));
        sd.register('pipeline-relay',                 () => ran.push('pipeline-relay'));
        // Registered last = runs first (pipeline-event-bus-subscriber)
        sd.register('pipeline-event-bus-subscriber',  () => ran.push('pipeline-event-bus-subscriber'));

        sd.trigger('test');
        await new Promise((r) => setTimeout(r, 100));

        expect(ran[0]).toBe('pipeline-event-bus-subscriber');
        expect(ran[ran.length - 1]).toBe('event-catalog');

        // HTTP drain must precede WS close (http-server runs before websocket-clients
        // in drain order — registered after in forward order)
        const wsIdx   = ran.indexOf('websocket-clients');
        const httpIdx = ran.indexOf('http-server');
        expect(wsIdx).toBeLessThan(httpIdx);
    });
});
