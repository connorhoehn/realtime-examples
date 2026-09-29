// e2e/tests/calls/call-card-only-dm-in-rail.spec.ts
//
// A DM whose only message is the call card stays in the rail (shelf audit C5
// leftover). The gateway posts the call card itself (`postSystemMessage`),
// which never reached the conversations index — only a person's send did — so
// a brand-new DM that only ever held a call had no index row and vanished from
// the rail as soon as you opened another conversation or reloaded. Now the
// server-posted card is indexed for the DM's members (server.ts
// `_indexSystemMessage`).
//
// Fresh isolated identities, so the DM has no history before the call.

import { expect, test, type Page } from '@playwright/test';
import { createUserPair } from '../../fixtures';
import { Hangout } from '../../page-objects';

const SHELF = '[data-testid="hangout-overlay"][data-chrome="shelf"]';

async function railHasDm(page: Page, channel: string): Promise<boolean> {
  return (await page.locator(`[data-testid="dm-rail-list-row-menu-${channel}"]`).count()) > 0;
}

test.describe('a call-card-only DM', () => {
  test.setTimeout(120_000);

  test('keeps its rail row after you leave it and after a reload, on both sides', async ({ browser }) => {
    const pair = await createUserPair(browser);
    const { a: caller, b: callee } = pair;
    const channel = `chat:dm:${[caller.userId, callee.userId].sort().join(':')}`;
    try {
      await caller.page.goto(`/social/chat/dm/${callee.userId}?as=${caller.asParam}`);
      await callee.page.goto(`/social/chat/dm/${caller.userId}?as=${callee.asParam}`);
      for (const u of [caller, callee]) await u.page.getByTestId('chat-panel-composer-slot').waitFor({ timeout: 20_000 });

      await caller.page.getByTestId('dm-thread-video-call').click();
      await new Hangout(callee.page).acceptIncomingCall();
      await caller.page.locator(SHELF).waitFor({ state: 'attached', timeout: 15_000 });
      await expect(caller.page.getByTestId('call-dock-meta')).toHaveText(/2 people/, { timeout: 20_000 });
      await new Hangout(caller.page).hangUp().catch(() => {});
      await new Hangout(callee.page).hangUp().catch(() => {});
      // The ended card is the conversation's only message.
      await expect(caller.page.getByText(/Call ended/).first()).toBeVisible({ timeout: 20_000 });

      for (const u of [caller, callee]) {
        // Somewhere else, then a reload: the rail is the conversations index now,
        // not whatever the open thread kept in memory.
        await u.page.goto(`/social/chat?as=${u.asParam}`);
        await u.page.reload();
        await u.page.getByTestId('chat-panel-composer-slot').or(u.page.locator('[data-testid^="dm-rail-list-row-menu-"]').first())
          .first().waitFor({ timeout: 20_000 }).catch(() => {});
        await expect.poll(() => railHasDm(u.page, channel), { timeout: 25_000, message: `${u.as}: ${channel} in the rail` }).toBe(true);
      }
    } finally {
      await new Hangout(caller.page).hangUp().catch(() => {});
      await new Hangout(callee.page).hangUp().catch(() => {});
      await pair.disposeAll();
    }
  });
});
