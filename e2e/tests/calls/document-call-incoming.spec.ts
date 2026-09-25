// e2e/tests/calls/document-call-incoming.spec.ts
//
// The incoming-call popover (SPEC §2.5; mockups 05, 05b): its copy (full at
// 1672, compact below 1440), Not now → the caller's People list reads
// "Declined", the 60 s ring expiry → "Didn't answer" plus a missed call-log
// row, the busy variant (Switch), and an offline invitee getting a
// notification instead of a ring. Light and dark, 1672×941 and 1280×720.

import { expect, test } from '@playwright/test';
import { createClient as createRedisClient } from 'redis';
import {
  PEOPLE, THEMES, VIEWPORTS, vpName, openPeople, resetDocumentCall, seedDocumentCalls,
} from '../../page-objects';

const API = process.env.PLATFORM_API_URL ?? 'http://localhost:13001';
const devToken = (sub: string) =>
  `eyJhbGciOiJub25lIn0.${Buffer.from(JSON.stringify({ sub, org_id: 'dev-org', exp: 9999999999 })).toString('base64url')}.dev`;

// A missing §7 test id should fail in seconds, naming the id, not at the test timeout.
test.use({ actionTimeout: 20_000 });

for (const theme of THEMES) {
  for (const viewport of VIEWPORTS) {
    const tag = `${theme} ${vpName(viewport)}`;
    const compact = viewport.width < 1440;

    test.describe(`calls/document-call-incoming ${tag}`, () => {
      test.setTimeout(180_000);
      let docs: ReturnType<typeof seedDocumentCalls>;
      test.beforeAll(() => { docs = seedDocumentCalls(); });
      const opts = () => ({ docId: docs.authDocId, theme, viewport });

      test(`popover copy, Join call (${tag})`, async ({ browser }) => {
        await resetDocumentCall(docs.authDocId);
        const [connor, alice, frank, bob] = await openPeople(browser, [PEOPLE.connor, PEOPLE.alice, PEOPLE.frank, PEOPLE.bob], opts());
        try {
          // The popover counts the people actually in the call, never the viewer:
          // Connor, Frank and Bob in → "3 people in the call" (CH FD BM).
          await connor.startCall({ invite: [PEOPLE.alice.id, PEOPLE.frank.id, PEOPLE.bob.id] });
          await frank.acceptIncoming();
          await bob.acceptIncoming();
          const pop = alice.popover;
          await expect(pop).toBeVisible({ timeout: 25_000 });
          await expect(pop).toContainText('Incoming call');
          await expect(pop).toContainText('Connor Hoehn');
          await expect(alice.id('incoming-call-title')).toHaveText('Auth architecture review');
          await expect(alice.id(`incoming-call-document-${docs.authDocId}`)).toContainText('Auth architecture');
          if (compact) {
            await expect(pop).toContainText('invited you');
            await expect(pop).not.toContainText('invited you to a review');
            await expect(alice.id('incoming-call-more')).toHaveText('+1');
            await expect(pop).toContainText('3 in call');
          } else {
            await expect(pop).toContainText('invited you to a review');
            await expect(alice.id('incoming-call-more')).toHaveText('+1 document');
            await expect(alice.id('incoming-call-participants')).toContainText('3 people in the call');
            await expect(alice.id('incoming-call-participants')).toContainText(/CH.*FD.*BM|CH.*BM.*FD/);
          }
          await expect(alice.id('incoming-call-mic')).toContainText('Mic on');
          await expect(alice.id('incoming-call-camera')).toContainText(/Camera (on|off)/);
          await expect(alice.id('incoming-call-decline')).toHaveText('Not now');
          await expect(alice.id('incoming-call-join')).toContainText('Join call');
          // Anchored under the toolbar Call button (right-aligned beneath it).
          const pb = (await pop.boundingBox())!;
          expect(pb.x + pb.width, 'popover inside the viewport').toBeLessThanOrEqual(viewport.width);
          expect(pb.y, 'popover under the toolbar').toBeLessThan(80);
          expect(await alice.horizontalOverflow()).toBe(false);
          expect(await alice.surfacesForcingDark()).toEqual([]);
          await alice.id('incoming-call-join').click();
          await expect(alice.dock).toBeVisible({ timeout: 25_000 });
          await connor.waitForTiles([PEOPLE.alice.id, PEOPLE.frank.id, PEOPLE.bob.id]);
        } finally {
          await Promise.allSettled([connor, alice, frank, bob].map((u) => u.dispose()));
        }
      });

      // A join that fails before it connects is never silent (SPEC §2.5): the
      // dock mounts with "Couldn't join the call — …" and Try again joins.
      // The failure class seen live on 2026-09-25: the platform-api forward
      // dropped for one second under Frank's POST …/join.
      test(`a failed join shows Couldn't join the call; Try again joins (${tag})`, async ({ browser }) => {
        await resetDocumentCall(docs.authDocId);
        const [connor, frank] = await openPeople(browser, [PEOPLE.connor, PEOPLE.frank], opts());
        try {
          await connor.startCall({ invite: [PEOPLE.frank.id] });
          let aborted = 0;
          await frank.page.route(/\/api\/video\/sessions\/[^/]+\/join$/, async (route) => {
            if (aborted === 0) { aborted += 1; await route.abort('connectionrefused'); return; }
            await route.continue();
          });
          await expect(frank.popover).toBeVisible({ timeout: 25_000 });
          await frank.id('incoming-call-join').click();
          const banner = frank.id('call-dock-error');
          await expect(banner).toBeVisible({ timeout: 25_000 });
          await expect(banner).toContainText("Couldn't join the call");
          await expect(banner).not.toContainText('Lost the call');
          await expect(frank.id('call-dock-rejoin')).toHaveText('Try again');
          expect(aborted).toBe(1);
          await frank.id('call-dock-rejoin').click();
          await expect(frank.dock).toHaveAttribute('data-phase', /active|connecting/, { timeout: 25_000 });
          await expect(banner).toBeHidden();
          await connor.waitForTiles([PEOPLE.frank.id]);
        } finally {
          await Promise.allSettled([connor, frank].map((u) => u.dispose()));
        }
      });

      test(`Not now → Declined; expiry → Didn't answer + missed log (${tag})`, async ({ browser }) => {
        await resetDocumentCall(docs.authDocId);
        const [connor, alice, bob] = await openPeople(browser, [PEOPLE.connor, PEOPLE.alice, PEOPLE.bob], opts());
        try {
          await connor.startCall({ invite: [PEOPLE.alice.id, PEOPLE.bob.id] });
          await alice.declineIncoming();
          await connor.openPanel();
          await expect(connor.personRow(PEOPLE.alice.id)).toContainText('Declined', { timeout: 15_000 });
          // Bob never answers: the ring expires at 60 s.
          await expect(bob.popover).toBeVisible({ timeout: 25_000 });
          await expect(connor.personRow(PEOPLE.bob.id)).toContainText('Ringing');
          await expect(bob.popover).toBeHidden({ timeout: 75_000 });
          await expect(connor.personRow(PEOPLE.bob.id)).toContainText("Didn't answer", { timeout: 20_000 });
          await expect.poll(async () => {
            const r = await fetch(`${API}/api/calls/log?filter=missed&limit=50`, { headers: { Authorization: `Bearer ${devToken(PEOPLE.bob.id)}` } });
            const body = (await r.json()) as { calls?: unknown[] };
            return (body.calls ?? []).some((c) => JSON.stringify(c).includes(docs.authDocId));
          }, { timeout: 20_000, message: 'missed call-log row for Bob' }).toBe(true);
        } finally {
          await Promise.allSettled([connor, alice, bob].map((u) => u.dispose()));
        }
      });

      test(`busy: compact popover with Switch (${tag})`, async ({ browser }) => {
        await resetDocumentCall(docs.authDocId);
        await resetDocumentCall(docs.briefDocId);
        const [frank, alice] = await openPeople(browser, [PEOPLE.frank, PEOPLE.alice], { ...opts(), docId: docs.briefDocId });
        const [connor] = await openPeople(browser, [PEOPLE.connor], opts());
        try {
          await frank.startCall({ title: 'Migration brief review', docs: [], invite: [PEOPLE.alice.id] });
          await alice.acceptIncoming();
          await connor.startCall({ invite: [PEOPLE.alice.id] });
          await expect(alice.popover).toBeVisible({ timeout: 25_000 });
          await expect(alice.id('incoming-call-switch')).toBeVisible();
          await expect(alice.id('incoming-call-join')).toBeHidden();
          await expect(alice.popover).not.toContainText('invited you to a review');
        } finally {
          await Promise.allSettled([frank, alice, connor].map((u) => u.dispose()));
          await resetDocumentCall(docs.briefDocId);
        }
      });

      test(`offline invitee gets a notification (${tag})`, async ({ browser }) => {
        await resetDocumentCall(docs.authDocId);
        const redis = createRedisClient({ url: process.env.REDIS_URL ?? 'redis://localhost:16379' });
        redis.on('error', () => {});
        await redis.connect();
        const [connor] = await openPeople(browser, [PEOPLE.connor], opts());
        try {
          const key = `notif:list:${PEOPLE.carol.id}`;
          // notif:list:<uid> is a sorted set (NotificationService).
          const before = await redis.zRange(key, 0, -1).catch(() => [] as string[]);
          // Carol has no open tab: she is offline.
          await connor.startCall({ invite: [PEOPLE.carol.id] });
          await expect.poll(async () => {
            const now = await redis.zRange(key, 0, -1).catch(() => [] as string[]);
            return now.filter((n) => !before.includes(n)).some((n) => n.includes(docs.authDocId) || /Auth architecture review/.test(n));
          }, { timeout: 20_000, message: `a new ${key} entry for the call` }).toBe(true);
          await connor.openPanel();
          await expect(connor.personRow(PEOPLE.carol.id)).not.toContainText('Ringing');
          await expect(connor.personRow(PEOPLE.carol.id)).toContainText('Offline · notified');
        } finally {
          await connor.dispose();
          await redis.quit();
        }
      });
    });
  }
}
