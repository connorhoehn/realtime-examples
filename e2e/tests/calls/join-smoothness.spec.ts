// e2e/tests/calls/join-smoothness.spec.ts
//
// GATE: the first seconds of a call must be SMOOTH — no freeze/play
// intervals. This is the operator's thrice-reported bug, root-caused
// 2026-08-24 (LVS 9d44fa9) and never allowed to return:
//
//   mediasoup is ICE-lite, so its selected tuple follows whichever valid
//   remote tuple sent data most recently. On this host, SFU→Chrome UDP
//   RTP silently never arrives while UDP STUN validates — so Chrome's
//   periodic connectivity checks flipped the selected tuple tcp↔udp
//   (measured 88 flips in 15s) and media black-holed on every
//   UDP-selected interval: ~1s frozen / ~1s playing, audio and video
//   both, healing only at ~15s when ICE checks quiet down. Dev now runs
//   TCP-only candidates (resolveIceTransportPolicy).
//
// The assertion is decoded-frame continuity on the REMOTE tile, which is
// the user-visible truth: after a settle grace, no 750ms window may pass
// with zero frames decoded. Before the fix this failed with SIX such
// windows per join; after, none (2-3 frames per 250ms sample from
// ~750ms). The local self-view was always smooth — asserting on it
// would prove nothing (verification-trap rule: assert the thing that
// was actually broken).

import { expect, test } from '@playwright/test';
import { createUserPair } from '../../fixtures';
import { Hangout } from '../../page-objects';

// Sample decoded-frame counts on the remote tile every SAMPLE_MS.
const SAMPLE_MS = 250;
// Watch the window where the bug lived (it healed at ~15s — a gate that
// stopped earlier could miss a regression that merely shortens it).
const WATCH_MS = 16_000;
// Ignore the first moments: WHEP negotiation + first keyframe are
// legitimately not instant. The bug's freezes ran the WHOLE window, so
// this grace cannot mask a real regression.
const SETTLE_GRACE_MS = 3_000;
// A freeze = this many consecutive zero-frame samples (750ms). The bug
// produced multi-second freezes; ordinary jitter produces isolated
// single-sample zeros, which are tolerated.
const FREEZE_SAMPLES = 3;

test.describe('calls/join-smoothness', () => {
  test.setTimeout(120_000);

  test('the remote tile decodes continuously through the join window', async ({ browser }) => {
    const pair = await createUserPair(browser, { a: { as: 'hank' }, b: { as: 'carol' } });
    try {
      const hank = new Hangout(pair.a.page);
      const carol = new Hangout(pair.b.page);
      await hank.openHangout(pair.b);
      await carol.acceptIncomingCall();
      await hank.waitForRemoteCount(1, 20_000);

      // Sample in-page: getVideoPlaybackQuality().totalVideoFrames on the
      // remote tile's <video>. Delta per tick = frames decoded that tick.
      const samples: number[] = await pair.a.page.evaluate(
        async ({ sampleMs, watchMs }) => {
          const deltas: number[] = [];
          let last = -1;
          const t0 = performance.now();
          while (performance.now() - t0 < watchMs) {
            const tile = document.querySelector('[data-testid="remote-tile"] video') as
              | HTMLVideoElement
              | null;
            const q = tile?.getVideoPlaybackQuality?.();
            const total = q ? q.totalVideoFrames : -1;
            if (total >= 0) {
              deltas.push(last >= 0 ? total - last : 0);
              last = total;
            } else {
              // Tile missing counts as a freeze sample — a gate must not
              // go green because the surface it measures unmounted.
              deltas.push(-1);
            }
            await new Promise((r) => setTimeout(r, sampleMs));
          }
          return deltas;
        },
        { sampleMs: SAMPLE_MS, watchMs: WATCH_MS },
      );

      const graceSamples = Math.ceil(SETTLE_GRACE_MS / SAMPLE_MS);
      const watched = samples.slice(graceSamples);

      expect(
        watched.length,
        'sampling loop produced too few samples to judge smoothness',
      ).toBeGreaterThan(30);
      expect(
        watched.filter((d) => d === -1).length,
        'remote tile <video> disappeared mid-watch — cannot certify smoothness',
      ).toBe(0);

      // Find freeze runs: >= FREEZE_SAMPLES consecutive zero-frame ticks.
      const freezes: Array<{ atMs: number; lengthMs: number }> = [];
      let run = 0;
      watched.forEach((d, i) => {
        if (d === 0) {
          run += 1;
        } else {
          if (run >= FREEZE_SAMPLES) {
            freezes.push({
              atMs: SETTLE_GRACE_MS + (i - run) * SAMPLE_MS,
              lengthMs: run * SAMPLE_MS,
            });
          }
          run = 0;
        }
      });
      if (run >= FREEZE_SAMPLES) {
        freezes.push({
          atMs: SETTLE_GRACE_MS + (watched.length - run) * SAMPLE_MS,
          lengthMs: run * SAMPLE_MS,
        });
      }

      const totalFrames = watched.reduce((a, d) => a + Math.max(0, d), 0);
      console.log(
        `[join-smoothness] ${totalFrames} frames over ${watched.length} samples; ` +
          `freezes: ${freezes.length ? JSON.stringify(freezes) : 'none'}`,
      );

      expect(
        freezes,
        'freeze/play intervals are back in the join window — check ICE tuple ' +
          'flapping first (iceSelectedTuple in /api/debug/state; LVS 9d44fa9)',
      ).toEqual([]);
      // And the stream must be genuinely flowing, not trickling.
      expect(totalFrames).toBeGreaterThan(watched.length); // > 1 frame/250ms avg
    } finally {
      await pair.disposeAll();
    }
  });
});
