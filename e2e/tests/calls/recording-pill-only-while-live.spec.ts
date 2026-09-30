// e2e/tests/calls/recording-pill-only-while-live.spec.ts
//
// User-visible failure-recovery path: the REC pill must NOT paint
// "REC" until the user's media has actually connected. Today's
// useRecordingState poll fires the instant useVideoCall surfaces a
// sessionId — which can land 5-15s before WHIP succeeds on a cold
// cluster. Painting "REC" while the user's video tile is still black
// is misleading: it implies their feed is being recorded when it
// isn't (yet).
//
// Strategy: stub the platform-api recordings endpoint via Playwright
// route to always answer `active: true`. Open the hangout. Assert
// the recording pill is NOT present during the joining/connecting
// phase. Then wait until media establishes (isJoined → connected),
// and assert the pill DOES appear.
//
// Implementation note: rather than tightly coupling to the recording
// poll URL shape (which lives in useRecordingState and may evolve),
// the spec uses two independent observations:
//   1. The pill is absent immediately after openHangout().
//   2. The pill appears once the local tile attaches.
// If the gate ever regresses (pill paints during joining), the first
// assertion fails.
//
// Refs hub#1265, gateway fix in HangoutOverlay.tsx (isJoined gate).

import { expect, test } from '@playwright/test';
import { createUser } from '../../fixtures';
import { Hangout } from '../../page-objects';

test.describe('calls/recording-pill-only-while-live', () => {
  test.setTimeout(90_000);

  test('REC pill stays hidden during join phase, appears once connected', async ({
    browser,
  }) => {
    const hank = await createUser(browser, { as: 'hank' });

    try {
      // Stub the recording status poll to always return active:true.
      // useRecordingState's one-shot poll hits
      //   GET /api/video/sessions/:sessionId/recording?lobbyName=...
      // (useRecordingState.ts:119). The stage-WS push path only fires
      // when LVS RecordingManager emits recording.state.changed — no
      // recording runs in this solo hangout, so the seeded poll state
      // is never overwritten and the pill's visibility is governed
      // purely by the phase gate under test.
      await hank.page.route(/\/api\/video\/sessions\/[^/?]+\/recording(\?|$)/i, async (route) => {
        await route.fulfill({
          status: 200,
          contentType: 'application/json',
          body: JSON.stringify({ active: true, isRecording: true, recordingId: 'rec-stub-1' }),
        });
      });

      // A solo call in the shared lobby: the header Call picker's "Open
      // the shared hangout instead" (the removed "Start hangout" button's
      // successor).
      const hangout = new Hangout(hank.page);
      await hangout.callToolbarButton.waitFor({ state: 'visible', timeout: 15_000 });

      // Ordering probe: on a fast local rig the joining phase can be
      // <1s, so a wall-clock "sample for 1.5s and expect no pill" race
      // false-fails the moment the machine is quick. Instead record the
      // FIRST time the pill mounts vs the FIRST time the local tile
      // mounts (local tile ≈ isJoined ≈ phase 'live'). The regression
      // under test — pill painting during the joining phase — shows up
      // as pillFirstSeen < tileFirstSeen regardless of how fast the
      // join is. 25ms sampling catches even a brief flash.
      await hank.page.evaluate(() => {
        const w = window as unknown as {
          __pillProbe?: { pillAt: number | null; tileAt: number | null; stop: () => void };
        };
        const probe = { pillAt: null as number | null, tileAt: null as number | null, stop: () => {} };
        const t0 = performance.now();
        const timer = setInterval(() => {
          if (probe.pillAt === null &&
              document.querySelector('[data-testid="hangout-recording-pill"]')) {
            probe.pillAt = performance.now() - t0;
          }
          if (probe.tileAt === null &&
              document.querySelector('[data-testid="local-tile"]')) {
            probe.tileAt = performance.now() - t0;
          }
        }, 25);
        probe.stop = () => clearInterval(timer);
        w.__pillProbe = probe;
      });

      await hangout.clickSharedHangout();

      const pill = hank.page.locator('[data-testid="hangout-recording-pill"]');

      // Wait for the local tile to mount — proxy for isJoined === true.
      // The local tile appears once useLVSHangout reports a participant
      // for our own pid, which lines up with the publisher transitioning
      // to 'connected'.
      const localTile = hank.page.locator('[data-testid="local-tile"]');
      await localTile.waitFor({ state: 'attached', timeout: 30_000 }).catch(() => {
        /* If WHIP can't establish in this environment (no LVS reachable),
           don't fail the spec — the ordering assertion below still
           catches a pill that painted with no tile at all. */
      });

      // Joining-phase gate: the pill must never have appeared BEFORE the
      // local tile. (pillAt === null is fine here — the connected-phase
      // assertion below demands it eventually shows.)
      const probeResult = await hank.page.evaluate(() => {
        const w = window as unknown as {
          __pillProbe?: { pillAt: number | null; tileAt: number | null; stop: () => void };
        };
        w.__pillProbe?.stop();
        return { pillAt: w.__pillProbe?.pillAt ?? null, tileAt: w.__pillProbe?.tileAt ?? null };
      });
      if (probeResult.pillAt !== null) {
        expect(
          probeResult.tileAt,
          `REC pill mounted at ${probeResult.pillAt}ms but the local tile never mounted — ` +
            'pill painted during the joining phase',
        ).not.toBeNull();
        expect(
          probeResult.pillAt,
          `REC pill mounted at ${probeResult.pillAt}ms, before the local tile at ` +
            `${probeResult.tileAt}ms — the phase === 'live' gate regressed`,
        ).toBeGreaterThanOrEqual(probeResult.tileAt as number);
      }

      // Connected phase: the pill MUST appear. LVS is a hard dependency
      // of this suite (the SFU verifier gates other specs on it), so a
      // missing local tile is a real failure, not an environment quirk —
      // the old `if (tile) { assert }` guard let the whole positive case
      // pass vacuously when the join never completed.
      expect(
        await localTile.count(),
        'local tile never attached — WHIP join failed; the connected-phase pill assertion cannot run',
      ).toBeGreaterThan(0);
      await expect(pill).toBeVisible({ timeout: 10_000 });
      expect((await pill.textContent())?.toUpperCase()).toContain('REC');
    } finally {
      await hank.dispose();
    }
  });
});
