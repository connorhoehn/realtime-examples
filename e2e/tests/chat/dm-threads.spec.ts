// GATE (2026-08-25 chat wave): person-to-person DM threads end to end.
//
//   1. hank starts a DM with carol from /messages (+ New chat → presence
//      picker → pick carol) and sends a message.
//   2. carol's Messages tab lights an unread badge (gateway chat
//      notification), the conversation row appears with a preview, and
//      opening the thread shows the message live.
//   3. carol replies; hank sees it in the open thread.
//   4. AUTHZ bite: a third user's REST read of the dm channel history is
//      403 CHAT_DM_FORBIDDEN (server-side membership enforcement).
//   5. The conversations index lists the thread for BOTH members.

import { expect, test } from '@playwright/test';
import { createUserPair } from '../../fixtures';
import { mintDevJwt } from '../../fixtures';

const GATEWAY = 'http://localhost:18080';

test.describe('chat/dm-threads', () => {
  test.setTimeout(150_000);

  test('DM thread: send, notify, reply, authz, index', async ({ browser }) => {
    const pair = await createUserPair(browser, { a: { as: 'hank' }, b: { as: 'carol' } });
    try {
      const hank = pair.a.page;
      const carol = pair.b.page;

      // ── 1. hank starts the DM ────────────────────────────────────────
      await hank.goto(`/messages?as=${pair.a.asParam}`);
      await hank.getByTestId('conversation-new-chat').click();
      await hank.getByTestId('people-search').fill('carol');
      await hank
        .locator(`[data-testid="invite-candidate"][data-user-id="${pair.b.userId}"]`)
        .click();
      await expect(hank.getByTestId('dm-chat-panel')).toBeVisible({ timeout: 10_000 });

      const msg = `hello carol ${Date.now().toString(36)}`;
      const input = hank.getByTestId('dm-chat-panel').locator('input, textarea').first();
      await input.fill(msg);
      await input.press('Enter');

      // hank sees his own message echoed back through the channel.
      await expect(hank.getByTestId('dm-chat-panel')).toContainText(msg, { timeout: 10_000 });

      // ── 2. carol: unread badge + conversation row + live thread ──────
      await expect(
        carol.getByTestId('messages-unread-badge'),
        'carol never got the unread badge — chat notification producer broken',
      ).toBeVisible({ timeout: 15_000 });

      await carol.goto(`/messages?as=${pair.b.asParam}`);
      const row = carol.locator('[data-testid="conversation-row"]').first();
      await expect(row, 'conversation row missing — conversations index broken').toBeVisible({ timeout: 15_000 });
      await expect(row).toContainText('Hank Anderson');
      await row.click();
      await expect(carol.getByTestId('dm-chat-panel')).toContainText(msg, { timeout: 10_000 });

      // ── 3. carol replies; hank sees it live ──────────────────────────
      const reply = `hey hank ${Date.now().toString(36)}`;
      const carolInput = carol.getByTestId('dm-chat-panel').locator('input, textarea').first();
      await carolInput.fill(reply);
      await carolInput.press('Enter');
      await expect(hank.getByTestId('dm-chat-panel')).toContainText(reply, { timeout: 10_000 });

      // ── 4. AUTHZ: an outsider cannot read the thread ─────────────────
      const channel = `chat:dm:${[pair.a.userId, pair.b.userId].sort().join(':')}`;
      const outsider = mintDevJwt('alice'); // isolated third party
      const res = await fetch(
        `${GATEWAY}/api/chat/channel/${encodeURIComponent(channel)}/history`,
        { headers: { Authorization: `Bearer ${outsider.idToken}` } },
      );
      expect(res.status, 'outsider read the DM — membership authz broken').toBe(403);

      // A member CAN read it.
      const memberTok = mintDevJwt(pair.a.asParam);
      const memberRes = await fetch(
        `${GATEWAY}/api/chat/channel/${encodeURIComponent(channel)}/history`,
        { headers: { Authorization: `Bearer ${memberTok.idToken}` } },
      );
      expect(memberRes.status).toBe(200);
      const hist = (await memberRes.json()) as { messages: Array<{ message: string; userId?: string }> };
      const persisted = hist.messages.find((m) => m.message === msg);
      expect(persisted, 'message not persisted to history').toBeTruthy();
      expect(persisted?.userId, 'first-class userId missing on persisted message').toBe(pair.a.userId);

      // ── 5. Conversations index lists the thread for both members ────
      for (const handle of [pair.a, pair.b]) {
        const tok = mintDevJwt(handle.asParam);
        const convRes = await fetch(`${GATEWAY}/api/chat/conversations`, {
          headers: { Authorization: `Bearer ${tok.idToken}` },
        });
        const body = (await convRes.json()) as { items: Array<{ channel: string; peers: string[] }> };
        const found = body.items.find((i) => i.channel === channel);
        expect(found, `conversations index missing the thread for ${handle.userId}`).toBeTruthy();
        expect(found!.peers.sort()).toEqual([pair.a.userId, pair.b.userId].sort());
      }
    } finally {
      await pair.disposeAll();
    }
  });
});
