// e2e/tests/calls/document-call-resume.spec.ts
//
// Resilience (SPEC §4.3): a refresh mid-call resumes the dock with the
// others still on it, and — when Tilt runs two gateway replicas
// (`tilt args -- --gateway-replicas=2`) — the ring reaches people whose
// sockets land on the other replica. Light and dark, 1672×941 and 1280×720.

import { execFileSync } from 'node:child_process';
import { expect, test } from '@playwright/test';
import {
  PEOPLE, THEMES, VIEWPORTS, vpName, openPeople, resetDocumentCall, seedDocumentCalls,
} from '../../page-objects';

function gatewayReplicas(): number {
  try {
    const out = execFileSync('kubectl', ['-n', 'realtime-examples', 'get', 'deploy', 'wsg-realtime-examples-gateway', '-o', 'jsonpath={.status.readyReplicas}'], { encoding: 'utf8' });
    return Number(out) || 0;
  } catch { return 0; }
}

// A missing §7 test id should fail in seconds, naming the id, not at the test timeout.
test.use({ actionTimeout: 20_000 });

for (const theme of THEMES) {
  for (const viewport of VIEWPORTS) {
    const tag = `${theme} ${vpName(viewport)}`;

    test.describe(`calls/document-call-resume ${tag}`, () => {
      test.setTimeout(180_000);
      let docs: ReturnType<typeof seedDocumentCalls>;
      test.beforeAll(() => { docs = seedDocumentCalls(); });

      test(`refresh mid-call resumes the dock (${tag})`, async ({ browser }) => {
        await resetDocumentCall(docs.authDocId);
        const [connor, alice] = await openPeople(browser, [PEOPLE.connor, PEOPLE.alice], { docId: docs.authDocId, theme, viewport });
        try {
          await connor.startCall({ invite: [PEOPLE.alice.id] });
          await alice.acceptIncoming();
          await connor.waitForTiles([PEOPLE.alice.id]);
          await alice.page.reload({ waitUntil: 'domcontentloaded' });
          await expect(alice.dock).toBeVisible({ timeout: 30_000 });
          await alice.waitForTiles([PEOPLE.connor.id]);
          await expect.poll(() => alice.tileHasFrames(PEOPLE.connor.id), { timeout: 30_000 }).toBe(true);
          await expect(connor.tile(PEOPLE.alice.id)).toBeVisible();
          await expect(alice.id('call-dock-title')).toHaveText('Auth architecture review');
          expect(await alice.horizontalOverflow()).toBe(false);
        } finally {
          await Promise.allSettled([connor, alice].map((u) => u.dispose()));
        }
      });

      test(`two gateway replicas deliver the ring (${tag})`, async ({ browser }) => {
        test.skip(gatewayReplicas() < 2, 'needs `tilt args -- --gateway-replicas=2`');
        // Sockets are balanced by the Service; three fresh pairs make it very
        // likely at least one ring crosses replicas. Every one must arrive.
        for (let round = 0; round < 3; round++) {
          await resetDocumentCall(docs.authDocId);
          const [connor, alice] = await openPeople(browser, [PEOPLE.connor, PEOPLE.alice], { docId: docs.authDocId, theme, viewport });
          try {
            await connor.startCall({ invite: [PEOPLE.alice.id] });
            await expect(alice.popover, `round ${round}`).toBeVisible({ timeout: 25_000 });
          } finally {
            await Promise.allSettled([connor, alice].map((u) => u.dispose()));
          }
        }
      });
    });
  }
}
