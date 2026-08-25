// e2e/tests/calls/media-effects.spec.ts
//
// GATE: camera media effects (filters / backgrounds / face FX) must
// actually reach the WIRE — not just the local preview. The published
// track is swapped to a canvas-composited one when an effect activates
// (lvs-react transformVideoTrack + replaceLocalVideoTrack), so the
// remote peer's tile is the only honest place to assert.
//
// Signal: the e2e fake camera paints a SATURATED per-user hue
// (fixtures/fakeCamera.ts, hsl(H, 70%, 35%)). The B&W filter preset is
// `grayscale(1)`, so:
//   colorful  → mean channel spread far above 25
//   filtered  → mean channel spread near 0
// We sample by drawing the tile's <video> onto a probe canvas.
//
// Three legs, each of which bites on a distinct failure:
//   1. local self-view goes gray  → engine pipeline works at all
//   2. REMOTE tile goes gray      → replaceTrack actually swapped the
//                                   published track (the real contract)
//   3. remote returns to color on 'None' → deactivation swaps the raw
//                                   track back (no one is stuck filtered)

import { expect, test, type Page } from '@playwright/test';
import { createUserPair } from '../../fixtures';
import { Hangout } from '../../page-objects';

/** Mean per-pixel channel spread (max−min of r,g,b) of the current video
 *  frame, or -1 when the tile/video is missing or has no frames yet —
 *  distinguishable from a legitimately gray 0 (verification-trap rule). */
async function channelSpread(page: Page, tileSelector: string): Promise<number> {
  return page.evaluate((sel) => {
    const video = document.querySelector(`${sel} video`) as HTMLVideoElement | null;
    if (!video || video.videoWidth === 0) return -1;
    const w = 64;
    const h = 36;
    const probe = document.createElement('canvas');
    probe.width = w;
    probe.height = h;
    const ctx = probe.getContext('2d');
    if (!ctx) return -1;
    ctx.drawImage(video, 0, 0, w, h);
    const { data } = ctx.getImageData(0, 0, w, h);
    let total = 0;
    const pixels = w * h;
    for (let i = 0; i < data.length; i += 4) {
      const r = data[i];
      const g = data[i + 1];
      const b = data[i + 2];
      total += Math.max(r, g, b) - Math.min(r, g, b);
    }
    return total / pixels;
  }, tileSelector);
}

/** Poll until the tile's spread satisfies `ok`, else throw with history. */
async function waitForSpread(
  page: Page,
  tileSelector: string,
  ok: (spread: number) => boolean,
  what: string,
  timeoutMs = 15_000,
): Promise<number> {
  const deadline = Date.now() + timeoutMs;
  const history: number[] = [];
  while (Date.now() < deadline) {
    const s = await channelSpread(page, tileSelector);
    history.push(Math.round(s * 10) / 10);
    if (s >= 0 && ok(s)) return s;
    await page.waitForTimeout(400);
  }
  throw new Error(
    `waitForSpread: ${what} never satisfied on ${tileSelector}; ` +
      `spread samples: [${history.slice(-15).join(', ')}]`,
  );
}

const COLORFUL = (s: number) => s > 25; // saturated fake-camera hue
const GRAY = (s: number) => s < 8; // grayscale(1) output (encoder noise margin)

test.describe('calls/media-effects', () => {
  test.setTimeout(150_000);

  test('B&W filter reaches the remote peer and reverts cleanly', async ({ browser }) => {
    const pair = await createUserPair(browser, { a: { as: 'hank' }, b: { as: 'carol' } });
    try {
      const hank = new Hangout(pair.a.page);
      const carol = new Hangout(pair.b.page);
      await hank.openHangout();
      await carol.acceptIncomingCall();
      await hank.waitForRemoteCount(1, 20_000);
      await carol.waitForRemoteCount(1, 20_000);

      const remoteTile = '[data-testid="remote-tile"]';
      const localTile = '[data-testid="local-tile"]';

      // Baseline: both sides colorful (also proves the probe works —
      // a broken sampler would fail HERE, not silently pass later).
      await waitForSpread(pair.b.page, remoteTile, COLORFUL, 'baseline color on carol');
      await waitForSpread(pair.a.page, localTile, COLORFUL, 'baseline color on hank self-view');

      // Hank enables the B&W filter via the effects tray.
      await pair.a.page.locator('[data-testid="media-effects-open"]').first().click();
      await pair.a.page
        .locator('[data-testid="effects-filter-bw"]')
        .first()
        .click({ timeout: 5_000 });

      // 1. Local pipeline live.
      await waitForSpread(pair.a.page, localTile, GRAY, 'grayscale on hank self-view');
      // 2. The wire contract: carol's REMOTE tile decodes grayscale.
      await waitForSpread(pair.b.page, remoteTile, GRAY, 'grayscale on carol remote tile');

      // 3. Deactivate → raw track swapped back, color returns for carol.
      await pair.a.page
        .locator('[data-testid="effects-filter-none"]')
        .first()
        .click({ timeout: 5_000 });
      await waitForSpread(pair.b.page, remoteTile, COLORFUL, 'color restored on carol remote tile');

      // Effects must never disturb the peer count (a republish that
      // drops/re-adds the member would flicker tiles).
      expect((await carol.getRemoteTiles()).length).toBe(1);
    } finally {
      await pair.disposeAll();
    }
  });
});
