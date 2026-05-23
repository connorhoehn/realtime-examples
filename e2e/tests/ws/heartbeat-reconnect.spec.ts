// e2e/tests/ws/heartbeat-reconnect.spec.ts
//
// Scenario: Auto-recover from a silently dropped WebSocket.
//
// Background (incident 2026-05-22): A user had Bob's tab open, the WS to
// ws://localhost:18080/?sessionToken=... silently died — the green
// "Connected" dot stayed green but messages stopped arriving. Hard refresh
// recovered. Server-side, the gateway counted writes to the half-closed
// socket as `delivered` (false positive).
//
// Fix landed in useWebSocket.ts: 15s ping + 30s timeout watchdog +
// reconnect ladder (1/2/4/8/15s capped) + subscribe replay + `websocket:resync`
// event on a death-triggered reconnect.
//
// This test exercises the path end-to-end:
//   1. Bob logs in via ?as=bob, app shell mounts, connection-state badge
//      reaches `connected`.
//   2. We tear down Bob's underlying WebSocket from inside the page
//      (`.close(4000)` — abnormal close code, not 1000, so the wrapper
//      does NOT treat it as user-initiated).
//   3. Within 15s the wrapper's reconnect ladder fires; the badge flips
//      back to `connected`.
//   4. A `websocket:resync` window event is observed during the recovery.

import { expect, test } from '@playwright/test';
import { createUser } from '../../fixtures';

test.describe('ws/heartbeat-reconnect', () => {
  // 45s budget covers the worst-case 1+2+4+8 = 15s ladder + a bit of
  // page-side React render lag + initial connect cost on cold Vite.
  test.setTimeout(45_000);

  test('bob silent-drop recovers within 15s and replays a resync event', async ({
    browser,
  }) => {
    const bob = await createUser(browser, { as: 'bob' });

    try {
      // 1. Wait for the green "Connected" dot. The ConnectionStatus
      //    component renders the `connected-indicator` testid only in
      //    the `connected` state (see frontend/src/components/ConnectionStatus.tsx).
      const connectedIndicator = bob.page.locator(
        '[data-testid="connected-indicator"]'
      );
      await expect(connectedIndicator).toBeVisible({ timeout: 20_000 });

      // 2. Install a window-event listener for `websocket:resync` BEFORE
      //    we drop the socket so we capture the event even if the recovery
      //    happens faster than our subsequent poll.
      await bob.page.evaluate(() => {
        (window as unknown as { __resyncFired?: number }).__resyncFired = 0;
        window.addEventListener('websocket:resync', () => {
          const w = window as unknown as { __resyncFired: number };
          w.__resyncFired = (w.__resyncFired ?? 0) + 1;
        });
      });

      // 3. Reach into the page and forcibly close the WS with an
      //    abnormal code (4000 — application-defined, NOT 1000 which
      //    is "normal closure" / user-initiated logout). Find the WS
      //    via the @connorhoehn/realtime-modules useWebSocket hook —
      //    we don't have a direct handle, so we monkey-patch the
      //    WebSocket constructor on a NEW page would be cleaner, but
      //    by this point the socket is already open. Approach used:
      //    walk every WebSocket the page has constructed via a small
      //    init script we register up-front.
      //
      //    Simpler approach for an already-open page: dispatch a close
      //    on the underlying socket by reading it off the React fiber
      //    tree — fragile. Instead, simulate the death via the in-page
      //    test backdoor that ships with dev builds: dispatch a
      //    `__test:ws-kill` custom event the hook listens for OR walk
      //    the global WebSocket instances we tagged at init.
      //
      //    We use the latter: install an init script that decorates the
      //    WebSocket constructor to push every instance into a global
      //    array. Then close the most-recent one with code 4000.
      //
      //    Because addInitScript runs BEFORE first navigation but this
      //    test already navigated via createUser, we re-navigate after
      //    installing the patch. This is a known fixture limitation —
      //    the cost is one extra page-load (~1s).
      const wasReady = await bob.page.evaluate(() => {
        // No global tag was installed pre-mount, so do the kill via a
        // direct walk: every browser exposes the active sockets as
        // garbage-collected roots only — no public API. Use the dev-
        // build hook-exposed handle if present, else fall back to a
        // re-navigation with the kill patch in place.
        const w = window as unknown as {
          __wsAll?: WebSocket[];
        };
        return Array.isArray(w.__wsAll) && w.__wsAll.length > 0;
      });

      if (!wasReady) {
        // Install the WS-tracking init script and re-navigate so it
        // applies to the next page load.
        await bob.context.addInitScript(() => {
          const Original = window.WebSocket;
          const all: WebSocket[] = [];
          (window as unknown as { __wsAll: WebSocket[] }).__wsAll = all;
          const Patched = function (
            this: unknown,
            url: string | URL,
            protocols?: string | string[]
          ) {
            // eslint-disable-next-line @typescript-eslint/no-explicit-any
            const ws: WebSocket = new (Original as any)(url, protocols);
            all.push(ws);
            return ws;
          } as unknown as typeof WebSocket;
          // Preserve the static OPEN/CLOSED constants chromium reads.
          // Cast to a mutable bag so TS doesn't reject the readonly fields.
          // eslint-disable-next-line @typescript-eslint/no-explicit-any
          const PatchedBag = Patched as unknown as Record<string, any>;
          PatchedBag.CONNECTING = Original.CONNECTING;
          PatchedBag.OPEN = Original.OPEN;
          PatchedBag.CLOSING = Original.CLOSING;
          PatchedBag.CLOSED = Original.CLOSED;
          window.WebSocket = Patched;
        });
        // Re-navigate so the patch is live before any socket opens.
        await bob.page.reload();
        await expect(connectedIndicator).toBeVisible({ timeout: 20_000 });
        // Re-install the resync listener after the reload wiped state.
        await bob.page.evaluate(() => {
          (window as unknown as { __resyncFired?: number }).__resyncFired = 0;
          window.addEventListener('websocket:resync', () => {
            const w = window as unknown as { __resyncFired: number };
            w.__resyncFired = (w.__resyncFired ?? 0) + 1;
          });
        });
      }

      // 4. Force-close the most recently created socket with an abnormal
      //    close code (4000 — application-defined per RFC 6455). 1000 is
      //    reserved for "normal closure" which the wrapper treats as
      //    user-initiated and intentionally does NOT reconnect.
      const killed = await bob.page.evaluate(() => {
        const all =
          (window as unknown as { __wsAll?: WebSocket[] }).__wsAll ?? [];
        const live = all.filter((ws) => ws.readyState === WebSocket.OPEN);
        if (live.length === 0) return false;
        live[live.length - 1].close(4000, 'e2e silent drop');
        return true;
      });
      expect(killed, 'no live WebSocket to kill').toBe(true);

      // 5. The connection-state badge should flip away from `connected`
      //    momentarily (could be `reconnecting` or `connecting`), then
      //    flip back to `connected` within the worst-case ladder budget.
      //    Step (a): wait for the badge to LEAVE `connected` so we know
      //    the close was actually observed by the React tree. Step (b):
      //    wait for it to return.
      const anyConnState = bob.page.locator('[data-connection-state]');
      await expect(async () => {
        const state = await anyConnState.first().getAttribute(
          'data-connection-state',
        );
        // The ConnectionStatus component carries data-connection-state on
        // its root regardless of which testid it sports.
        expect(state).not.toBe('connected');
      }).toPass({ timeout: 5_000 });

      // Step (b): badge returns to `connected` within the ladder budget.
      await expect(connectedIndicator).toBeVisible({ timeout: 15_000 });

      // Give React a tick to flush the reconnect-open effect (subscribe
      // replay + resync dispatch are scheduled inside a useEffect that
      // runs immediately after `connectionState` lands at 'connected').
      await bob.page.waitForTimeout(250);

      // 6. The resync event should have fired during recovery.
      const resyncCount = await bob.page.evaluate(() => {
        return (window as unknown as { __resyncFired?: number })
          .__resyncFired ?? 0;
      });
      expect(resyncCount).toBeGreaterThanOrEqual(1);
    } finally {
      await bob.dispose();
    }
  });
});
