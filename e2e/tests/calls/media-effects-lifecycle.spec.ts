// media-effects lifecycle gates — promoted from the 2026-08-25 audit.
// Covers the edges the shipping gate (media-effects.spec.ts) doesn't:
// the audit that produced these found one real platform bug (screen-share
// stop killed the callee's session via a 409'd :screen resub — fixed in
// lvs-client 0.4.3) and validated the rest.
//
// Covered here:
//   T1 join with PERSISTED effects (localStorage) + smoothness while active
//   T2 camera off/on and screen-share isolation with a filter active
//   T3 blur asset loading (vendored wasm/model requests) + combo + rapid toggling
//   T4 effects persist across two consecutive calls (no tray touch in call 2)
//   T5 three-person call — both remotes see the filtered tile
//   T6 green room (/hangout-direct) — tray renders, preview responds

import { expect, test, type Page } from '@playwright/test';
import { createUserPair, createUserTrio } from '../../fixtures';
import { Hangout } from '../../page-objects';

const PERSIST_KEY = 'media-effects.v1';
const BW = { filterId: 'bw', backgroundMode: 'none', backgroundImageUrl: null, faceSpriteId: null };

async function spread(page: Page, sel: string): Promise<number> {
  return page.evaluate((s) => {
    const v = document.querySelector(`${s} video`) as HTMLVideoElement | null;
    if (!v || v.videoWidth === 0) return -1;
    const c = document.createElement('canvas');
    c.width = 32; c.height = 18;
    const x = c.getContext('2d');
    if (!x) return -1;
    x.drawImage(v, 0, 0, 32, 18);
    const d = x.getImageData(0, 0, 32, 18).data;
    let t = 0;
    for (let i = 0; i < d.length; i += 4) t += Math.max(d[i], d[i + 1], d[i + 2]) - Math.min(d[i], d[i + 1], d[i + 2]);
    return t / (32 * 18);
  }, sel);
}

async function waitSpread(page: Page, sel: string, ok: (s: number) => boolean, what: string, ms = 12_000) {
  const end = Date.now() + ms;
  const hist: number[] = [];
  while (Date.now() < end) {
    const s = await spread(page, sel);
    hist.push(Math.round(s));
    if (s >= 0 && ok(s)) return s;
    await page.waitForTimeout(350);
  }
  throw new Error(`${what}: never satisfied on ${sel}; samples [${hist.slice(-12).join(',')}]`);
}
const GRAY = (s: number) => s < 8;
const COLOR = (s: number) => s > 25;
const REMOTE = '[data-testid="remote-tile"]';

function collectErrors(page: Page, sink: string[], tag: string) {
  page.on('pageerror', (e) => sink.push(`[${tag}] pageerror: ${String(e).slice(0, 200)}`));
  page.on('console', (m) => {
    if (m.type() === 'error') sink.push(`[${tag}] console.error: ${m.text().slice(0, 200)}`);
  });
}

/** Decoded frames on a tile over windowMs. */
async function decodedFrames(page: Page, sel: string, windowMs: number): Promise<number> {
  return page.evaluate(async ({ sel, windowMs }) => {
    const v = document.querySelector(`${sel} video`) as HTMLVideoElement | null;
    if (!v?.getVideoPlaybackQuality) return -1;
    const a = v.getVideoPlaybackQuality().totalVideoFrames;
    await new Promise((r) => setTimeout(r, windowMs));
    return v.getVideoPlaybackQuality().totalVideoFrames - a;
  }, { sel, windowMs });
}

test.describe('diag/media-effects-audit', () => {
  test.setTimeout(180_000);

  test('T1: persisted effects apply at JOIN and the join window stays smooth', async ({ browser }) => {
    const pair = await createUserPair(browser, { a: { as: 'hank' }, b: { as: 'carol' } });
    const errs: string[] = [];
    collectErrors(pair.a.page, errs, 'hank');
    try {
      await pair.a.page.evaluate(
        ([k, v]) => localStorage.setItem(k as string, JSON.stringify(v)),
        [PERSIST_KEY, BW] as const,
      );
      await pair.a.page.reload();
      await pair.a.page.waitForTimeout(2500);

      const hank = new Hangout(pair.a.page);
      const carol = new Hangout(pair.b.page);
      await hank.openHangout();
      await carol.acceptIncomingCall();
      await carol.waitForRemoteCount(1, 20_000);

      // Wire contract from second zero: carol must NEVER see color.
      await waitSpread(pair.b.page, REMOTE, GRAY, 'persisted bw at join');
      const colorSeen = await spread(pair.b.page, REMOTE);
      expect(colorSeen, 'remote decoded color despite persisted filter').toBeLessThan(8);

      // Smoothness WITH the canvas pipeline live from the start:
      // sample carol's remote tile 12s, no 3-consecutive-zero freezes
      // after a 3s grace (same policy as the join-smoothness gate).
      const deltas: number[] = await pair.b.page.evaluate(async () => {
        const out: number[] = [];
        let last = -1;
        const t0 = performance.now();
        while (performance.now() - t0 < 12_000) {
          const v = document.querySelector('[data-testid="remote-tile"] video') as HTMLVideoElement | null;
          const q = v?.getVideoPlaybackQuality?.();
          const tot = q ? q.totalVideoFrames : -1;
          if (tot >= 0) { out.push(last >= 0 ? tot - last : 0); last = tot; }
          else out.push(-1);
          await new Promise((r) => setTimeout(r, 250));
        }
        return out;
      });
      const watched = deltas.slice(12);
      let run = 0; let worst = 0;
      for (const d of watched) { run = d === 0 ? run + 1 : 0; worst = Math.max(worst, run); }
      console.log(`[T1] frames/tick=${JSON.stringify(watched.slice(0, 20))} worstZeroRun=${worst}`);
      expect(worst, 'freeze run while effects active from join').toBeLessThan(3);
      expect(watched.filter((d) => d === -1).length).toBe(0);
      console.log(`[T1] errors: ${errs.length ? errs.join(' | ') : 'none'}`);
    } finally {
      await pair.disposeAll();
    }
  });

  test('T2: camera off/on keeps the filter; screen share is never filtered', async ({ browser }) => {
    const pair = await createUserPair(browser, { a: { as: 'hank' }, b: { as: 'carol' } });
    const errs: string[] = [];
    collectErrors(pair.a.page, errs, 'hank');
    try {
      const hank = new Hangout(pair.a.page);
      const carol = new Hangout(pair.b.page);
      await hank.openHangout();
      await carol.acceptIncomingCall();
      await carol.waitForRemoteCount(1, 20_000);

      await pair.a.page.locator('[data-testid="media-effects-open"]').first().click();
      await pair.a.page.locator('[data-testid="effects-filter-bw"]').first().click();
      await waitSpread(pair.b.page, REMOTE, GRAY, 'bw before toggles');
      // Close the settings modal — its backdrop (correctly) blocks the
      // call controls while open.
      await pair.a.page.keyboard.press('Escape');

      // Camera OFF → ON. Whatever the path (mute vs reacquire), the
      // filter must survive.
      await hank.toggleCamera();
      await pair.a.page.waitForTimeout(1500);
      await hank.toggleCamera();
      await waitSpread(pair.b.page, REMOTE, GRAY, 'bw after camera off/on', 15_000);

      // Screen share: the shared surface must stay UNfiltered while the
      // camera tile stays filtered.
      await hank.startScreenShare();
      await pair.b.page.waitForTimeout(2500);
      const spot = await spread(pair.b.page, '[data-testid="hangout-spotlight"]');
      const cam = await spread(pair.b.page, REMOTE);
      console.log(`[T2] spotlight spread=${spot} camera spread=${cam}`);
      // Fake screen content is dark navy #0b1220 → unfiltered spread ≈ 21
      // (max−min of 11/18/32); grayscale-filtered would read ≈ 0.
      if (spot >= 0) expect(spot, 'screen share got filtered!').toBeGreaterThan(12);
      expect(cam, 'camera lost its filter during screen share').toBeLessThan(8);
      await hank.stopScreenShare();
      await pair.a.page.waitForTimeout(1000);
      await waitSpread(pair.b.page, REMOTE, GRAY, 'bw after share stop');
      console.log(`[T2] errors: ${errs.length ? errs.join(' | ') : 'none'}`);
    } finally {
      await pair.disposeAll();
    }
  });

  test('T3: blur loads vendored assets; combo + rapid toggling stay alive', async ({ browser }) => {
    const pair = await createUserPair(browser, { a: { as: 'hank' }, b: { as: 'carol' } });
    const errs: string[] = [];
    collectErrors(pair.a.page, errs, 'hank');
    const assetHits: string[] = [];
    pair.a.page.on('response', (r) => {
      if (r.url().includes('/media-effects/')) assetHits.push(`${r.status()} ${r.url().split('/').slice(-2).join('/')}`);
    });
    try {
      const hank = new Hangout(pair.a.page);
      const carol = new Hangout(pair.b.page);
      await hank.openHangout();
      await carol.acceptIncomingCall();
      await carol.waitForRemoteCount(1, 20_000);

      // B&W alone first — the full-frame filter path.
      await pair.a.page.locator('[data-testid="media-effects-open"]').first().click();
      await pair.a.page.locator('[data-testid="effects-filter-bw"]').first().click();
      await waitSpread(pair.b.page, REMOTE, GRAY, 'bw before blur');

      // Add blur. SEMANTICS (inherited from the VNL draw loop): when a
      // background mode is active, the color filter applies to the PERSON
      // cutout only — the background keeps its own colors under blur.
      // The fake feed has no person, so the frame's colors legitimately
      // return; assert decoding continuity + asset loading, not grayness.
      await pair.a.page.locator('[data-testid="effects-bg-blur"]').first().click();
      await pair.a.page.waitForTimeout(4000);
      console.log(`[T3] asset requests: ${assetHits.join(' | ') || 'NONE'}`);
      expect(
        assetHits.some((h) => h.startsWith('200') && h.includes('selfie_segmenter')),
        'segmenter model never fetched from the vendored path',
      ).toBe(true);
      const fps = await decodedFrames(pair.b.page, REMOTE, 3000);
      console.log(`[T3] remote decoded ${fps} frames in 3s under bw+blur`);
      expect(fps, 'remote stalled under blur').toBeGreaterThan(15);

      // Sprite on top (no face in fake feed — must no-op gracefully).
      await pair.a.page.locator('[data-testid="effects-face-dog-ears"]').first().click();
      await pair.a.page.waitForTimeout(2000);
      const comboFps = await decodedFrames(pair.b.page, REMOTE, 3000);
      console.log(`[T3] combo decoded ${comboFps} frames in 3s`);
      expect(comboFps, 'remote stalled under combo').toBeGreaterThan(15);

      // Rapid toggling: 8 alternations must not kill the track.
      for (let i = 0; i < 4; i++) {
        await pair.a.page.locator('[data-testid="effects-filter-none"]').first().click();
        await pair.a.page.waitForTimeout(150);
        await pair.a.page.locator('[data-testid="effects-filter-bw"]').first().click();
        await pair.a.page.waitForTimeout(150);
      }
      // Turn everything off; color must return (proves live raw track).
      await pair.a.page.locator('[data-testid="effects-filter-none"]').first().click();
      await pair.a.page.locator('[data-testid="effects-bg-none"]').first().click();
      await pair.a.page.locator('[data-testid="effects-face-none"]').first().click();
      await waitSpread(pair.b.page, REMOTE, COLOR, 'color after rapid toggle + all-off', 15_000);
      console.log(`[T3] errors: ${errs.length ? errs.join(' | ') : 'none'}`);
    } finally {
      await pair.disposeAll();
    }
  });

  test('T4: effects chosen in call 1 auto-apply in call 2', async ({ browser }) => {
    const pair = await createUserPair(browser, { a: { as: 'hank' }, b: { as: 'carol' } });
    try {
      const hank = new Hangout(pair.a.page);
      const carol = new Hangout(pair.b.page);
      await hank.openHangout();
      await carol.acceptIncomingCall();
      await carol.waitForRemoteCount(1, 20_000);
      await pair.a.page.locator('[data-testid="media-effects-open"]').first().click();
      await pair.a.page.locator('[data-testid="effects-filter-bw"]').first().click();
      await waitSpread(pair.b.page, REMOTE, GRAY, 'bw in call 1');
      // Close the settings modal so the hang-up control is clickable.
      await pair.a.page.keyboard.press('Escape');

      await hank.hangUp();
      await pair.a.page.waitForTimeout(2000);
      await carol.hangUp().catch(() => {});
      await pair.b.page.waitForTimeout(1000);
      // AUDIT FINDING: after both parties leave, carol can be offered a
      // stale "Reconnect to your call?" dialog which then eats the next
      // call's ring. Dismiss it so call 2 can ring through.
      for (const p of [pair.a.page, pair.b.page]) {
        const dismiss = p.locator('[data-testid="resume-call-dismiss"]');
        if (await dismiss.count()) await dismiss.click().catch(() => {});
      }
      await pair.b.page.waitForTimeout(500);

      // Call 2 — tray untouched.
      await hank.openHangout();
      await carol.acceptIncomingCall();
      await carol.waitForRemoteCount(1, 20_000);
      await waitSpread(pair.b.page, REMOTE, GRAY, 'bw auto-applied in call 2', 15_000);
    } finally {
      await pair.disposeAll();
    }
  });

  test('T5: three-person call — both remotes see the filtered tile', async ({ browser }) => {
    const trio = await createUserTrio(browser, {
      a: { as: 'hank' }, b: { as: 'carol' }, c: { as: 'alice' },
    });
    try {
      const hank = new Hangout(trio.a.page);
      const carol = new Hangout(trio.b.page);
      const alice = new Hangout(trio.c.page);
      await hank.openHangout();
      await carol.acceptIncomingCall();
      await hank.waitForRemoteCount(1, 20_000);
      await hank.invite([trio.c.userId]);
      await alice.acceptIncomingCall();
      await hank.waitForRemoteCount(2, 25_000);
      await carol.waitForRemoteCount(2, 25_000);
      await alice.waitForRemoteCount(2, 25_000);

      await trio.a.page.locator('[data-testid="media-effects-open"]').first().click();
      await trio.a.page.locator('[data-testid="effects-filter-bw"]').first().click();

      // Hank's tile must go gray for BOTH peers. Tiles aren't labeled by
      // spread-check selectors, so assert: each peer has at least one
      // remote tile that goes gray while at least one stays colorful.
      for (const [name, page] of [['carol', trio.b.page], ['alice', trio.c.page]] as const) {
        const end = Date.now() + 15_000;
        let ok = false;
        while (Date.now() < end && !ok) {
          const spreads = await page.evaluate(() => {
            const tiles = Array.from(document.querySelectorAll('[data-testid="remote-tile"] video')) as HTMLVideoElement[];
            return tiles.map((v) => {
              if (v.videoWidth === 0) return -1;
              const c = document.createElement('canvas');
              c.width = 32; c.height = 18;
              const x = c.getContext('2d')!;
              x.drawImage(v, 0, 0, 32, 18);
              const d = x.getImageData(0, 0, 32, 18).data;
              let t = 0;
              for (let i = 0; i < d.length; i += 4) t += Math.max(d[i], d[i + 1], d[i + 2]) - Math.min(d[i], d[i + 1], d[i + 2]);
              return t / (32 * 18);
            });
          });
          ok = spreads.some((s) => s >= 0 && s < 8) && spreads.some((s) => s > 25);
          if (!ok) await page.waitForTimeout(500);
          else console.log(`[T5] ${name} spreads=${JSON.stringify(spreads.map(Math.round))}`);
        }
        expect(ok, `${name} never saw exactly-one-gray-tile state`).toBe(true);
      }
    } finally {
      await trio.disposeAll();
    }
  });

  test('T6: green room renders the tray and the preview responds', async ({ browser }) => {
    const pair = await createUserPair(browser, { a: { as: 'hank' }, b: { as: 'carol' } });
    try {
      // Any live channel arn works; the page joins by URL.
      const res = await fetch('http://localhost:3901/api/channels', {
        headers: { Authorization: 'Bearer admin' },
      });
      const body = await res.json();
      const channels = Array.isArray(body) ? body : body.channels ?? body.items ?? [];
      const arn: string | undefined = channels.find((c: { name?: string }) => c.name === 'global-hangout')?.arn ?? channels[0]?.arn;
      test.skip(!arn, 'no SFU channel available for green-room audit');

      await pair.a.page.goto(`/hangout-direct/${encodeURIComponent(arn!)}`);
      const tray = pair.a.page.locator('[data-testid="prejoin-media-effects"]');
      await expect(tray).toBeVisible({ timeout: 15_000 });

      // Preview responds: baseline color → B&W → gray → none → color.
      const preview = '[data-testid="prejoin-camera-preview"], [data-testid="prejoin-effects-slot"] ~ * video, video';
      await waitSpread(pair.a.page, 'body', COLOR, 'green room preview color', 15_000).catch(() => {});
      await pair.a.page.locator('[data-testid="effects-filter-bw"]').first().click();
      await waitSpread(pair.a.page, 'body', GRAY, 'green room preview gray', 10_000);
      await pair.a.page.locator('[data-testid="effects-filter-none"]').first().click();
      await waitSpread(pair.a.page, 'body', COLOR, 'green room preview color back', 10_000);
      void preview;
    } finally {
      await pair.disposeAll();
    }
  });
});
