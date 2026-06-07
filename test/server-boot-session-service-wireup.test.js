// test/server-boot-session-service-wireup.test.js
//
// Boot-path regression net for the audit #17 SessionService Redis-first
// wiring in `src/server.ts` (lines 384-410). Complements the existing
// unit coverage:
//   - test/session-service.test.js + test/session-recovery.test.js
//     exercise the SessionService class itself (Redis-first reads,
//     bounded LRU read cache, degraded write queue cap).
//   - test/message-router-session-setup.test.js exercises the
//     MessageRouter ctor signature with sessionService.
//   - test/misc-small-edge-branches.test.js:37 covers ONLY the unit
//     `new SessionService(redis, logger)` shape (no 3rd-arg path).
// None of those test that `src/server.ts` itself does the canonical
// boot-time construction `new SessionService(this.redisPublisher,
// this.logger, null)` AND the late-bind
// `this.sessionService.messageRouter = this.messageRouter;`.
//
// Audit #17 / commits `f3a3460` + `dfe12d3` history:
//   Before audit #17, SessionService reads went to the in-memory map
//   only — a replica restart lost every session token; a user
//   reconnecting to Node B couldn't have their session served if
//   Node A had originally created it. Audit #17 introduced Redis-first
//   reads + a bounded LRU read cache + a degraded write queue
//   (`SESSION_DEGRADED_WRITE_QUEUE_MAX`). The wire that makes those
//   reads / writes hit Redis is the `this.redisPublisher` argument in
//   the SessionService ctor at server.ts:384-388. Without that
//   argument the service silently falls back to in-memory-only,
//   re-introducing the pre-audit-17 regression.
//
//   Audit #17 also requires the circular ref from SessionService to
//   MessageRouter (the Redis health check + cross-node disconnect
//   notification both reach back into the router). server.ts:410
//   establishes that ref AFTER both objects exist. A refactor that
//   moves the late-bind earlier or drops it would silently break the
//   health-check / disconnect-notify paths.
//
//   The sentinels below directly assert the literal bind sites at
//   server.ts:110 (import), 228 (default-null), 384-388 (ctor), 404
//   (router-side injection), 410 (late-bind), and 412 (success log).
//   If the wiring is refactored intentionally, update the sentinels
//   to match the new shape.
//
// Parallel shape to:
//   - test/server-boot-call-state-store-wireup.test.js (hub#1465, W2.1)
//   - test/server-boot-room-state-store-wireup.test.js (hub#1468, audit #8)
//   - test/server-boot-presence-registry-wireup.test.js (hub#1470, W2.3)
//   - test/server-boot-sweeper-leader-wireup.test.js (hub#1414, W2.4)
//   - test/server-boot-ownership-gated-wireup.test.js (hub#1390, W2.2/9/10)
//   - test/server-boot-cluster-size-wireup.test.js (hub#1463, audit #15)
// All seven cover the constitution's "Multi-node Operational Surface
// (post-W2)" boot-time bindings.

'use strict';

const fs   = require('fs');
const path = require('path');

const SERVER_TS_PATH = path.resolve(__dirname, '../src/server.ts');
const SERVER_SRC     = fs.readFileSync(SERVER_TS_PATH, 'utf8');

describe('boot-path wire-up: src/server.ts constructs SessionService(redisPublisher, logger, null) + late-binds messageRouter (audit #17 / `f3a3460`+`dfe12d3` regression net)', () => {
    test('top-level imports SessionService from ./services/session-service', () => {
        // The require path is what couples server.ts to the audit #17
        // implementation. A refactor that pulls SessionService from a
        // stale path or a moved file would silently regress the wire
        // without breaking the unit tests (which require the new
        // path directly).
        expect(SERVER_SRC).toMatch(
            /const\s+SessionService\s*=\s*require\s*\(\s*['"]\.\/services\/session-service['"]\s*\)/
        );
    });

    test('Server constructor defaults `this.sessionService = null` before initialize() runs', () => {
        // The default-null seam is what lets later code paths assert
        // "is the session service ready yet?" by truthy-checking the
        // field. A refactor that drops the default would leave the
        // field as `undefined`, breaking those checks.
        expect(SERVER_SRC).toMatch(
            /^[ \t]+this\.sessionService\s*=\s*null\s*;/m
        );
    });

    test('initialize() constructs `new SessionService(this.redisPublisher, this.logger, null)` with all THREE canonical args', () => {
        // The 3-positional-arg ctor is the audit #17 shape. Allow up
        // to 200 chars across the args to tolerate a single-line OR
        // multi-line formatting. The crucial bind is `this.redisPublisher`
        // FIRST (not null, not a fresh Redis client) — that's the Redis
        // connection that audit #17 made load-bearing.
        expect(SERVER_SRC).toMatch(
            /this\.sessionService\s*=\s*new\s+SessionService\s*\(\s*this\.redisPublisher\s*,\s*this\.logger\s*,\s*null\b[\s\S]{0,200}?\)/
        );
    });

    test('MessageRouter ctor receives `this.sessionService` as the 5th positional arg (ordering invariant: SessionService MUST be constructed first)', () => {
        // The router needs an already-constructed sessionService. If
        // SessionService is built AFTER MessageRouter, `this.sessionService`
        // resolves to the default-null and the router ends up with no
        // session lookup at all. This sentinel both confirms the
        // injection AND (via the ordering check below) the build order.
        expect(SERVER_SRC).toMatch(
            /new\s+MessageRouter\s*\(\s*this\.nodeManager\s*,\s*this\.redisPublisher\s*,\s*this\.redisSubscriber\s*,\s*this\.logger\s*,\s*this\.sessionService\b/
        );
    });

    test('late-bind line `this.sessionService.messageRouter = this.messageRouter;` exists (audit #17 circular ref for Redis health check + cross-node disconnect notify)', () => {
        // The reverse pointer is what lets SessionService check Redis
        // health (via messageRouter.redis) + notify the router of
        // cross-node disconnects. Audit #17 set it up deliberately as
        // a late-bind because both objects need each other. A refactor
        // that drops this line breaks both health-check + notify.
        // Match must be line-anchored so a commented-out form does
        // not spuriously satisfy the regex (lesson from hub#1470).
        expect(SERVER_SRC).toMatch(
            /^[ \t]+this\.sessionService\.messageRouter\s*=\s*this\.messageRouter\s*;/m
        );
    });

    test('ordering invariant: SessionService construction sits ABOVE MessageRouter construction sits ABOVE the late-bind', () => {
        // Pure ordering check: any refactor that moves these three
        // sites out of order would still pass the individual sentinels
        // above but break the actual wiring. The chain is:
        //   (A) new SessionService(...)
        //   (B) new MessageRouter(..., this.sessionService, ...)
        //   (C) this.sessionService.messageRouter = this.messageRouter
        // A < B < C must hold textually.
        const ctorIdx     = SERVER_SRC.indexOf('this.sessionService = new SessionService(');
        const routerIdx   = SERVER_SRC.indexOf('new MessageRouter(');
        const lateBindIdx = SERVER_SRC.indexOf('this.sessionService.messageRouter = this.messageRouter');
        expect(ctorIdx).toBeGreaterThan(0);
        expect(routerIdx).toBeGreaterThan(0);
        expect(lateBindIdx).toBeGreaterThan(0);
        expect(ctorIdx).toBeLessThan(routerIdx);
        expect(routerIdx).toBeLessThan(lateBindIdx);
    });

    test('there is exactly ONE `new SessionService(` construction in src/server.ts (no accidental duplicate / parallel session store)', () => {
        // Audit #17 contract is a single SessionService per replica
        // racing on the same Redis session keys. A refactor that
        // copy-pastes the construction would double-create sessions
        // and double-evict from the LRU under load.
        const matches = SERVER_SRC.match(/new\s+SessionService\s*\(/g);
        expect(matches).not.toBeNull();
        expect(matches.length).toBe(1);
    });

    test('boot logs the audit #17 success line "Session service initialized" so on-call has a greppable confirmation', () => {
        // The line is what an on-call greps to confirm "did the
        // session service come up". A refactor that drops the log
        // makes the absence of the wire invisible during triage.
        // Line-anchored to dodge commented-out forms.
        expect(SERVER_SRC).toMatch(
            /^[ \t]+this\.logger\.info\s*\(\s*[`'"][^`'"]*Session\s+service\s+initialized/m
        );
    });
});
