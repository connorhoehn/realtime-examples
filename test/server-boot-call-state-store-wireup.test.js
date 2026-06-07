// test/server-boot-call-state-store-wireup.test.js
//
// Boot-path regression net for the W2.1 RedisCallStateStore wiring in
// `src/server.ts`. Complements the existing unit tests
// (`test/call-state-store-hsetnx.test.ts`,
// `test/realtime-fanout/call/CallStateRedisStore.test.ts`) and the
// cross-node integration (`test/multi-node/call-cross-node-integration.test.js`):
// those tests construct CallService with a RedisCallStateStore directly
// and assert the runtime contract; this test asserts that `src/server.ts`
// itself still does that construction AND threads `stateStore` into
// `new CallService({...})` at boot.
//
// Hub#1393 / W2.1 history:
//   Before the W2.1 wire-up, CallService kept call membership in a
//   per-replica in-memory Map. At N>1 a `call.accept` arriving on a
//   peer node had no way to learn the call existed, so peer-routed
//   accepts went dark for the inviter on a different replica. The W2.1
//   work landed a Redis-backed CallStateStore (`4561dc9`, `6875f93`)
//   that holds `activeCalls`, `clientToCalls`, the per-user invite
//   registry, the accept dedup, and the recent-invite dedup with SETNX
//   for first-accept-wins. Without the literal `src/server.ts:937-954`
//   wire-up the store is constructed but never injected — every replica
//   silently falls back to the in-memory mode and the cross-node story
//   regresses. The existing unit + cross-node tests stayed green because
//   they wire the store directly.
//
//   The sentinels below directly assert the literal bind sites at
//   server.ts:937-954. If the wiring is refactored intentionally (e.g.
//   extracted to a helper, moved behind a feature flag), update the
//   regex sentinels to match the new shape.
//
// Parallel shape to:
//   - test/server-boot-sweeper-leader-wireup.test.js (hub#1414, W2.4)
//   - test/server-boot-ownership-gated-wireup.test.js (hub#1390, W2.2/9/10)
//   - test/server-boot-cluster-size-wireup.test.js (hub#1463, audit #15)
// All four cover the constitution's "Multi-node Operational Surface
// (post-W2)" boot-time bindings.

'use strict';

const fs   = require('fs');
const path = require('path');

const SERVER_TS_PATH = path.resolve(__dirname, '../src/server.ts');
const SERVER_SRC     = fs.readFileSync(SERVER_TS_PATH, 'utf8');

// Slice a fixed window after the construction needle so each assertion
// stays inside its own block (regex can't match balanced braces).
// 2000 chars comfortably covers the W2.1 bootstrap + CallService ctor
// while not bleeding into the next service-construction block below.
function sliceConstructorBlock(needle, size) {
    const idx = SERVER_SRC.indexOf(needle);
    expect(idx).toBeGreaterThan(0);
    return SERVER_SRC.slice(idx, idx + (size || 2000));
}

describe('boot-path wire-up: src/server.ts constructs RedisCallStateStore and threads stateStore into new CallService({...}) (W2.1 / hub#1393 regression net)', () => {
    test('boot path declares `let callStateStore: any = null` as the default-null fallback (in-memory mode when Redis is absent)', () => {
        // Defaulting to null is what lets CallService's older in-memory
        // path keep working in dev (no redisPublisher wired) and in the
        // catch arm below. A refactor that drops the `= null` initializer
        // and lets the variable be `undefined` would change `stateStore`
        // semantics inside CallService.
        expect(SERVER_SRC).toMatch(
            /let\s+callStateStore\s*:\s*any\s*=\s*null\s*;/
        );
    });

    test('Redis-presence gate guards the RedisCallStateStore construction: `if (this.redisPublisher) { ... }`', () => {
        // Without this gate, dev without Redis would crash on boot when
        // the require resolves but the ctor fails on the null publisher.
        // The gate is the load-bearing reason the dev story still works.
        const block = sliceConstructorBlock('let callStateStore: any = null', 800);
        expect(block).toMatch(
            /if\s*\(\s*this\.redisPublisher\s*\)\s*\{/
        );
    });

    test('require path is the canonical realtime-fanout call CallStateStore module (not a divergent copy)', () => {
        // Catches a refactor that points the require at a stale path —
        // e.g. an old `src/services/CallStateStore` shim. The canonical
        // implementation lives under realtime-fanout/call/.
        const block = sliceConstructorBlock('let callStateStore: any = null', 800);
        expect(block).toMatch(
            /require\s*\(\s*['"]\.\/realtime-fanout\/call\/CallStateStore['"]\s*\)/
        );
    });

    test('require destructures the RedisCallStateStore symbol (not just the default export)', () => {
        // The module exports both `CallStateStore` (in-memory) and
        // `RedisCallStateStore` (Redis-backed). The wire-up MUST pick
        // the Redis-backed one; a refactor that destructures the wrong
        // symbol silently drops the W2.1 cluster-state surface.
        const block = sliceConstructorBlock('let callStateStore: any = null', 800);
        expect(block).toMatch(
            /const\s*\{\s*RedisCallStateStore\s*\}\s*=\s*require\s*\(\s*['"]\.\/realtime-fanout\/call\/CallStateStore['"]\s*\)/
        );
    });

    test('RedisCallStateStore is constructed with `this.redisPublisher` (not a fresh client / not undefined)', () => {
        // The ctor takes the same publisher the rest of the gateway uses
        // so the SETNX dedup, HSET, and pub/sub share a single connection
        // pool. Catches a refactor that wires a fresh `new Redis()` here
        // (which would partition the cluster-state writes onto a separate
        // connection and break the dedup contract under load).
        const block = sliceConstructorBlock('let callStateStore: any = null', 800);
        expect(block).toMatch(
            /callStateStore\s*=\s*new\s+RedisCallStateStore\s*\(\s*this\.redisPublisher\s*\)\s*;/
        );
    });

    test('init failure is swallowed with a `falling back to in-memory only` warn — boot does NOT crash on a transient Redis hiccup', () => {
        // The try/catch around the construction is what lets a boot-time
        // Redis fault degrade to the in-memory path instead of failing
        // the whole gateway. Sentinel asserts both the catch arm AND the
        // operator-facing warn text so an on-call sees the regression in
        // logs rather than guessing why call-state is partitioned.
        const block = sliceConstructorBlock('let callStateStore: any = null', 800);
        expect(block).toMatch(/try\s*\{/);
        expect(block).toMatch(/\}\s*catch\s*\(\s*e\s*:\s*any\s*\)\s*\{/);
        expect(block).toMatch(/this\.logger\.warn\s*\(\s*[`'"]\[CallService\]\s+RedisCallStateStore\s+init\s+failed/);
        expect(block).toMatch(/falling\s+back\s+to\s+in-memory\s+only/);
    });

    test('new CallService({...}) options bag passes `stateStore: callStateStore` (W2.1 injection point)', () => {
        // The ctor field is the actual injection — without this line the
        // RedisCallStateStore above would be constructed and thrown away.
        // Allow a generous window after `new CallService({` because the
        // options bag is wide (auth + cross-node + sweeper opts above).
        expect(SERVER_SRC).toMatch(
            /new\s+CallService\s*\(\s*\{[\s\S]{0,4000}?stateStore\s*:\s*callStateStore\b/
        );
    });

    test('the W2.1 boot block sits ABOVE the `new CallService({` ctor (callStateStore is declared before it is consumed)', () => {
        // Pure ordering check: a refactor that moves the construction
        // BELOW the ctor would still pass the individual sentinels above
        // but the `stateStore: callStateStore` field would resolve to the
        // `let callStateStore: any = null` declaration only — losing the
        // Redis-backed instance. This sentinel locks the order.
        const declIdx = SERVER_SRC.indexOf('let callStateStore: any = null');
        const ctorIdx = SERVER_SRC.indexOf('new CallService({');
        expect(declIdx).toBeGreaterThan(0);
        expect(ctorIdx).toBeGreaterThan(0);
        expect(declIdx).toBeLessThan(ctorIdx);
    });
});
