// e2e/tests/calls/stale-resume-dismissal.spec.ts
//
// UX audit 2026-08-24, finding 1 — a stale ResumeCallDialog must never
// be able to brick the app. Three observed failure modes are gated:
//
//   1. RE-POP AFTER DISMISSAL (same tab): dismiss used to be a
//      session-only Set — any reload re-fetched the 4h-TTL userId→call
//      index and re-rendered the full-screen `resume-call-backdrop`
//      click-shield. Dismissal is now durable client-side
//      (localStorage).
//
//   2. RESURRECTION IN A FRESH SESSION (new browser/profile — no
//      localStorage): Dismiss now also fires CallService's `forget`
//      verb, which removes the user's server-side resume index entry.
//      A brand-new context for the same identity must NOT see the
//      dialog.
//
//   3. CLICK-SHIELD: while any of the above regressed, the backdrop ate
//      every click. After dismissal the app must be provably clickable.
//
// Setup mirrors the audit's "crashed/abandoned call": hank + bob are in
// an accepted DM call over raw WS clients; hank's socket dies; bob's
// stays alive (which keeps the call genuinely resumable — the dialog on
// hank's fresh page is LEGITIMATE the first time; everything after the
// dismissal is the regression surface).
//
// Bonus gate (validate-before-show): once bob ALSO hangs up, a fresh
// hank context must not see the dialog at all — the pre-show `status`
// validation + server-side dead-call reaping kill it even where the
// resume endpoint itself might still return the entry.

import { expect, test, type Page } from '@playwright/test';
import { createUser, waitForAppReady } from '../../fixtures';
import { seedDmCall } from '../../fixtures/lifecycle-helpers';
import { WsClient } from '../../clients/wsClient';

const DIALOG = '[data-testid="resume-call-dialog"]';
const BACKDROP = '[data-testid="resume-call-backdrop"]';

/** The app is clickable when a sidebar nav click actually navigates. */
async function assertAppClickable(page: Page): Promise<void> {
  const nav = page.locator('nav, [role="navigation"]').first();
  await expect(nav).toBeVisible({ timeout: 10_000 });
  // Click a neutral header/nav element — if a full-viewport shield is
  // up, Playwright's actionability check times out on "intercepts
  // pointer events".
  await nav.click({ position: { x: 10, y: 10 }, timeout: 5_000 });
}

async function expectNoResumeSurfaces(page: Page, settleMs: number): Promise<void> {
  // The hook waits initialDelayMs (800ms) + a status round-trip before
  // it may render — give it the full window, then assert BOTH surfaces
  // stayed away.
  await page.waitForTimeout(settleMs);
  await expect(page.locator(DIALOG)).toHaveCount(0);
  await expect(page.locator(BACKDROP)).toHaveCount(0);
}

test.describe('calls/stale-resume-dismissal', () => {
  test.setTimeout(90_000);

  test('dismissed resume dialog stays dead: same tab, reload, and fresh session', async ({
    browser,
  }) => {
    const bobWs = await WsClient.connectAs({ userName: 'bob' });
    const hankWs = await WsClient.connectAs({ userName: 'hank' });
    let hank1: Awaited<ReturnType<typeof createUser>> | null = null;
    let hank2: Awaited<ReturnType<typeof createUser>> | null = null;
    let hank3: Awaited<ReturnType<typeof createUser>> | null = null;

    try {
      // --- Seed: accepted DM call, then hank "crashes" -----------------
      const { callId, lobbyName } = await seedDmCall({
        callerKey: 'hank',
        calleeKey: 'bob',
        callerWs: hankWs,
        calleeWs: bobWs,
      });
      await new Promise((r) => setTimeout(r, 500));
      await hankWs.close(); // hank's tab dies mid-call; bob lives on

      // --- 1. Fresh page as hank → the dialog is LEGITIMATE here ------
      hank1 = await createUser(browser, { as: 'hank' });
      const page = hank1.page;
      const dialog = page.locator(DIALOG);
      await expect(dialog).toBeVisible({ timeout: 12_000 });
      // Sanity: it's OUR seeded call.
      await expect(dialog).toHaveAttribute('data-lobby-name', lobbyName);

      // --- 2. Dismiss → gone AND the app is clickable ------------------
      await page.locator('[data-testid="resume-call-dismiss"]').click();
      await expect(dialog).toHaveCount(0, { timeout: 5_000 });
      await expect(page.locator(BACKDROP)).toHaveCount(0);
      await assertAppClickable(page);

      // --- 3. No re-pop in the same tab (audit sighting #3) ------------
      await expectNoResumeSurfaces(page, 5_000);

      // --- 4. Reload: durable client-side dismissal --------------------
      await page.reload();
      await waitForAppReady(page);
      await expectNoResumeSurfaces(page, 6_000);
      await assertAppClickable(page);

      // --- 5. FRESH context (no localStorage): server-side forget ------
      hank2 = await createUser(browser, { as: 'hank' });
      await expectNoResumeSurfaces(hank2.page, 6_000);
      await assertAppClickable(hank2.page);

      // --- 6. Bonus gate: call fully dead → validate-before-show -------
      // Bob hangs up cleanly; ANY remaining index residue for hank must
      // not produce a dialog in yet another fresh context.
      try { bobWs.call.end({ callId, lobbyName }); } catch { /* ignore */ }
      await new Promise((r) => setTimeout(r, 800));
      hank3 = await createUser(browser, { as: 'hank' });
      await expectNoResumeSurfaces(hank3.page, 6_000);
      await assertAppClickable(hank3.page);
    } finally {
      await Promise.allSettled([
        hank1?.dispose() ?? Promise.resolve(),
        hank2?.dispose() ?? Promise.resolve(),
        hank3?.dispose() ?? Promise.resolve(),
        bobWs.close(),
      ]);
    }
  });
});
