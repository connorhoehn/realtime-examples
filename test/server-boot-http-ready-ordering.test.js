// test/server-boot-http-ready-ordering.test.js
//
// Boot-path regression net for the PR-W1.5 readiness probe contract in
// `src/server.ts` + `src/core/node-manager.ts`. The wiring is what causes
// the `/ready` probe (and the readiness gate on `/health`) to flip green
// exactly once the node is actually safe for the load balancer to route
// traffic at. The chain is:
//
//   server.ts start() — httpServer.listen(port)
//                       ↓
//                     await this.initialize()    ← brings up message-router,
//                                                  control-plane, services,
//                                                  cluster-bootstrap (if on)
//                       ↓
//                     nodeManager.markHttpReady(true)
//                       ↓
//   NodeManager.readinessProbeReady() returns true ⇒ /ready 200
//
// Pre-existing coverage gap:
//   - test/node-manager-readiness-probe.test.js exercises
//     NodeManager.readinessProbeReady() + markHttpReady() in isolation.
//     It NEVER reads src/server.ts and never asserts the ORDER in which
//     listen → initialize → markHttpReady fire.
//   - test/multi-node/two-node-harness.ts reimplements an analogous
//     ordering for its own harness rather than asserting server.ts's
//     shape; if the production boot path drifts, the harness keeps
//     working but production goes wrong.
//   - test/cluster/split-brain-detection.test.js calls markHttpReady
//     directly on NodeManager — same isolation gap.
//
// The class of regression we're guarding against:
//   A refactor that moves `nodeManager.markHttpReady(true)` BEFORE
//   `await this.initialize()` would flip /ready green while
//   message-router / control-plane / cluster-bootstrap are still
//   booting. The LB would route real traffic to a half-booted node and
//   users would see a brief window of connection failures after every
//   deploy. Every unit test stays green; the bug only surfaces under
//   load at deploy time.
//
// This file:
//   1. Asserts src/server.ts `start()` contains httpServer.listen(...)
//      → await this.initialize() → nodeManager.markHttpReady(...)
//      in that lexical order.
//   2. Asserts the markHttpReady call passes `true` explicitly (catches
//      `markHttpReady()` no-arg drift if NodeManager's default ever
//      flips, and catches `markHttpReady(false)` typos).
//   3. Asserts the call is guarded by the
//      `typeof this.nodeManager.markHttpReady === 'function'` shape so a
//      missing method doesn't crash boot.
//   4. Asserts the PR-W1.5 contract comment is still present in
//      src/server.ts so the "why this ordering matters" survives future
//      refactors.
//   5. Asserts NodeManager.markHttpReady's default arg is still `true`
//      and the body coerces via `Boolean(ready)` — both load-bearing
//      for the no-arg + truthy-bypass regression classes.

'use strict';

const fs   = require('fs');
const path = require('path');

const SERVER_TS_PATH       = path.resolve(__dirname, '../src/server.ts');
const NODE_MANAGER_TS_PATH = path.resolve(__dirname, '../src/core/node-manager.ts');

const SERVER_SRC       = fs.readFileSync(SERVER_TS_PATH, 'utf8');
const NODE_MANAGER_SRC = fs.readFileSync(NODE_MANAGER_TS_PATH, 'utf8');

// Extract the body of `async start(): Promise<void> { ... }` from server.ts.
// All ordering assertions below operate on this slice — a stray
// `markHttpReady(true)` somewhere ELSE in server.ts (e.g. a tear-down
// path) must not satisfy the ordering test by accident.
function extractStartBody(src) {
    const startSig = /async\s+start\s*\(\s*\)\s*:\s*Promise<void>\s*\{/;
    const sigMatch = src.match(startSig);
    if (!sigMatch) return null;
    const bodyStart = sigMatch.index + sigMatch[0].length;
    // Walk balanced braces to find the matching `}`.
    let depth = 1;
    let i = bodyStart;
    while (i < src.length && depth > 0) {
        const ch = src[i];
        if (ch === '{') depth++;
        else if (ch === '}') depth--;
        i++;
    }
    if (depth !== 0) return null;
    return src.slice(bodyStart, i - 1);
}

const START_BODY = extractStartBody(SERVER_SRC);

// ────────────────────────────────────────────────────────────────────────────
// 1) Source-text sentinels: server.ts start() contains the three boot calls
//    in listen → initialize → markHttpReady order
// ────────────────────────────────────────────────────────────────────────────

describe('boot-path wire-up: src/server.ts start() contains httpServer.listen → initialize → markHttpReady in that order (PR-W1.5 regression net)', () => {
    test('start() body is extractable from src/server.ts (refactor safety)', () => {
        // If a refactor renames `start` or drops the `: Promise<void>`
        // return-type annotation, this whole file's ordering checks
        // become vacuously true. Fail loudly here instead.
        expect(START_BODY).not.toBeNull();
        expect(START_BODY.length).toBeGreaterThan(50);
    });

    test('calls this.httpServer.listen(...)', () => {
        expect(START_BODY).toMatch(/this\.httpServer\.listen\s*\(/);
    });

    test('calls await this.initialize()', () => {
        expect(START_BODY).toMatch(/await\s+this\.initialize\s*\(\s*\)/);
    });

    test('calls this.nodeManager.markHttpReady(...)', () => {
        expect(START_BODY).toMatch(/this\.nodeManager\.markHttpReady\s*\(/);
    });

    test('relative ordering: httpServer.listen precedes await this.initialize() precedes markHttpReady', () => {
        // The whole point of PR-W1.5: markHttpReady fires AFTER
        // initialize so the readiness probe only goes green once the
        // full service graph is wired. Reversing initialize and
        // markHttpReady would route LB traffic to a half-booted node.
        const idxListen     = START_BODY.indexOf('this.httpServer.listen(');
        const idxInitialize = START_BODY.indexOf('await this.initialize()');
        const idxMarkReady  = START_BODY.indexOf('this.nodeManager.markHttpReady(');

        expect(idxListen).toBeGreaterThan(-1);
        expect(idxInitialize).toBeGreaterThan(-1);
        expect(idxMarkReady).toBeGreaterThan(-1);

        expect(idxListen).toBeLessThan(idxInitialize);
        expect(idxInitialize).toBeLessThan(idxMarkReady);
    });
});

// ────────────────────────────────────────────────────────────────────────────
// 2) Source-text sentinels: markHttpReady is invoked with `true` and behind
//    a typeof guard
// ────────────────────────────────────────────────────────────────────────────

describe('boot-path wire-up: markHttpReady(true) is the explicit call, guarded by typeof check (PR-W1.5 regression net)', () => {
    test('markHttpReady is called with the literal argument `true`', () => {
        // Catches: someone writes `markHttpReady()` and the NodeManager
        // default flips to `false`; or someone copy-pastes the
        // tear-down call `markHttpReady(false)` into the boot path.
        expect(START_BODY).toMatch(/this\.nodeManager\.markHttpReady\s*\(\s*true\s*\)/);
    });

    test('the markHttpReady call is guarded by typeof this.nodeManager.markHttpReady === "function"', () => {
        // The guard exists because the NodeManager interface in some
        // test harnesses ships without markHttpReady (legacy mocks).
        // Removing the guard would crash boot in those harnesses; we
        // keep it pinned here.
        expect(START_BODY).toMatch(
            /typeof\s+this\.nodeManager\.markHttpReady\s*===\s*['"]function['"]/
        );
    });

    test('PR-W1.5 contract comment is still present in server.ts (why this ordering matters)', () => {
        // The "why" is what makes the ordering survive future refactors.
        // The comment cites PR-W1.5 by name + explains the ordering;
        // dropping it would let the next refactor un-knowingly reverse
        // the ordering. Match on the PR tag + the "AFTER initialize"
        // phrase so a partial rewrite still has to keep the intent.
        expect(SERVER_SRC).toMatch(/PR-W1\.5/);
        expect(SERVER_SRC).toMatch(/AFTER\s+initialize\(\)/i);
    });
});

// ────────────────────────────────────────────────────────────────────────────
// 3) Source-text sentinels: NodeManager.markHttpReady defaults to true and
//    coerces via Boolean()
// ────────────────────────────────────────────────────────────────────────────

describe('NodeManager.markHttpReady source-shape: default arg `true` + Boolean() coercion (PR-W1.5 regression net)', () => {
    test('markHttpReady signature has default arg `ready: boolean = true`', () => {
        // Catches a default-flip from `true` to `false`. The default
        // matters because server.ts's caller does pass `true`
        // explicitly today, but other call sites (test harnesses,
        // future graceful-shutdown paths) may rely on the default. A
        // flip would silently take their readiness red.
        expect(NODE_MANAGER_SRC).toMatch(
            /markHttpReady\s*\(\s*ready\s*:\s*boolean\s*=\s*true\s*\)\s*:\s*void/
        );
    });

    test('markHttpReady body assigns this._httpReady = Boolean(ready)', () => {
        // The Boolean() coercion matters because callers occasionally
        // pass truthy non-booleans (e.g. a callback result). Dropping
        // the coercion would let a truthy object stick around in
        // _httpReady and survive a subsequent `markHttpReady(false)`
        // by reference. Pin the coercion.
        expect(NODE_MANAGER_SRC).toMatch(
            /this\._httpReady\s*=\s*Boolean\s*\(\s*ready\s*\)/
        );
    });
});
