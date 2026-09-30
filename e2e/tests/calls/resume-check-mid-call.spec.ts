// e2e/tests/calls/resume-check-mid-call.spec.ts
//
// A15's intermittent half, forced every run (no SFU outage needed): the
// resume dialog's `GET /api/calls/active` fires ~800 ms after the page mounts.
// When the caller rings within that window — openDm, then the call button —
// the read comes back with the call just started, and its `status`
// validation is answered mid-call with an `active-call` that lists the caller
// himself. Before the fix that one answer (1) put hank on his own in-call
// roster, which nothing ever took him off (his own `user-status` leave is not
// echoed to him), so after Leave his DM row stayed LIVE; and (2) armed
// "Reconnect to your call?" behind the open overlay, shown the moment he hung
// up. Here the read is held until the call is accepted, so the race always
// goes the losing way. See docs/design/document-calls/audit/A15/leave-during-outage.md.

import { writeFileSync } from 'fs';
import { expect, test, type Page } from '@playwright/test';
import { createUserPair, type UserHandle } from '../../fixtures';
import { GatewayFrameRecorder } from '../../helpers/gatewayFrames';
import { Hangout } from '../../page-objects';

const SHELF = '[data-testid="hangout-overlay"][data-chrome="shelf"]';

function dmLobby(a: UserHandle, b: UserHandle): string {
  return `dm:${[a.userId, b.userId].sort().join(':')}`;
}

async function openDm(me: UserHandle, other: UserHandle): Promise<void> {
  await me.page.goto(`/social/chat/dm/${other.userId}?as=${me.asParam}`);
  await me.page.getByTestId('chat-panel-composer-slot').waitFor({ timeout: 20_000 });
}

async function rowLive(page: Page, peerName: string): Promise<boolean> {
  return page.evaluate((name) =>
    Array.from(document.querySelectorAll('[data-testid="conversation-row"]'))
      .filter((r) => (r as HTMLElement).innerText.includes(name))
      .some((r) => /\bLIVE\b/.test((r as HTMLElement).innerText)), peerName);
}

test.describe('calls/resume-check-mid-call', () => {
  test('A15: a resume check answered mid-call leaves no LIVE row and no "Reconnect" after Leave', async ({ browser }) => {
    test.setTimeout(120_000);
    const pair = await createUserPair(browser, { a: { as: 'hank' }, b: { as: 'carol' } });
    const { a: hank, b: carol } = pair;
    const lobby = dmLobby(hank, carol);
    let rec: GatewayFrameRecorder | null = null;
    try {
      await openDm(carol, hank);
      rec = await GatewayFrameRecorder.attach(hank.context, hank.page);
      // Hold hank's resume read until his call is accepted.
      let accepted!: () => void;
      const acceptedP = new Promise<void>((r) => { accepted = r; });
      const held: string[] = [];
      await hank.page.route('**/api/calls/active', async (route) => {
        held.push(new Date().toISOString());
        await acceptedP;
        await route.continue();
      });
      await openDm(hank, carol);
      const t0 = Date.now();
      await hank.page.getByTestId('dm-thread-video-call').click();
      await new Hangout(carol.page).acceptIncomingCall();
      await hank.page.locator(SHELF).waitFor({ state: 'attached', timeout: 15_000 });
      await rec.waitFor('call.accepted', { since: t0, timeoutMs: 15_000 });
      await expect(hank.page.getByTestId('call-dock-meta')).toContainText('2 people', { timeout: 15_000 });
      await expect.poll(() => held.length, { timeout: 10_000, message: 'the resume read was issued' }).toBeGreaterThan(0);
      accepted();

      // The validation's answer lists hank on his own call.
      const answer = await rec.waitFor('call.active-call', {
        since: t0,
        timeoutMs: 10_000,
        where: (f) => {
          const d = (f.frame.data ?? {}) as { lobbyName?: string; active?: boolean; participantUserIds?: string[] };
          return f.dir === 'recv' && d.lobbyName === lobby && d.active === true && !!d.participantUserIds?.includes(hank.userId);
        },
      });
      expect(answer).toBeTruthy();

      const peerOfHank = carol.displayName.split(' ')[0];
      await expect.poll(() => rowLive(hank.page, peerOfHank), { timeout: 30_000 }).toBe(true);
      await hank.page.getByTestId('call-dock-leave').click();
      const confirm = hank.page.getByTestId('call-dock-leave-confirm-leave');
      if (await confirm.isVisible({ timeout: 1_000 }).catch(() => false)) await confirm.click();
      const tLeave = Date.now();

      await expect.poll(() => rowLive(hank.page, peerOfHank), { timeout: 3_000, intervals: [100] }).toBe(false);
      // Hold for a while: neither the row nor the dialog may come back.
      for (let i = 0; i < 10; i++) {
        await hank.page.waitForTimeout(500);
        expect(await rowLive(hank.page, peerOfHank), `row LIVE ${Date.now() - tLeave} ms after Leave`).toBe(false);
        expect(await hank.page.getByTestId('resume-call-reconnect').count(), '"Reconnect to your call?" after Leave').toBe(0);
      }
    } finally {
      if (rec) {
        if (process.env.A15_FRAME_LOG) writeFileSync(process.env.A15_FRAME_LOG, JSON.stringify(rec.toJSON(), null, 2));
        await rec.detach();
      }
      await new Hangout(hank.page).hangUp().catch(() => {});
      await new Hangout(carol.page).hangUp().catch(() => {});
      await pair.disposeAll();
    }
  });
});
