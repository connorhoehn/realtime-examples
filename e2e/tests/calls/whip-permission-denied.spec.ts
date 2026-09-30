// e2e/tests/calls/whip-permission-denied.spec.ts
//
// User-visible failure-recovery path: the user tries to start a hangout
// without granting camera/microphone permission. Before this spec, no
// regression coverage existed for the friendly-error path — a
// regression that surfaced the raw `NotAllowedError` from getUserMedia
// would slip through happy-path tests.
//
// Strategy: launch a browser context with permissions=[] (no camera,
// no mic). Open the hangout. Assert that an error Banner appears
// within 2s and its copy mentions camera or microphone in a
// human-readable way — NOT the raw DOMException message.
//
// Why we DON'T use createUserPair: the standard fixture grants
// ['microphone', 'camera']. We need the inverse, so we build a fresh
// context inline. No fake-camera injection either — the whole point
// is to drive getUserMedia to reject.
//
// Refs hub#1265 (4-spec unhappy-path coverage), hub#1239 (companion
// Rejoin banner — separate failure mode, separate spec).

import { expect, test } from '@playwright/test';
import { Hangout } from '../../page-objects';

const BASE_URL =
  process.env.PLAYWRIGHT_BASE_URL ?? 'http://localhost:15174';

test.describe('calls/whip-permission-denied', () => {
  test.setTimeout(60_000);

  test('surfaces a friendly camera/microphone-denied banner — not raw NotAllowedError', async ({
    browser,
  }) => {
    // Context with NO media permissions. Chromium will reject the
    // getUserMedia call instead of returning a stream, which is what
    // we want to drive into the error path.
    const context = await browser.newContext({
      permissions: [],
    });
    try {
      const page = await context.newPage();
      // The suite launches chromium with --use-fake-ui-for-media-stream,
      // which auto-grants getUserMedia regardless of context permissions
      // — the denial this spec exists to exercise never happened and the
      // session just joined. Force the real failure mode.
      await page.addInitScript(() => {
        const deny = () => Promise.reject(
          new DOMException('Permission denied', 'NotAllowedError'),
        );
        if (navigator.mediaDevices) {
          navigator.mediaDevices.getUserMedia = deny;
          navigator.mediaDevices.getDisplayMedia = deny;
        }
      });
      await page.goto(`${BASE_URL}/?as=hank`);
      // Wait for the app shell to mount — same readiness gate as the
      // standard fixture but inlined since we built the context here.
      await page
        .waitForSelector('nav, [role="navigation"]', {
          state: 'visible',
          timeout: 15_000,
        })
        .catch(() => {
          /* not all routes render <nav>; the start button check below
             is the real readiness signal. */
        });

      // The shared lobby from the header Call picker (successor of the
      // removed "Start hangout" button) — no one to ring, so the join is
      // the first thing that touches the camera.
      await new Hangout(page).clickSharedHangout();

      // Any visible alert / error banner should appear within 2s and
      // mention camera or microphone in a way the user can act on.
      // The selector list catches both the in-tree friendlyError
      // banner (data-testid="hangout-error-banner") and the new
      // failed-state banner (data-testid="hangout-failed-banner").
      // Whichever path the FE takes for permission rejection, the
      // user-facing copy must reference the device they need to grant.
      const errorRegion = page
        .locator(
          '[data-testid="hangout-error-banner"], [data-testid="hangout-failed-banner"], [role="alert"]',
        )
        .first();
      await expect(errorRegion).toBeVisible({ timeout: 5_000 });

      const text = (await errorRegion.textContent()) ?? '';
      // Friendly copy contains the words the user understands.
      expect(text).toMatch(/camera|microphone|mic\b|permission/i);
      // Anti-regression: never leak the raw DOMException name to the
      // user. If this ever fires, the error path is surfacing the
      // exception directly instead of mapping it to a friendly string.
      expect(text).not.toMatch(/NotAllowedError|DOMException/);
    } finally {
      await context.close().catch(() => {
        /* already closed */
      });
    }
  });
});
