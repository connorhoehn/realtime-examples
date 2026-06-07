// test/server-boot-room-state-store-wireup.test.js
//
// Boot-path regression net for the audit #8 RedisRoomStateStore wiring
// in `src/server.ts`. Complements the existing cluster-wide unit test
// (`test/realtime-fanout/room/room-occupancy-cluster-wide.test.js`):
// that test constructs RoomService with a RedisRoomStateStore directly
// and asserts the cross-node aggregator contract; this test asserts
// that `src/server.ts` itself still does that construction AND threads
// `stateStore` into `new RoomService({...})` at boot.
//
// Audit #8 / commit `020df03` history:
//   Before this wire-up landed, RoomService kept room occupancy in a
//   per-replica in-memory Map. Under multi-node, a user joining a room
//   on Node B was invisible to occupancy reads served on Node A — the
//   "who is in this room right now" count came from the local Map only.
//   Audit #8 introduced the Redis-backed RoomStateStore so RoomService
//   aggregates occupancy off cluster truth (see constitution §
//   "Multi-node Operational Surface (post-W2)" — RoomStateStore entry).
//   Without the literal `src/server.ts:1093-1104` wire-up the store is
//   imported but never injected — every replica silently falls back to
//   the in-memory mode and the cross-node occupancy story regresses.
//   The existing cluster-wide test stayed green because it wires the
//   store directly.
//
//   The sentinels below directly assert the literal bind sites at
//   server.ts:128 (import) and server.ts:1093-1104 (construction +
//   injection). If the wiring is refactored intentionally (e.g.
//   extracted to a helper, moved behind a feature flag), update the
//   regex sentinels to match the new shape.
//
// Parallel shape to:
//   - test/server-boot-call-state-store-wireup.test.js (hub#1465, W2.1)
//   - test/server-boot-sweeper-leader-wireup.test.js (hub#1414, W2.4)
//   - test/server-boot-ownership-gated-wireup.test.js (hub#1390, W2.2/9/10)
//   - test/server-boot-cluster-size-wireup.test.js (hub#1463, audit #15)
// All five cover the constitution's "Multi-node Operational Surface
// (post-W2)" boot-time bindings.

'use strict';

const fs   = require('fs');
const path = require('path');

const SERVER_TS_PATH = path.resolve(__dirname, '../src/server.ts');
const SERVER_SRC     = fs.readFileSync(SERVER_TS_PATH, 'utf8');

// Slice a fixed window after the construction needle so each assertion
// stays inside its own block (regex can't match balanced braces).
// 1500 chars covers the RoomStateStore bootstrap + new RoomService ctor
// without bleeding into the next service-construction block below.
function sliceConstructorBlock(needle, size) {
    const idx = SERVER_SRC.indexOf(needle);
    expect(idx).toBeGreaterThan(0);
    return SERVER_SRC.slice(idx, idx + (size || 1500));
}

describe('boot-path wire-up: src/server.ts constructs RedisRoomStateStore and threads stateStore into new RoomService({...}) (audit #8 / `020df03` regression net)', () => {
    test('imports RoomService + RedisRoomStateStore from ./realtime-fanout/room', () => {
        // Top-level import binds both symbols in one statement. A
        // refactor that splits them across two imports OR pulls
        // RedisRoomStateStore from a divergent path (e.g. a stale
        // `./services/RoomStateStore`) silently regresses the wire-up.
        expect(SERVER_SRC).toMatch(
            /import\s*\{[^}]*\bRoomService\b[^}]*\bRedisRoomStateStore\b[^}]*\}\s*from\s*['"]\.\/realtime-fanout\/room['"]/
        );
    });

    test('boot path declares `let roomStateStore: any = null` as the default-null fallback (in-memory mode when Redis is absent)', () => {
        // Default-null lets RoomService's older in-memory aggregator
        // keep working in dev (no redisPublisher wired) and inside the
        // catch arm below. A refactor that drops the `= null` initializer
        // and lets the variable be `undefined` would change `stateStore`
        // semantics inside RoomService.
        expect(SERVER_SRC).toMatch(
            /let\s+roomStateStore\s*:\s*any\s*=\s*null\s*;/
        );
    });

    test('Redis-presence gate guards the RedisRoomStateStore construction: `if (this.redisPublisher) { ... }`', () => {
        // Without this gate, dev without Redis would crash on boot when
        // the ctor receives a null publisher. The gate is the load-bearing
        // reason the dev story keeps working — same shape as W2.1.
        const block = sliceConstructorBlock('let roomStateStore: any = null', 600);
        expect(block).toMatch(
            /if\s*\(\s*this\.redisPublisher\s*\)\s*\{/
        );
    });

    test('RedisRoomStateStore is constructed with `this.redisPublisher` (not a fresh client / not undefined)', () => {
        // The ctor takes the same publisher the rest of the gateway uses
        // so room-occupancy writes + reads share the connection pool with
        // the room pub/sub. Catches a refactor that wires a fresh
        // `new Redis()` here (which would partition the cluster-state
        // writes onto a separate connection and break the aggregator
        // contract under load).
        const block = sliceConstructorBlock('let roomStateStore: any = null', 600);
        expect(block).toMatch(
            /roomStateStore\s*=\s*new\s+RedisRoomStateStore\s*\(\s*this\.redisPublisher\s*\)\s*;/
        );
    });

    test('init failure is swallowed with a `falling back to in-memory only` warn — boot does NOT crash on a transient Redis hiccup', () => {
        // The try/catch around the construction is what lets a boot-time
        // Redis fault degrade to the in-memory aggregator instead of
        // failing the whole gateway. Sentinel asserts both the catch arm
        // AND the operator-facing warn text so an on-call sees the
        // regression in logs rather than guessing why per-replica
        // occupancy diverges from cluster truth.
        const block = sliceConstructorBlock('let roomStateStore: any = null', 600);
        expect(block).toMatch(/try\s*\{/);
        expect(block).toMatch(/\}\s*catch\s*\(\s*e\s*:\s*any\s*\)\s*\{/);
        expect(block).toMatch(/this\.logger\.warn\s*\(\s*[`'"]\[RoomService\]\s+RedisRoomStateStore\s+init\s+failed/);
        expect(block).toMatch(/falling\s+back\s+to\s+in-memory\s+only/);
    });

    test('new RoomService({...}) options bag passes `stateStore: roomStateStore` (audit #8 injection point)', () => {
        // The ctor field is the actual injection — without this line the
        // RedisRoomStateStore above would be constructed and thrown away.
        // Allow a generous window after `new RoomService({` because the
        // options bag carries the cross-node pubsub bridge + nodeId
        // alongside it.
        expect(SERVER_SRC).toMatch(
            /new\s+RoomService\s*\(\s*\{[\s\S]{0,800}?stateStore\s*:\s*roomStateStore\b/
        );
    });

    test('the audit #8 boot block sits ABOVE the `new RoomService({` ctor (roomStateStore is declared before it is consumed)', () => {
        // Pure ordering check: a refactor that moves the construction
        // BELOW the ctor would still pass the individual sentinels above
        // but the `stateStore: roomStateStore` field would resolve to the
        // `let roomStateStore: any = null` declaration only — losing the
        // Redis-backed aggregator. This sentinel locks the order.
        const declIdx = SERVER_SRC.indexOf('let roomStateStore: any = null');
        const ctorIdx = SERVER_SRC.indexOf('new RoomService({');
        expect(declIdx).toBeGreaterThan(0);
        expect(ctorIdx).toBeGreaterThan(0);
        expect(declIdx).toBeLessThan(ctorIdx);
    });

    test('there is exactly ONE RedisRoomStateStore construction in src/server.ts (no accidental duplicate / parallel store)', () => {
        // Catches a refactor that copy-pastes the block and accidentally
        // leaves two RedisRoomStateStore instances racing on the same
        // Redis keys. Audit #8 contract is a single aggregator per node.
        const matches = SERVER_SRC.match(/new\s+RedisRoomStateStore\s*\(/g);
        expect(matches).not.toBeNull();
        expect(matches.length).toBe(1);
    });
});
