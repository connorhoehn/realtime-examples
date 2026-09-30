// GATE (2026-08-25 chat wave): in-call chat on chat:call:<lobby>.
// hank and carol join a hangout; hank opens the chat surface from the
// docked widget (settings dialog Chat tab), sends a line; carol opens
// her chat surface and sees it live; her reply reaches hank.

import { expect, test } from '@playwright/test';
import { createUserPair } from '../../fixtures';
import { Hangout } from '../../page-objects';

test.describe('calls/call-chat', () => {
  test.setTimeout(150_000);

  test('both peers converse over the call channel', async ({ browser }) => {
    const pair = await createUserPair(browser, { a: { as: 'hank' }, b: { as: 'carol' } });
    try {
      const hank = new Hangout(pair.a.page);
      const carol = new Hangout(pair.b.page);
      await hank.openHangout(pair.b);
      await carol.acceptIncomingCall();
      await hank.waitForRemoteCount(1, 20_000);

      const openChat = async (page: typeof pair.a.page) => {
        await page.locator('[data-testid="call-chat-open"]').first().click();
        const panel = page.locator('[data-testid="call-chat-panel"]').first();
        await expect(panel).toBeVisible({ timeout: 10_000 });
        // BITE (2026-08-25 audit P0-1): toBeVisible passes for an element
        // rendered below the fold — the floating panel once landed
        // entirely off-screen because a transformed ancestor hijacked its
        // position:fixed containing block. Assert the panel's box is
        // actually INSIDE the viewport.
        const box = await panel.boundingBox();
        const viewport = page.viewportSize();
        if (!box || !viewport) throw new Error('panel box/viewport unavailable');
        if (box.y < 0 || box.x < 0 || box.y + box.height > viewport.height + 1 || box.x + box.width > viewport.width + 1) {
          throw new Error(`chat panel rendered outside the viewport: box=${JSON.stringify(box)} viewport=${JSON.stringify(viewport)}`);
        }
      };

      await openChat(pair.a.page);
      const msg = `mid-call ping ${Date.now().toString(36)}`;
      const input = pair.a.page
        .locator('[data-testid="call-chat-panel"]')
        .first()
        .locator('input, textarea, [contenteditable="true"]')
        .first();
      await input.fill(msg);
      await input.press('Enter');
      await expect(pair.a.page.locator('[data-testid="call-chat-panel"]').first())
        .toContainText(msg, { timeout: 10_000 });

      await openChat(pair.b.page);
      await expect(
        pair.b.page.locator('[data-testid="call-chat-panel"]').first(),
        'carol never received the in-call chat line',
      ).toContainText(msg, { timeout: 10_000 });

      const reply = `pong ${Date.now().toString(36)}`;
      const carolInput = pair.b.page
        .locator('[data-testid="call-chat-panel"]')
        .first()
        .locator('input, textarea, [contenteditable="true"]')
        .first();
      await carolInput.fill(reply);
      await carolInput.press('Enter');
      await expect(pair.a.page.locator('[data-testid="call-chat-panel"]').first())
        .toContainText(reply, { timeout: 10_000 });
    } finally {
      await pair.disposeAll();
    }
  });
});
