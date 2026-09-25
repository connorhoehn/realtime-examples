// e2e/tests/calls/document-call.spec.ts
//
// In-document calls, happy path (docs/design/document-calls/SPEC.md §2.1,
// §2.2, §2.6): the start drawer as drawn in mockup 01, then start → ring →
// join → tiles with real frames → mute / camera off → present → follow →
// leave → end. Every assertion runs in light and dark at 1672×941 and
// 1280×720. Real dev identities (the seed shares Auth architecture with
// Alice, Frank, Bob and Carol); fake media from fixtures/fakeCamera.ts.

import { expect, test } from '@playwright/test';
import {
  DocumentCall, PEOPLE, THEMES, VIEWPORTS, vpName, openPeople, resetDocumentCall, seedDocumentCalls, startFourPersonCall,
} from '../../page-objects';

const DRAWER_WIDTH = { 1672: 400, 1280: 360 } as Record<number, number>;

// A missing §7 test id should fail in seconds, naming the id, not at the test timeout.
test.use({ actionTimeout: 20_000 });

for (const theme of THEMES) {
  for (const viewport of VIEWPORTS) {
    const tag = `${theme} ${vpName(viewport)}`;

    test.describe(`calls/document-call ${tag}`, () => {
      test.setTimeout(240_000);
      let docs: ReturnType<typeof seedDocumentCalls>;
      test.beforeAll(() => { docs = seedDocumentCalls(); });

      test(`start drawer matches mockup 01 (${tag})`, async ({ browser }) => {
        await resetDocumentCall(docs.authDocId);
        const [connor, alice, bob] = await openPeople(browser, [PEOPLE.connor, PEOPLE.alice, PEOPLE.bob], { docId: docs.authDocId, theme, viewport });
        try {
          await connor.fillStartDrawer({ invite: [PEOPLE.alice.id, PEOPLE.frank.id] });
          const d = connor.drawer;
          for (const copy of ['Start a call', 'Video', 'Audio', 'Review documents', 'Existing document access applies.', 'Manage',
            'People', 'Document collaborators', 'Offline people can use the invite link.', 'Message', 'Ring online participants',
            'Mic on', 'Camera on', 'Settings', '2 people selected', 'Copy invite link', 'Start call']) {
            await expect(d, `copy "${copy}"`).toContainText(copy);
          }
          await expect(d.getByPlaceholder('Find people, teams or channels')).toBeVisible();
          await expect(connor.id('start-call-title')).toContainText('Auth architecture review');
          await expect(connor.id('start-call-documents')).toContainText('Auth architecture');
          await expect(connor.id('start-call-documents')).toContainText('Migration brief');
          for (const [p, on] of [[PEOPLE.alice, true], [PEOPLE.frank, true], [PEOPLE.bob, false], [PEOPLE.carol, false]] as const) {
            await expect(connor.checkbox(`start-call-collaborator-${p.id}`), p.name).toBeChecked({ checked: on });
          }
          // Alice and Bob have the page open, Frank does not (mockup 01).
          await expect(connor.collaborator(PEOPLE.alice.id)).toHaveAttribute('data-presence', 'online');
          await expect(connor.collaborator(PEOPLE.bob.id)).toHaveAttribute('data-presence', 'online');
          await expect(connor.collaborator(PEOPLE.frank.id)).toHaveAttribute('data-presence', 'offline');
          await expect(connor.collaborator(PEOPLE.frank.id)).toContainText('Offline');
          // Chips for the two picked people.
          await expect(d.getByText('Alice Chen').first()).toBeVisible();
          await expect(connor.id('start-call-submit')).toBeEnabled();
          // Docked right, the drawer's width, non-modal (the editor still types).
          const box = (await d.boundingBox())!;
          expect(Math.abs(box.x + box.width - viewport.width), 'docked to the right edge').toBeLessThanOrEqual(2);
          expect(Math.abs(box.width - DRAWER_WIDTH[viewport.width]), `width ${box.width}`).toBeLessThanOrEqual(24);
          await connor.caretInHeading('Migration checklist');
          await connor.page.keyboard.type('!');
          await expect(connor.page.locator('.ProseMirror h2').filter({ hasText: 'Migration checklist!' })).toBeVisible();
          await connor.page.keyboard.press('Backspace');
          // Audio hides the camera pre-check.
          await connor.setMedia('Audio');
          await expect(connor.id('start-call-precheck-camera')).toBeHidden();
          await expect(connor.id('start-call-precheck-mic')).toBeVisible();
          expect(await connor.horizontalOverflow(), 'horizontal page scroll').toBe(false);
          expect(await connor.surfacesForcingDark()).toEqual([]);
        } finally {
          await Promise.allSettled([connor, alice, bob].map((u) => u.dispose()));
        }
      });

      test(`denied permission disables Mic on (${tag})`, async ({ browser }) => {
        const connor = await DocumentCall.open(browser, PEOPLE.connor, { docId: docs.authDocId, theme, viewport, media: false });
        try {
          await connor.page.addInitScript(() => {
            navigator.mediaDevices.getUserMedia = () => Promise.reject(new DOMException('denied', 'NotAllowedError'));
          });
          await connor.page.evaluate(() => {
            navigator.mediaDevices.getUserMedia = () => Promise.reject(new DOMException('denied', 'NotAllowedError'));
          });
          await connor.openStartDrawer();
          const mic = connor.id('start-call-precheck-mic');
          await expect(mic).toBeDisabled({ timeout: 10_000 });
          await expect(mic).toHaveAttribute('title', 'Microphone blocked in the browser');
        } finally {
          await connor.dispose();
        }
      });

      test(`start, ring, join, tiles, mute, present, follow, leave, end (${tag})`, async ({ browser }) => {
        const { connor, alice, frank, bob, all } = await startFourPersonCall(browser, { docId: docs.authDocId, theme, viewport });
        try {
          // Tiles carry real frames for everyone with a camera.
          for (const p of [PEOPLE.alice, PEOPLE.frank, PEOPLE.bob]) {
            await expect.poll(() => connor.tileHasFrames(p.id), { timeout: 30_000, message: `${p.name} tile frames` }).toBe(true);
          }
          // Tiles in join order, as drawn: You · Alice · Frank · Bob.
          const xs = await Promise.all([PEOPLE.connor, PEOPLE.alice, PEOPLE.frank, PEOPLE.bob].map(async (p) => (await connor.tile(p.id).boundingBox())?.x ?? -1));
          expect(xs, 'tile order You · Alice · Frank · Bob').toEqual([...xs].sort((a, b) => a - b));
          await expect(connor.id('call-dock-title')).toHaveText('Auth architecture review');
          await expect(connor.id('call-dock-meta')).toHaveText(/^4 people · \d{2}:\d{2}$/);
          const t1 = await connor.id('call-dock-meta').innerText();
          await expect.poll(() => connor.id('call-dock-meta').innerText(), { timeout: 5_000 }).not.toBe(t1);
          await expect(connor.page.getByRole('button', { name: /Call · 4/ })).toBeVisible();
          // The toolbar button reads "In call" (its accessible name is longer: "In a call — show the call panel").
          await expect(connor.page.getByRole('button').filter({ hasText: /^In call$/ }).first()).toBeVisible();

          // The composer keeps the bottom edge; the dock sits above it.
          const composer = (await connor.page.getByTestId('page-composer-dock').first().boundingBox())!;
          const dock = (await connor.dock.boundingBox())!;
          expect(dock.y + dock.height, 'dock above the composer').toBeLessThanOrEqual(composer.y + 1);
          expect(viewport.height - (composer.y + composer.height), 'composer bottom margin').toBeLessThanOrEqual(24);
          if (viewport.width === 1280) {
            const tile = (await connor.tile(PEOPLE.alice.id).boundingBox())!;
            expect(Math.round(tile.height), 'tile height at 1280').toBe(74);
            await expect(connor.id(`call-dock-document-${docs.briefDocId}`)).toBeHidden();
          }

          // Bob: camera off + mute → avatar tile with his initials on connor's side.
          await bob.setCamera(false);
          await bob.setMic(false);
          await connor.openPanel();
          await expect(connor.personRow(PEOPLE.bob.id)).toContainText('Camera off', { timeout: 15_000 });
          // Camera off → an avatar tile with his initials (the <video> may keep its
          // last frame underneath, so decoded frames are not the signal).
          await expect(connor.tile(PEOPLE.bob.id)).toContainText('BM', { timeout: 15_000 });
          await connor.openPanel();
          await expect(connor.personRow(PEOPLE.bob.id)).toContainText('Camera off');

          // Alice presents; connor follows her into "Session flow".
          await alice.present();
          await expect(connor.personRow(PEOPLE.alice.id)).toContainText('Presenting');
          await expect(connor.id(`call-document-${docs.authDocId}`)).toContainText('Presenting · Alice');
          await alice.caretInHeading('Session flow');
          await connor.follow(PEOPLE.alice.id);
          await expect(connor.followBar).toContainText('Following Alice');
          await expect(connor.followBar).toContainText('Session flow');
          await connor.id('follow-bar-stop').click();
          await expect(connor.followBar).toBeHidden();

          expect(await connor.horizontalOverflow(), 'horizontal page scroll').toBe(false);
          expect(await connor.surfacesForcingDark()).toEqual([]);

          // Frank leaves: the others stay on.
          await frank.leave();
          await expect(frank.dock).toBeHidden({ timeout: 15_000 });
          await expect(connor.tile(PEOPLE.frank.id)).toBeHidden({ timeout: 20_000 });
          await expect(connor.id('call-dock-meta')).toContainText('3 people');

          // Host ends for everyone.
          await connor.leave({ endForEveryone: true });
          for (const u of [connor, alice, bob]) {
            await expect(u.id('call-dock-ended').or(u.dock).first()).toContainText(/Call ended/, { timeout: 20_000 });
          }

          // A document-review call never writes "Call transcript" into the host
          // document (platform-api 5638272). Give the recording pipeline ~60 s,
          // checking the live body every 5 s; it must never appear.
          const transcriptHeading = alice.page.locator('.ProseMirror h1, .ProseMirror h2, .ProseMirror h3').filter({ hasText: 'Call transcript' });
          for (let waited = 0; waited <= 60_000; waited += 5_000) {
            expect(await transcriptHeading.count(), `"Call transcript" in Auth architecture after ${waited / 1000} s`).toBe(0);
            await alice.page.waitForTimeout(5_000);
          }
        } finally {
          await Promise.allSettled(all.map((u) => u.dispose()));
        }
      });
    });
  }
}
