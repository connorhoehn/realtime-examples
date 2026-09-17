// test/server-boot-ownership-cleanup-lifecycle.test.js
//
// F21 regression net: OwnershipCleanupCoordinator.start() was never called
// anywhere in src/, so every registered cleanup handler (chat buffer flush,
// cursor/reaction room cleanup) was inert — nothing ever subscribed to
// ownership:lost/gained. Separately, SweeperLeader.release() existed but was
// never invoked on shutdown, so a graceful pod exit left its sentinel(s)
// owned by a dead node until the lease timed out instead of handing off to a
// peer immediately.
//
// `src/server.ts` starts a real server at import time (Redis/DDB/Cognito
// wiring, http.createServer + listen), so it cannot be required in-process
// in a unit test. Following the repo's existing convention for this
// (test/server-boot-conversation-state-route-dispatch.test.js,
// test/server-boot-health-ready-route-dispatch.test.js) this asserts on the
// source of the boot/shutdown methods instead. The coordinator's own
// start()/rewire behavior is covered directly in
// test/ownership-cleanup-coordinator-rewire.test.js.

'use strict';

const fs = require('fs');
const path = require('path');

const SRC = fs.readFileSync(path.join(__dirname, '..', 'src', 'server.ts'), 'utf8');

/** The body of a method on the server class, by name (with any modifiers). */
function methodBody(name) {
    const decl = new RegExp(`^    (?:private |public |protected )?(?:async )?${name}\\(`, 'm');
    const m = SRC.match(decl);
    expect(m).not.toBeNull();
    const start = m.index;
    const end = SRC.indexOf('\n    }\n', start);
    expect(end).toBeGreaterThan(start);
    return SRC.slice(start, end);
}

describe('F21 — OwnershipCleanupCoordinator.start() is actually called', () => {
    test('_attachPeerMessagingWhenReady() calls getOwnershipCleanupCoordinator(...).start()', () => {
        const body = methodBody('_attachPeerMessagingWhenReady');
        expect(body).toMatch(/getOwnershipCleanupCoordinator\(/);
        expect(body).toMatch(/coordinator\.start\(\)/);
    });

    test('the coordinator is built with the properly-resolved ownership service (svc), not left to the lazy default', () => {
        const body = methodBody('_attachPeerMessagingWhenReady');
        expect(body).toMatch(/getOwnershipCleanupCoordinator\(\{\s*ownershipService:\s*svc/);
    });
});

describe('F21 — SweeperLeader.release() is called on shutdown', () => {
    test('shutdown() releases sweeper-leader sentinels', () => {
        const body = methodBody('shutdown');
        expect(body).toMatch(/_sweeperLeaders/);
        expect(body).toMatch(/leader\.release\(\)/);
    });

    test('the ownership-cleanup coordinator is stopped symmetrically on shutdown', () => {
        const body = methodBody('shutdown');
        expect(body).toMatch(/_ownershipCleanupCoordinator/);
        expect(body).toMatch(/_ownershipCleanupCoordinator\.stop\(\)/);
    });
});
