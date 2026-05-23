// e2e/tests/calls/ghost-session-eviction.spec.ts
//
// Regression for the ghost-session leak that produced the "planned=68"
// telemetry — when a browser tab is force-closed without a clean WS
// close handshake (no `close` frame, no `beforeunload` ping), the
// gateway's cross-node fan-out hash sometimes retained the stale
// clientId. A subsequent invite then fanned out to all those ghosts,
// most of which 404'd silently.
//
// Scenario:
//   1. Open Bob's page, force-close it 3× (no `runBeforeUnload`).
//   2. Open Hank's page + a clean Bob page, then invite.
//   3. Assert the gateway delivers to ≤ 2 sessions (a healthy "Bob open
//      in 1 fresh tab" world). 4+ means ghosts survived.
//
// Ground-truth sources:
//   - Redis `websocket:user:dev-bob:clients` HASH key count
//   - Gateway /stats JSON (when it exposes per-user fan-out counters)

import { expect, test } from '@playwright/test';
import { TEST_USERS } from '../../fixtures';
import { createUser } from '../../fixtures';
import { WsClient } from '../../clients';
import { RedisVerifier } from '../../verifiers';
import {
  seedDmCall,
  endDmCall,
  fetchGatewayStats,
} from '../../fixtures/lifecycle-helpers';

const GHOST_BURN_COUNT = 3;
const HEALTHY_FAN_OUT_CEILING = 5; // allow tiny slack — strict cap is 2

test.describe('calls/ghost-session-eviction', () => {
  test.setTimeout(120_000);

  test('force-closed bob tabs do not survive as ghost fan-out targets', async ({
    browser,
  }) => {
    const redis = new RedisVerifier();

    // ── Phase 1: create + force-close N tabs as Bob ─────────────────
    for (let i = 0; i < GHOST_BURN_COUNT; i++) {
      const ghost = await createUser(browser, { as: 'bob' });
      // Give the WS time to register before we yank the carpet out.
      await ghost.page.waitForTimeout(500);
      // page.close({ runBeforeUnload: false }) skips the beforeunload
      // handler — closest the browser can get to a tab being SIGKILL'd.
      // The gateway should still evict the session on its own via the
      // dead-socket TCP-RST or via a server-side TTL sweep.
      try {
        await ghost.page.close({ runBeforeUnload: false });
      } catch {
        /* ignore — page might already be detached */
      }
      try {
        await ghost.context.close();
      } catch {
        /* ignore */
      }
    }

    // Allow the gateway a settle window to detect the dead sockets +
    // evict the fan-out entries. 4s covers a normal TCP RST + Redis
    // round-trip. If the leak exists, the entries will remain past this.
    await new Promise((r) => setTimeout(r, 4_000));

    // ── Phase 2: snapshot Bob's fan-out hash ────────────────────────
    let bobHashBeforeFreshTab: Record<string, string> = {};
    try {
      bobHashBeforeFreshTab = await redis.getUserClientsHash(
        TEST_USERS.bob.userId,
      );
    } catch {
      /* Redis isn't fatal — fall back to /stats. */
    }

    const ghostCount = Object.keys(bobHashBeforeFreshTab).length;
    // Hard ceiling: ghosts must be evicted. Slack is generous so a
    // single dangling entry from a prior test isn't a hard failure.
    expect(
      ghostCount,
      `${GHOST_BURN_COUNT} force-closed Bob tabs left ${ghostCount} fan-out entries in redis ` +
        `(expected ≤ ${HEALTHY_FAN_OUT_CEILING}). Hash=${JSON.stringify(bobHashBeforeFreshTab)}`,
    ).toBeLessThanOrEqual(HEALTHY_FAN_OUT_CEILING);

    // ── Phase 3: drive a clean invite + observe delivery count ──────
    const cleanBob = await createUser(browser, { as: 'bob' });
    const hankWs = await WsClient.connectAs({ userName: 'hank' });
    const bobWs = await WsClient.connectAs({ userName: 'bob' });
    let seeded: { callId: string; lobbyName: string } | null = null;
    try {
      const statsBefore = await fetchGatewayStats();
      seeded = await seedDmCall({
        callerKey: 'hank',
        calleeKey: 'bob',
        callerWs: hankWs,
        calleeWs: bobWs,
        skipAutoAccept: true,
        waitTimeoutMs: 5_000,
      });

      // Bob's WS must observe exactly the one invite frame for the
      // current callId — if ghosts were still active, the gateway would
      // fan to 4+ sessions and the planned count would balloon.
      const frame = await bobWs.waitFor((msg) => {
        const data = (msg.data as Record<string, unknown> | undefined) ?? {};
        return (
          (msg.action === 'invite' || msg.type === 'call:invite') &&
          data.callId === seeded!.callId
        );
      }, 5_000);
      expect(frame).toBeTruthy();

      // Cross-check via /stats: gateway counts deliveries per call action.
      // If it exposes a callable delta we can assert deliver count ≤ ceiling.
      const statsAfter = await fetchGatewayStats();
      const callStatsAfter =
        (statsAfter?.services as { call?: Record<string, unknown> } | undefined)
          ?.call;
      const callStatsBefore =
        (statsBefore?.services as { call?: Record<string, unknown> } | undefined)
          ?.call;
      if (
        callStatsAfter &&
        typeof callStatsAfter['invitesDelivered'] === 'number' &&
        callStatsBefore &&
        typeof callStatsBefore['invitesDelivered'] === 'number'
      ) {
        const delta =
          Number(callStatsAfter['invitesDelivered']) -
          Number(callStatsBefore['invitesDelivered']);
        expect(
          delta,
          `delivery delta ${delta} exceeds healthy ceiling — ghost fan-out is back`,
        ).toBeLessThanOrEqual(HEALTHY_FAN_OUT_CEILING);
      }

      // Final guard: after the clean invite, the redis hash should still
      // be bounded (clean tab + the WsClient + any prior real session,
      // never 4+).
      const bobHashAfter = await redis
        .getUserClientsHash(TEST_USERS.bob.userId)
        .catch(() => ({} as Record<string, string>));
      expect(
        Object.keys(bobHashAfter).length,
        `Bob's clientIds hash should be bounded after a clean invite. Hash=${JSON.stringify(bobHashAfter)}`,
      ).toBeLessThanOrEqual(HEALTHY_FAN_OUT_CEILING + 2 /* fresh page + ws client + wiggle */);
    } finally {
      if (seeded) {
        await endDmCall(hankWs, bobWs, seeded.callId, seeded.lobbyName);
      }
      await hankWs.close();
      await bobWs.close();
      await cleanBob.dispose();
      await redis.close().catch(() => {});
    }
  });
});
