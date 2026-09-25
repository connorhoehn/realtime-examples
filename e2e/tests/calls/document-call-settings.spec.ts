// e2e/tests/calls/document-call-settings.spec.ts
//
// Call settings (SPEC §2.3, §2.4; mockups 03b, 04): device selects list the
// fake devices, the input meter moves with the 440 Hz fake tone, Noise
// reduction re-acquires the mic track, effects reach the WIRE (the remote
// tile goes gray for B&W — channelSpread, as in media-effects.spec.ts) and
// Cancel reverts, and "Use these devices next time" persists. Light and dark,
// 1672×941 and 1280×720.

import { expect, test } from '@playwright/test';
import {
  DocumentCall, PEOPLE, THEMES, VIEWPORTS, vpName, openPeople, resetDocumentCall, seedDocumentCalls,
} from '../../page-objects';

const COLORFUL = (s: number) => s > 25;

async function twoPersonCall(browser: import('@playwright/test').Browser, docId: string, theme: 'light' | 'dark', viewport: { width: number; height: number }) {
  await resetDocumentCall(docId);
  const [connor, alice] = await openPeople(browser, [PEOPLE.connor, PEOPLE.alice], { docId, theme, viewport });
  // Count getUserMedia calls (wraps the fake camera) so a re-acquire is visible.
  await connor.page.evaluate(() => {
    const md = navigator.mediaDevices;
    const orig = md.getUserMedia.bind(md);
    (window as unknown as { __gum: unknown[] }).__gum = [];
    md.getUserMedia = (c?: MediaStreamConstraints) => { (window as unknown as { __gum: unknown[] }).__gum.push(c); return orig(c); };
  });
  await connor.startCall({ invite: [PEOPLE.alice.id] });
  await alice.acceptIncoming();
  await connor.waitForTiles([PEOPLE.alice.id]);
  await alice.waitForTiles([PEOPLE.connor.id]);
  return { connor, alice, all: [connor, alice] as DocumentCall[] };
}

// A missing §7 test id should fail in seconds, naming the id, not at the test timeout.
test.use({ actionTimeout: 20_000 });

for (const theme of THEMES) {
  for (const viewport of VIEWPORTS) {
    const tag = `${theme} ${vpName(viewport)}`;

    test.describe(`calls/document-call-settings ${tag}`, () => {
      test.setTimeout(180_000);
      let docs: ReturnType<typeof seedDocumentCalls>;
      test.beforeAll(() => { docs = seedDocumentCalls(); });

      test(`audio & video tab (${tag})`, async ({ browser }) => {
        const { connor, all } = await twoPersonCall(browser, docs.authDocId, theme, viewport);
        try {
          await connor.openSettings('audio-video');
          const s = connor.settings;
          for (const copy of ['Call settings', 'Audio & video', 'Effects', 'Captions', 'Microphone', 'Input level', 'Test mic',
            'Noise reduction', 'Speakers', 'Test sound', 'Camera', 'Your preview', 'Mirror my preview', 'Quality', 'Auto',
            'Advanced', 'Use these devices next time', 'Done']) {
            await expect(s, `copy "${copy}"`).toContainText(copy);
          }
          // "Devices update immediately" — without a period (03b, not 03).
          await expect(s).toContainText(/Devices update immediately(?!\.)/);
          for (const id of ['settings-mic-select', 'settings-camera-select']) {
            const options = connor.id(id).locator('option');
            expect(await options.count(), `${id} options`).toBeGreaterThan(0);
          }
          // Test mic / Test sound are buttons (outline), not links.
          await expect(connor.id('settings-test-mic')).toHaveRole('button');
          await expect(connor.id('settings-test-sound')).toHaveRole('button');
          // The meter moves with the fake 440 Hz tone.
          const meter = connor.id('settings-mic-level');
          const levels = new Set<string>();
          for (let i = 0; i < 12; i++) {
            levels.add((await meter.getAttribute('aria-valuenow')) ?? (await meter.getAttribute('data-level')) ?? '');
            await connor.page.waitForTimeout(250);
          }
          expect([...levels].filter((v) => v && v !== '0').length, `meter levels ${[...levels]}`).toBeGreaterThan(0);
          // Preview shows the (mirrored) fake camera.
          await expect.poll(() => connor.page.evaluate(() => {
            const v = document.querySelector('[data-testid="settings-preview"] video') as HTMLVideoElement | null;
            return !!v && v.videoWidth > 0;
          }), { timeout: 10_000 }).toBe(true);
          // Mirrored anywhere between the <video> and the preview frame.
          const mirrored = await connor.page.evaluate(() => {
            const root = document.querySelector('[data-testid="settings-preview"]');
            let el = root?.querySelector('video') as Element | null;
            while (el) {
              const t = getComputedStyle(el).transform;
              if (/^matrix\(-1/.test(t) || getComputedStyle(el).scale.startsWith('-1')) return true;
              if (el === root) break;
              el = el.parentElement;
            }
            return false;
          });
          expect(mirrored, 'mirrored preview').toBe(true);
          // Noise reduction on; toggling re-acquires the mic track.
          const noise = connor.id('settings-noise').getByRole('switch').or(connor.id('settings-noise')).first();
          await expect(noise).toHaveAttribute('aria-checked', 'true');
          const before = await connor.page.evaluate(() => (window as unknown as { __gum: unknown[] }).__gum.length);
          await noise.click();
          await expect.poll(() => connor.page.evaluate(() => (window as unknown as { __gum: unknown[] }).__gum.length)).toBeGreaterThan(before);
          await noise.click();
          // Persistence.
          const remember = connor.id('settings-remember').getByRole('checkbox').or(connor.id('settings-remember')).first();
          await expect(remember).toBeChecked();
          await expect.poll(() => connor.page.evaluate(() => localStorage.getItem('call-device-preferences'))).not.toBeNull();
          expect(await connor.horizontalOverflow(), 'horizontal page scroll').toBe(false);
          expect(await connor.surfacesForcingDark()).toEqual([]);
          await connor.id('settings-done').click();
          await expect(connor.settings).toBeHidden();
        } finally {
          await Promise.allSettled(all.map((u) => u.dispose()));
        }
      });

      test(`effects reach the wire, Cancel reverts (${tag})`, async ({ browser }) => {
        const { connor, alice, all } = await twoPersonCall(browser, docs.authDocId, theme, viewport);
        try {
          await expect.poll(() => alice.channelSpread(PEOPLE.connor.id), { timeout: 20_000 }).toBeGreaterThan(25);
          await connor.openSettings('effects');
          const s = connor.settings;
          for (const copy of ['Preview · Only you', 'Changes appear in the call after Apply.', 'Filter', 'Reset', 'None', 'B&W',
            'Warm', 'Cool', 'Sepia', 'More...', 'Background', 'Blur', 'Dusk', 'Ocean', 'Forest', '+ Custom', 'Face effects',
            'Sunglasses', 'Dog ears', 'Cancel', 'Apply']) {
            await expect(s, `copy "${copy}"`).toContainText(copy);
          }
          await expect(connor.id('effects-apply')).toBeDisabled();
          // Warm + Blur → "2 changes", not applied: the wire stays colorful.
          await connor.id('effects-filter-warm').click();
          await connor.id('effects-background-blur').click();
          await expect(connor.id('effects-changes')).toContainText('2 changes');
          expect(COLORFUL(await alice.channelSpread(PEOPLE.connor.id)), 'unapplied effects stay local').toBe(true);
          await connor.id('effects-cancel').click();
          await expect(connor.id('effects-changes')).not.toContainText('2 changes');
          // B&W applied → Alice's tile of connor goes gray.
          await connor.id('effects-filter-bw').click();
          await connor.id('effects-apply').click();
          await expect.poll(() => alice.channelSpread(PEOPLE.connor.id), { timeout: 20_000, message: 'remote tile gray after B&W' })
            .toBeLessThan(8);
          // Back to None → colorful again.
          await connor.id('effects-filter-none').click();
          await connor.id('effects-apply').click();
          await expect.poll(() => alice.channelSpread(PEOPLE.connor.id), { timeout: 20_000 }).toBeGreaterThan(25);
        } finally {
          await Promise.allSettled(all.map((u) => u.dispose()));
        }
      });
    });
  }
}
