// e2e/tests/calls/leave-eviction.spec.ts
//
// GATE: when a peer leaves, their tile must disappear from the survivors'
// grids promptly.
//
// Operator-reported: "I dropped and Alice still showed in the other tabs,
// frozen — it took like 30 seconds for her to disappear." Measured at the
// time: gateway `call.user-status: left` arrived at +13ms, the SFU's
// `producer.removed` not until +45,005ms (ICE consent timeout), and the tile
// finally cleared at +46,584ms. The client was waiting on the slow signal
// while the fast one had been sitting on the wire the whole time. After the
// fix: 169ms.
//
// Three peers, not two: a departure only produces `user-status: left` when
// the call CONTINUES for the others. With two peers the gateway emits a
// synthetic `ended` instead, which is a different code path and would not
// exercise this.
//
// The overlay assertion matters as much as the tile count — "0 remote tiles"
// must not be achievable by the survivor's overlay unmounting.

import { expect, test } from '@playwright/test';
import { createUserTrio } from '../../fixtures';
import { TEST_USERS } from '../../fixtures/dataSeeds';
import { WsClient } from '../../clients';
import { Hangout } from '../../page-objects';

/** Overlay-aware count. -1 distinguishes "overlay gone" from "no tiles". */
function countRemoteTiles(): number {
  const overlay = document.querySelector(
    '[data-testid="hangout-overlay"], [role="dialog"][aria-label*="hangout" i]',
  );
  if (!overlay) return -1;
  return overlay.querySelectorAll('[data-testid="remote-tile"]').length;
}

// Generous against the 169ms the fix measures, decisive against the ~46s bug.
// Sized so this fails loudly if the fast path regresses to the SFU's timeout
// rather than nagging on ordinary jitter.
const EVICTION_BUDGET_MS = 8_000;

test.describe('calls/leave-eviction', () => {
  test.setTimeout(120_000);

  test('a departed peer stops being rendered within seconds, not the SFU timeout', async ({
    browser,
  }) => {
    const trio = await createUserTrio(browser, {
      a: { as: 'hank' },
      b: { as: 'carol' },
      c: { as: 'bob' },
    });

    try {
      const hank = new Hangout(trio.a.page);
      const carol = new Hangout(trio.b.page);
      const bob = new Hangout(trio.c.page);

      await hank.openHangout([trio.b, trio.c]);
      await carol.acceptIncomingCall();
      await bob.acceptIncomingCall();

      // All three connected: hank sees carol + bob.
      await hank.waitForRemoteCount(2, 25_000);

      // Bob's tab goes away hard — the OS closes his gateway socket, while
      // his WebRTC flows just stop. That asymmetry is the whole bug.
      const departedAt = Date.now();
      await trio.c.dispose();

      let elapsed = -1;
      let sawOverlayDisappear = false;
      const deadline = departedAt + EVICTION_BUDGET_MS;
      while (Date.now() < deadline) {
        const tiles = await trio.a.page.evaluate(countRemoteTiles);
        if (tiles === -1) {
          sawOverlayDisappear = true;
          break;
        }
        if (tiles <= 1) {
          elapsed = Date.now() - departedAt;
          break;
        }
        await trio.a.page.waitForTimeout(100);
      }

      expect(
        sawOverlayDisappear,
        'survivor overlay unmounted — a tile count of 0 would be meaningless',
      ).toBe(false);
      expect(
        elapsed,
        `departed peer still rendered after ${EVICTION_BUDGET_MS}ms — the fast `
          + 'gateway signal is not driving eviction (regressed to the SFU timeout?)',
      ).toBeGreaterThanOrEqual(0);
      console.log(`[leave-eviction] tile cleared in ${elapsed}ms`);

      // The call goes on for the two who stayed.
      await expect(trio.a.page.locator('[data-testid="hangout-overlay"]')).toHaveCount(1);
      await hank.waitForRemoteCount(1, 10_000);
    } finally {
      await trio.disposeAll();
    }
  });

  // Silent socket death — the harder variant. The hard-close test above
  // covers the fan-out -> tile-eviction half of the chain (the OS sends a
  // clean WS close and the tile clears in <1s). This test covers the
  // DETECTION half: a peer whose machine sleeps / network drops sends
  // NOTHING — no FIN, no RST, and (critically) no pongs. Only the
  // gateway's liveness sweep (fd517303 — protocol ping every 10s,
  // terminate after 2 missed) can notice, measured at 13.5-16.4s.
  //
  // Deliberately a RAW WsClient test, not a browser test:
  //  - `context.setOffline(true)` is a NO-OP for an established
  //    WebSocket — CDP offline emulation blocks new requests at a layer
  //    ABOVE the network stack, while WS protocol pongs are answered
  //    BELOW it, so the "dead" socket keeps ponging and the sweep
  //    (correctly) never fires. Verified server-side 2026-08-24: zero
  //    sweep terminations across a 30s setOffline window.
  //  - node `ws` auto-ponds identically to a browser, and pausing the
  //    underlying TCP socket (`ws._socket.pause()`) buffers incoming
  //    pings unread — no pongs, no close frame. That is the honest
  //    silent-death shape.
  //
  // Budget 30s: comfortably above the sweep's worst-case phase
  // alignment (~25s), decisively below the ~46s SFU ICE-consent timeout
  // and the ~54s kernel TCP timeout the bug regresses to.
  test('a silently-dead socket is detected by the liveness sweep and announced to peers', async () => {
    test.setTimeout(90_000);
    const SILENT_DETECT_BUDGET_MS = 30_000;

    const hankWs = await WsClient.connectAs({ userName: 'hank' });
    const carolWs = await WsClient.connectAs({ userName: 'carol' });
    const bobWs = await WsClient.connectAs({ userName: 'bob' });

    // Unique callId + lobby so frames from other suites sharing this
    // gateway (or leftovers of earlier specs) can never satisfy the
    // assertion — fan-out false positives are real on this dev gateway.
    const callId = `leave-eviction-silent-${Date.now()}`;
    const lobbyName = `dm:leave-eviction-silent-${Date.now()}`;

    try {
      // Three participants so bob's departure CONTINUES the call — the
      // 2-person path emits a synthetic `ended` instead of
      // `user-status: left` and would not exercise the fan-out shape
      // the tile eviction listens for.
      hankWs.call.invite({
        callId,
        lobbyName,
        targetUserIds: [TEST_USERS.carol.userId, TEST_USERS.bob.userId],
        callerId: TEST_USERS.hank.userId,
        callerName: TEST_USERS.hank.name,
      });
      const isOurInvite = (msg: Record<string, unknown>): boolean => {
        const data = (msg.data as Record<string, unknown> | undefined) ?? {};
        return (msg.action === 'invite' || msg.type === 'call:invite') && data.callId === callId;
      };
      await carolWs.waitFor((m) => isOurInvite(m as unknown as Record<string, unknown>), 10_000);
      await bobWs.waitFor((m) => isOurInvite(m as unknown as Record<string, unknown>), 10_000);
      carolWs.call.accept({
        callId,
        callerId: TEST_USERS.hank.userId,
        lobbyName,
        targetUserIds: [TEST_USERS.hank.userId, TEST_USERS.carol.userId],
      });
      bobWs.call.accept({
        callId,
        callerId: TEST_USERS.hank.userId,
        lobbyName,
        targetUserIds: [TEST_USERS.hank.userId, TEST_USERS.bob.userId],
      });
      // Let both registrations land before killing the socket.
      await new Promise((r) => setTimeout(r, 1_000));

      // Silent death: pause the raw TCP socket. Incoming protocol pings
      // buffer unread — no pongs go out, no FIN/RST is ever sent.
      const rawSocket = (bobWs.ws as unknown as { _socket?: { pause: () => void } })._socket;
      expect(rawSocket, 'ws._socket must be reachable to simulate silent death').toBeTruthy();
      const pausedAt = Date.now();
      rawSocket!.pause();

      // The gateway must announce bob's departure to the survivors
      // within the budget — filtered to OUR callId and OUR departed
      // user, so nothing another suite does can fake a pass.
      await hankWs.waitFor((msg) => {
        const m = msg as unknown as { type?: string; action?: string; data?: Record<string, unknown> };
        if (m.type !== 'call' || m.action !== 'user-status') return false;
        const data = m.data ?? {};
        return data.status === 'left'
          && data.userId === TEST_USERS.bob.userId
          && data.callId === callId;
      }, SILENT_DETECT_BUDGET_MS);
      const elapsed = Date.now() - pausedAt;
      console.log(`[leave-eviction/silent] gateway announced silent death in ${elapsed}ms`);
      expect(elapsed).toBeLessThanOrEqual(SILENT_DETECT_BUDGET_MS);
    } finally {
      try { hankWs.call.end({ callId, lobbyName }); } catch { /* */ }
      await hankWs.close().catch(() => { /* */ });
      await carolWs.close().catch(() => { /* */ });
      // bob's socket is paused — a graceful close would hang waiting for
      // the close handshake. Destroy the TCP socket directly.
      try {
        (bobWs.ws as unknown as { _socket?: { destroy: () => void } })._socket?.destroy();
      } catch { /* */ }
    }
  });
});
