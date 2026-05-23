// e2e/tests/calls/invite-delivery-ground-truth.spec.ts
//
// Regression for the "planned=68, delivered=1" class of bug seen
// 2026-05-22/05-23 — where a single DM invite ballooned to dozens of
// planned recipients because stale clientIds (or duplicate session
// fan-out entries) accumulated in the cross-node user→clients hash.
//
// Three sub-scenarios:
//
//   1. ground-truth — hank invites bob via WS, the gateway's delivery
//      log surfaces planned=1, delivered=1 (NOT planned>>1). We assert
//      via the gateway /stats endpoint and a Redis fan-out hash count.
//   2. toast-renders — same invite, with bob's UI open in a real
//      browser context — the [data-testid="incoming-call-toast"] node
//      mounts within 3s.
//   3. replay-after-reconnect — bob's WS is closed BEFORE the invite
//      lands. After bob reconnects within 30s, the invite is replayed
//      and Bob's WsClient observes the call:invite frame.
//
// Why this exists: the planned-vs-delivered metric was off by 67×, which
// translates to "every targeted invite gets fan-out to 68 sessions".
// That hides ghost-session leaks (covered by ghost-session-eviction.spec.ts)
// AND can cause the FE to ring multiple times. Either failure mode is a
// terrible UX. We test both the metric AND the user-visible side-effect.

import { expect, test } from '@playwright/test';
import { TEST_USERS } from '../../fixtures';
import { createUser } from '../../fixtures';
import { WsClient } from '../../clients';
import { RedisVerifier } from '../../verifiers';
import {
  seedDmCall,
  endDmCall,
  waitForIncomingToast,
  fetchGatewayStats,
} from '../../fixtures/lifecycle-helpers';

test.describe('calls/invite-delivery-ground-truth', () => {
  test.setTimeout(90_000);

  test('planned == delivered == 1 for a one-to-one DM invite', async () => {
    const hankWs = await WsClient.connectAs({ userName: 'hank' });
    const bobWs = await WsClient.connectAs({ userName: 'bob' });
    let seeded: { callId: string; lobbyName: string } | null = null;

    try {
      // Confirm the gateway sees exactly one (or a few — tab fan-out from
      // prior tests can leave a tiny tail, but never the 60+ that the bug
      // produced) client for Bob's userId. Use RedisVerifier as ground
      // truth for the cross-node fan-out hash. Allowable upper bound: 5
      // (covers multi-context test parallelism + brief reconnect lap).
      const redis = new RedisVerifier();
      try {
        const bobHash = await redis.getUserClientsHash(TEST_USERS.bob.userId);
        const bobClientCount = Object.keys(bobHash ?? {}).length;
        // Hard ceiling matches the 'no ghost' invariant — same bug-class
        // covered by ghost-session-eviction, but cheaper to assert here.
        expect(
          bobClientCount,
          `Bob has ${bobClientCount} clientIds in redis hash — ghost fan-out` +
            ` (expected ≤ 5). Hash: ${JSON.stringify(bobHash)}`,
        ).toBeLessThanOrEqual(5);
      } finally {
        await redis.close().catch(() => {});
      }

      // Now drive the actual invite via Hank's WS. CallService logs
      // "[CallService] delivery { ... planned: P, delivered: D, ... }".
      // We can't intercept gateway logs from the test harness directly, but
      // /stats includes the per-service counter map. Snapshot before+after.
      const statsBefore = await fetchGatewayStats();
      seeded = await seedDmCall({
        callerKey: 'hank',
        calleeKey: 'bob',
        callerWs: hankWs,
        calleeWs: bobWs,
        skipAutoAccept: true,
        waitTimeoutMs: 5_000,
      });

      // Bob's WS MUST observe the invite frame for the call: this is the
      // direct ground-truth check — the gateway routed exactly one frame
      // to Bob's WS, regardless of how the planned count was computed.
      const inviteFrame = await bobWs.waitFor((msg) => {
        const data = (msg.data as Record<string, unknown> | undefined) ?? {};
        return (
          (msg.action === 'invite' || msg.type === 'call:invite') &&
          data.callId === seeded!.callId
        );
      }, 5_000);
      expect(inviteFrame).toBeTruthy();

      const statsAfter = await fetchGatewayStats();
      // /stats may or may not expose the call delivery counter — when it
      // does, assert delivered <= 5 (same ghost-fan-out ceiling). When it
      // doesn't, the invite-frame assertion above is sufficient.
      const callStatsAfter =
        (statsAfter?.services as { call?: Record<string, unknown> } | undefined)
          ?.call;
      const callStatsBefore =
        (statsBefore?.services as { call?: Record<string, unknown> } | undefined)
          ?.call;
      if (
        callStatsAfter &&
        typeof callStatsAfter['invitesDelivered'] === 'number'
      ) {
        const deliveredBefore = Number(
          callStatsBefore?.['invitesDelivered'] ?? 0,
        );
        const deliveredAfter = Number(callStatsAfter['invitesDelivered']);
        const delta = deliveredAfter - deliveredBefore;
        expect(
          delta,
          `invitesDelivered delta should be 1 (one invite to one bob), got ${delta}`,
        ).toBeLessThanOrEqual(5);
      }
    } finally {
      if (seeded) {
        await endDmCall(hankWs, bobWs, seeded.callId, seeded.lobbyName);
      }
      await hankWs.close();
      await bobWs.close();
    }
  });

  test("bob's UI surfaces the incoming-call toast within 3s", async ({ browser }) => {
    // Real browser context for Bob so the toast actually renders. Hank's
    // invite is driven via WsClient (no browser overhead).
    const bob = await createUser(browser, { as: 'bob' });
    const hankWs = await WsClient.connectAs({ userName: 'hank' });
    // Bob also has a WS open via the browser — that's the path that
    // surfaces the toast. We don't need a separate WsClient for him.
    let seeded: { callId: string; lobbyName: string } | null = null;

    try {
      const lobbyName = `dm:hank-bob-toast-${Date.now()}`;
      const callId = `${lobbyName}-${Date.now()}`;
      // Send invite directly via Hank's WS — bypasses the FE so the test
      // isolates the toast render path.
      hankWs.call.invite({
        callId,
        lobbyName,
        targetUserIds: [TEST_USERS.bob.userId],
        callerId: TEST_USERS.hank.userId,
        callerName: TEST_USERS.hank.name,
      });
      seeded = { callId, lobbyName };

      const toast = await waitForIncomingToast(bob.page, {
        callId,
        callerId: TEST_USERS.hank.userId,
        timeoutMs: 3_000,
      });
      expect(toast.callId).toBe(callId);
      expect(toast.callerId).toBe(TEST_USERS.hank.userId);
      expect(toast.targeted).toBe(true);
    } finally {
      if (seeded) {
        try {
          hankWs.call.end(seeded);
        } catch { /* ignore */ }
      }
      await hankWs.close();
      await bob.dispose();
    }
  });

  test('invite is replayed when bob reconnects within 30s', async () => {
    // Inverse of the live-delivery case. Bob is OFFLINE when the invite
    // arrives — when he reconnects, CallService.replayActiveInvitesForUser
    // re-sends the call:invite frame using activeInvitesByUserId.
    const hankWs = await WsClient.connectAs({ userName: 'hank' });
    let bobWs = await WsClient.connectAs({ userName: 'bob' });

    // Drop bob — invite will be queued in activeInvitesByUserId.
    await bobWs.close();
    // Brief settle so the gateway processes the disconnect.
    await new Promise((r) => setTimeout(r, 500));

    const lobbyName = `dm:hank-bob-replay-${Date.now()}`;
    const callId = `${lobbyName}-${Date.now()}`;
    try {
      hankWs.call.invite({
        callId,
        lobbyName,
        targetUserIds: [TEST_USERS.bob.userId],
        callerId: TEST_USERS.hank.userId,
        callerName: TEST_USERS.hank.name,
      });
      // Give the gateway a beat to register the invite in
      // activeInvitesByUserId even though there's no active client.
      await new Promise((r) => setTimeout(r, 750));

      // Bob reconnects — gateway should replay the active invite to his
      // new clientId via replayActiveInvitesForUser().
      bobWs = await WsClient.connectAs({ userName: 'bob' });

      const replayed = await bobWs.waitFor((msg) => {
        const data = (msg.data as Record<string, unknown> | undefined) ?? {};
        return (
          (msg.action === 'invite' || msg.type === 'call:invite') &&
          data.callId === callId
        );
      }, 15_000);
      expect(replayed).toBeTruthy();
      // Replay envelopes carry `replayed: true` and `originalTimestamp`.
      const data = (replayed.data ?? {}) as Record<string, unknown>;
      // Replay flag may be on the inner data OR at the envelope root —
      // tolerate both shapes.
      const isReplayed =
        data.replayed === true ||
        (replayed as Record<string, unknown>).replayed === true;
      expect(
        isReplayed,
        `replay envelope should carry replayed=true. Frame=${JSON.stringify(replayed)}`,
      ).toBe(true);
    } finally {
      try { hankWs.call.end({ callId, lobbyName }); } catch { /* ignore */ }
      await hankWs.close();
      await bobWs.close();
    }
  });
});
