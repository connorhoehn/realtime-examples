// test/server-boot-sweeper-leader-wireup.test.js
//
// Boot-path regression net for the W2.4 sweeper-leader wiring in
// `src/server.ts`. Complements `test/sweeper-leader-wireup.test.js`:
// that test constructs CallService + PresenceService with the opts
// directly and asserts the runtime contract; this test asserts that
// `src/server.ts` itself still constructs the SweeperLeader instances
// AND threads them into BOTH service constructions at boot.
//
// Hub#65 / hub#1393 history:
//   Before hub#1393, server.ts declared CallService + PresenceService
//   with the new sweeperIsLeader / onSweepSkipped opts BUT never
//   constructed the actual `createSweeperLeader(...)` instances and
//   never bound them — `grep -rn 'createSweeperLeader' src/ test/`
//   returned ZERO callers outside the helper module itself. At N>1,
//   every replica fired its call-sweep + presence-sweep ticks, the
//   sentinel claim was never made, and the W2.4
//   `cleanup_skipped_total{sweeper,reason=not_leader}` counters were
//   dead-on-arrival. The existing unit + wire-up tests stayed green
//   because they construct the services directly with the opt.
//
//   The sentinels below directly assert the four bind sites that
//   hub#1393 added (server.ts:687, 963, 2755, 2760). If the wiring
//   is refactored intentionally (e.g. extracted to a helper), update
//   the regex sentinels to match the new shape.

'use strict';

const fs   = require('fs');
const path = require('path');

const SERVER_TS_PATH = path.resolve(__dirname, '../src/server.ts');
const SERVER_SRC     = fs.readFileSync(SERVER_TS_PATH, 'utf8');

describe('boot-path wire-up: src/server.ts constructs createSweeperLeader and threads sweeperIsLeader / onSweepSkipped into CallService + PresenceService (hub#65 regression net)', () => {
    test('imports createSweeperLeader + SWEEPER_SENTINELS from ./services/sweeper-leader', () => {
        expect(SERVER_SRC).toMatch(
            /import\s*\{[^}]*\bcreateSweeperLeader\b[^}]*\bSWEEPER_SENTINELS\b[^}]*\}\s*from\s*['"]\.\/services\/sweeper-leader['"]/
        );
    });

    test('boot path constructs createSweeperLeader for SWEEPER_SENTINELS.CALL_INVITE', () => {
        // Allow up to ~400 chars between createSweeperLeader( and the
        // sentinel reference to tolerate formatting / option ordering.
        expect(SERVER_SRC).toMatch(
            /createSweeperLeader\s*\(\s*\{[\s\S]{0,400}?SWEEPER_SENTINELS\.CALL_INVITE/
        );
    });

    test('boot path constructs createSweeperLeader for SWEEPER_SENTINELS.PRESENCE_STALE', () => {
        expect(SERVER_SRC).toMatch(
            /createSweeperLeader\s*\(\s*\{[\s\S]{0,400}?SWEEPER_SENTINELS\.PRESENCE_STALE/
        );
    });

    test('new CallService({...}) options bag passes sweeperIsLeader closure', () => {
        // CallService is constructed once in server.ts (~:950). The bag is
        // multi-key with the auth + state-store keys above sweeperIsLeader,
        // so allow a generous window after `new CallService({`.
        expect(SERVER_SRC).toMatch(
            /new\s+CallService\s*\(\s*\{[\s\S]{0,4000}?sweeperIsLeader\s*:/
        );
    });

    test('new CallService({...}) options bag passes onSweepSkipped closure that records call_invite skip', () => {
        // Capture the onSweepSkipped arrow body and assert it reaches the
        // recordCleanupSkipped recorder with the 'call_invite' sweeper
        // label — the exact binding hub#1393 added at server.ts:966-969.
        const m = SERVER_SRC.match(
            /onSweepSkipped\s*:\s*\([^)]*\)\s*=>\s*\{[\s\S]{0,300}?\}/
        );
        expect(m).not.toBeNull();
        expect(m[0]).toMatch(/recordCleanupSkipped/);
        expect(m[0]).toMatch(/['"]call_invite['"]/);
    });

    test('new PresenceService(...) 5th opts arg passes sweeperIsLeader closure bound to this._sweeperLeaders.presence', () => {
        // PresenceService is constructed positionally with 4 args + a 5th
        // opts arg. The sentinel asserts the opts arg contains
        // sweeperIsLeader bound to the presence leader handle — the exact
        // binding hub#1393 added at server.ts:687-689.
        expect(SERVER_SRC).toMatch(
            /new\s+PresenceService\s*\([\s\S]{0,1500}?sweeperIsLeader\s*:\s*\(\s*\)\s*=>\s*this\._sweeperLeaders\.presence/
        );
    });

    test('_sweeperLeaders field declares both call + presence slots typed SweeperLeader | null', () => {
        // Catches a refactor that drops one of the two slots — the bind
        // sites above would silently no-op if the field were narrowed.
        expect(SERVER_SRC).toMatch(
            /_sweeperLeaders\s*:\s*\{\s*call\s*:\s*SweeperLeader\s*\|\s*null\s*;\s*presence\s*:\s*SweeperLeader\s*\|\s*null\s*;?\s*\}/
        );
    });
});
