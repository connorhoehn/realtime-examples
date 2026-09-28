// e2e/tests/calls/chat-call-shelf.spec.ts
//
// The chat call shelf (CHAT-CALL-SHELF-AUDIT-GOAL.md, lane A): a call you are
// on, in the conversation it belongs to, docks as the mockup-02 `CallDock`
// directly above the composer (`HangoutShelfDock`, the `'shelf'` chrome in
// HangoutOverlay, the chat dock target in MessagesPage).
//
//   A1  DM call, both sides: the shelf lands ≤ 1 s after `accepted`, names the
//       DM, counts 2 people, runs a clock, and the wire stays quiet (no
//       `call.status` echo).
//   A3  Pop out and come back: the same MediaStreams on the floating tiles;
//       leaving the conversation and returning re-docks exactly once.
//   A4  The side pane keeps the shelf: every shelf control opens
//       `?panel=call:<tab>`, URL and pane agree both ways, closing never
//       undocks, a document beside the chat keeps it.
//   A6  Leave: the shelf goes, the composer stays, the peer's tile drops
//       ≤ 3 s, the DM gets the ended card, the SFU loses the leaver.
//
// Entry is the DM header's own call button (`dm-thread-video-call`) — the
// shelf only exists on a conversation. Frames are read off the gateway socket
// with CDP (helpers/gatewayFrames.ts): the frame is the proof, not the DOM.

import { expect, test, type Page } from '@playwright/test';
import { createUserPair, type UserHandle } from '../../fixtures';
import { GatewayFrameRecorder } from '../../helpers/gatewayFrames';
import { Hangout } from '../../page-objects';
import { SfuVerifier } from '../../verifiers';

const SHELF = '[data-testid="hangout-overlay"][data-chrome="shelf"]';

function dmLobby(a: UserHandle, b: UserHandle): string {
  return `dm:${[a.userId, b.userId].sort().join(':')}`;
}

async function openDm(me: UserHandle, other: UserHandle): Promise<void> {
  await me.page.goto(`/social/chat/dm/${other.userId}?as=${me.asParam}`);
  await me.page.getByTestId('chat-panel-composer-slot').waitFor({ timeout: 20_000 });
}

/** Caller rings from the DM header; callee accepts from the toast. */
async function startDmCall(caller: UserHandle, callee: UserHandle): Promise<void> {
  await caller.page.getByTestId('dm-thread-video-call').click();
  await new Hangout(callee.page).acceptIncomingCall();
  await caller.page.locator(SHELF).waitFor({ state: 'attached', timeout: 15_000 });
  await callee.page.locator(SHELF).waitFor({ state: 'attached', timeout: 15_000 });
}

/** Remote tiles on the shelf (the dock's own tiles, not the floating grid). */
async function shelfRemoteCount(page: Page): Promise<number> {
  return page.evaluate(() =>
    Array.from(document.querySelectorAll('[data-testid="call-dock-tiles"] [data-testid^="call-tile-"]'))
      .filter((e) => {
        const id = e.getAttribute('data-testid') ?? '';
        return id !== 'call-tile-row' && !id.endsWith('-ring') && e.getAttribute('data-is-local') !== 'true';
      }).length,
  );
}

/** `MediaStream` ids bound to the overlay's <video> elements, sorted. */
async function overlayStreamIds(page: Page): Promise<string[]> {
  return page.evaluate(() =>
    Array.from(document.querySelectorAll('[data-testid="hangout-overlay"] video'))
      .map((v) => ((v as HTMLVideoElement).srcObject as MediaStream | null)?.id ?? '')
      .filter(Boolean)
      .sort(),
  );
}

/** The dock's `mm:ss` clock, in seconds. */
async function shelfClockSeconds(page: Page): Promise<number> {
  const meta = await page.getByTestId('call-dock-meta').innerText();
  const m = /(\d+):(\d{2})/.exec(meta);
  return m ? Number(m[1]) * 60 + Number(m[2]) : -1;
}

async function leaveFromShelf(page: Page): Promise<void> {
  await page.getByTestId('call-dock-leave').click();
  // A confirm appears only when there is a choice to make; otherwise Leave leaves.
  const confirm = page.getByTestId('call-dock-leave-confirm-leave');
  if (await confirm.isVisible({ timeout: 1_000 }).catch(() => false)) await confirm.click();
}

async function cleanup(pair: { a: UserHandle; b: UserHandle; disposeAll: () => Promise<void> }): Promise<void> {
  await new Hangout(pair.a.page).hangUp().catch(() => {});
  await new Hangout(pair.b.page).hangUp().catch(() => {});
  await pair.disposeAll();
}

test.describe('calls/chat-call-shelf', () => {
  test.setTimeout(150_000);

  test('A1: a DM call docks as the shelf above the composer on both sides, and the wire stays quiet', async ({ browser }) => {
    const pair = await createUserPair(browser, { a: { as: 'hank' }, b: { as: 'carol' } });
    const hank = pair.a;
    const carol = pair.b;
    const sfu = new SfuVerifier();
    try {
      await openDm(carol, hank);
      await openDm(hank, carol);
      const recHank = await GatewayFrameRecorder.attach(hank.context, hank.page);
      const recCarol = await GatewayFrameRecorder.attach(carol.context, carol.page);

      const t0 = Date.now();
      await hank.page.getByTestId('dm-thread-video-call').click();
      await recHank.waitFor('call.invite', { since: t0 });
      await recCarol.waitFor('call.invite', { since: t0 });
      await new Hangout(carol.page).acceptIncomingCall();
      const accepted = await recHank.waitFor('call.accepted', { since: t0, timeoutMs: 15_000 });

      // The caller's shelf lands within 1 s of `accepted`.
      await hank.page.locator(SHELF).waitFor({ state: 'attached', timeout: 5_000 });
      expect(Date.now() - accepted.t, 'shelf ≤ 1 s after accepted').toBeLessThanOrEqual(1_000);
      await carol.page.locator(SHELF).waitFor({ state: 'attached', timeout: 10_000 });

      for (const [me, other] of [[hank, carol], [carol, hank]] as const) {
        const dock = me.page.getByTestId('chat-panel-dock-slot');
        // The shelf is in the chat panel's dock slot, and the slot sits
        // directly on top of the composer.
        await expect(dock.getByTestId('call-dock')).toBeVisible();
        const touching = await me.page.evaluate(() => {
          const slot = document.querySelector('[data-testid="chat-panel-dock-slot"]');
          const composer = document.querySelector('[data-testid="chat-panel-composer-slot"]');
          if (!slot || !composer) return false;
          return slot.nextElementSibling === composer
            && Math.abs(slot.getBoundingClientRect().bottom - composer.getBoundingClientRect().top) <= 1;
        });
        expect(touching, 'dock slot directly above the composer').toBe(true);
        await expect(me.page.getByTestId('call-dock-title')).toContainText(other.displayName);
        await expect(me.page.getByTestId('call-dock-meta')).toContainText('2 people');
      }

      // The call goes both ways: a remote tile on each shelf.
      await expect.poll(() => shelfRemoteCount(hank.page), { timeout: 15_000 }).toBe(1);
      await expect.poll(() => shelfRemoteCount(carol.page), { timeout: 15_000 }).toBe(1);

      // The clock runs from the accept.
      const c1 = await shelfClockSeconds(hank.page);
      expect(c1).toBeGreaterThanOrEqual(0);
      expect(c1).toBeLessThanOrEqual(Math.ceil((Date.now() - accepted.t) / 1000) + 1);
      await hank.page.waitForTimeout(3_000);
      expect(await shelfClockSeconds(hank.page)).toBeGreaterThan(c1);

      // Frame order: invite → accepted → the callee's roster announcement.
      await recHank.waitFor('call.user-status', { since: accepted.t, timeoutMs: 10_000 });

      // Quiet wire while docked: no `call.status` echo (≤ 6/min; 30 s ⇒ ≤ 3).
      const holdFrom = Date.now();
      await hank.page.waitForTimeout(30_000);
      for (const rec of [recHank, recCarol]) {
        expect(rec.select('call.status', holdFrom).length, 'call.status frames in 30 s docked').toBeLessThanOrEqual(3);
      }

      // SFU: one session with both publishers.
      const ch = await sfu.channelForLobby(dmLobby(hank, carol));
      expect(ch, 'SFU channel for the DM lobby').not.toBeNull();
      await expect.poll(async () => {
        const s = await sfu.channelState(ch!.arn);
        return s.producers.filter((p) => p.kind === 'video').length;
      }, { timeout: 30_000 }).toBeGreaterThanOrEqual(2);

      await recHank.detach();
      await recCarol.detach();
    } finally {
      await cleanup(pair);
    }
  });

  test('A3: pop out keeps the same streams; leaving and returning re-docks once', async ({ browser }) => {
    const pair = await createUserPair(browser, { a: { as: 'hank' }, b: { as: 'carol' } });
    const hank = pair.a;
    const carol = pair.b;
    try {
      await openDm(carol, hank);
      await openDm(hank, carol);
      // A message keeps the DM in the rail while another view is open.
      const input = hank.page.getByTestId('chat-panel').locator('[contenteditable="true"]').first();
      await input.click();
      await input.pressSequentially(`shelf a3 ${Date.now().toString(36)}`);
      await input.press('Enter');
      await startDmCall(hank, carol);
      await expect.poll(() => shelfRemoteCount(hank.page), { timeout: 15_000 }).toBe(1);
      await hank.page.waitForTimeout(2_000);

      const docked = await overlayStreamIds(hank.page);
      expect(docked.length).toBe(2);

      // Count every chrome the overlay takes from here on.
      await hank.page.evaluate(() => {
        const w = window as unknown as { __chrome: string[] };
        const read = () => document.querySelector('[data-testid="hangout-overlay"]')?.getAttribute('data-chrome') ?? 'floating';
        w.__chrome = [read()];
        new MutationObserver(() => {
          const now = read();
          if (now !== w.__chrome[w.__chrome.length - 1]) w.__chrome.push(now);
        }).observe(document.body, { subtree: true, childList: true, attributes: true, attributeFilter: ['data-chrome'] });
      });

      await hank.page.getByTestId('call-dock-popout').click();
      await expect(hank.page.locator(SHELF)).toHaveCount(0);
      await expect(hank.page.getByTestId('hangout-overlay')).toHaveCount(1);
      expect(await overlayStreamIds(hank.page), 'same MediaStreams after pop-out').toEqual(docked);

      // Leave the conversation, then come back to it.
      await hank.page.getByTestId('dm-rail-shelf-activity').click();
      await hank.page.waitForTimeout(1_500);
      await expect(hank.page.locator(SHELF)).toHaveCount(0);
      await hank.page
        .locator('li', { has: hank.page.getByTestId(`dm-rail-list-row-menu-chat:${dmLobby(hank, carol)}`) })
        .getByTestId('conversation-row')
        .click();
      await hank.page.locator(SHELF).waitFor({ state: 'attached', timeout: 10_000 });
      await hank.page.waitForTimeout(5_000);

      const chromes = await hank.page.evaluate(() => (window as unknown as { __chrome: string[] }).__chrome);
      // shelf → floating (pop-out) → shelf (return): two transitions, no flapping.
      expect(chromes, `chrome transitions: ${chromes.join(' → ')}`).toEqual(['shelf', 'floating', 'shelf']);
      expect(await overlayStreamIds(hank.page), 'same MediaStreams after re-dock').toEqual(docked);
    } finally {
      await cleanup(pair);
    }
  });

  test('A4: the call side pane opens beside the shelf, follows the URL both ways, and never undocks it', async ({ browser }) => {
    const pair = await createUserPair(browser, { a: { as: 'hank' }, b: { as: 'carol' } });
    const hank = pair.a;
    const carol = pair.b;
    const page = hank.page;
    const panelParam = () => new URL(page.url()).searchParams.get('panel');
    const pane = page.getByTestId('chat-call-side-panel');
    const stillDocked = async () => {
      await expect(page.locator(SHELF)).toHaveCount(1);
      await expect(page.getByTestId('chat-panel-dock-slot').getByTestId('call-dock')).toBeVisible();
    };
    try {
      await openDm(carol, hank);
      await openDm(hank, carol);
      await startDmCall(hank, carol);
      const dock = page.getByTestId('call-dock');

      // Every shelf destination: People, the gear (Devices), and the extras' toggles.
      const opens: Array<[string, string]> = [
        ['call-dock-people', 'people'],
        ['call-dock-settings', 'devices'],
        ['call-chat-open', 'chat'],
        ['media-effects-open', 'effects'],
      ];
      // People and Devices are the dock's own People button and gear; the
      // extras' toggles do not repeat them.
      await expect(dock.getByTestId('call-dock-extras').getByTestId('call-people-open')).toHaveCount(0);
      await expect(dock.getByTestId('call-dock-extras').getByTestId('call-side-panel-open-devices')).toHaveCount(0);
      for (const [control, tab] of opens) {
        await dock.getByTestId(control).click();
        await expect.poll(panelParam, { message: `${control} → ?panel=call:${tab}` }).toBe(`call:${tab}`);
        await expect(pane).toBeVisible();
        await expect(pane.getByTestId(`call-side-panel-tab-${tab}`)).toHaveAttribute('aria-selected', 'true');
        await stillDocked();
      }

      // Pane → URL.
      await pane.getByTestId('call-side-panel-tab-people').click();
      await expect.poll(panelParam).toBe('call:people');
      await pane.getByTestId('call-side-panel-tab-chat').click();
      await expect.poll(panelParam).toBe('call:chat');
      // URL → pane (history).
      await page.goBack();
      await expect.poll(panelParam).toBe('call:people');
      await expect(pane.getByTestId('call-side-panel-tab-people')).toHaveAttribute('aria-selected', 'true');
      await stillDocked();

      // Closing the pane leaves the shelf where it is.
      await pane.getByTestId('call-side-panel-close').click();
      await expect.poll(panelParam).toBeNull();
      await expect(pane).toHaveCount(0);
      await stillDocked();

      // Another view of the conversation (Documents) has no composer and no
      // dock slot: the call floats there instead of docking out of sight, and
      // comes back to the shelf on Chat. A document opened beside the chat
      // keeps the shelf. The view tabs carry no testid yet, so these steps go
      // by role.
      await page.getByTestId('dm-thread-header').getByRole('tab', { name: /^Documents/ }).click();
      await expect(page.locator(SHELF)).toHaveCount(0);
      await expect(page.getByTestId('hangout-overlay')).toBeVisible();
      await page.getByTestId('channel-documents-create').click();
      await expect.poll(() => new URL(page.url()).searchParams.get('doc')).not.toBeNull();
      await page.getByTestId('dm-thread-header').getByRole('tab', { name: /^Chat/ }).click();
      await page.locator(SHELF).waitFor({ state: 'attached', timeout: 10_000 });
      await stillDocked();
    } finally {
      await cleanup(pair);
    }
  });

  test('A6: leaving from the shelf removes it, keeps the composer, ends the card, frees the SFU seat', async ({ browser }) => {
    const pair = await createUserPair(browser, { a: { as: 'hank' }, b: { as: 'carol' } });
    const hank = pair.a;
    const carol = pair.b;
    const sfu = new SfuVerifier();
    try {
      await openDm(carol, hank);
      await openDm(hank, carol);
      await startDmCall(hank, carol);
      await expect.poll(() => shelfRemoteCount(hank.page), { timeout: 15_000 }).toBe(1);

      const ch = await sfu.channelForLobby(dmLobby(hank, carol));
      expect(ch).not.toBeNull();
      await expect.poll(async () => (await sfu.channelState(ch!.arn)).participantIds.length, { timeout: 30_000 }).toBe(2);

      // The host ending for everyone is not offered on a conversation shelf.
      await expect(hank.page.getByTestId('call-dock-end-for-everyone')).toHaveCount(0);

      const t = Date.now();
      await leaveFromShelf(carol.page);

      // The leaver: no shelf, no overlay, the composer is still there.
      await expect(carol.page.locator(SHELF)).toHaveCount(0);
      await expect(carol.page.getByTestId('hangout-overlay')).toHaveCount(0);
      await expect(carol.page.getByTestId('chat-panel-composer-slot')).toBeVisible();

      // The other side: the tile is gone within 3 s (the call ends with it).
      await expect.poll(() => shelfRemoteCount(hank.page), { timeout: 3_000 }).toBe(0);
      expect(Date.now() - t).toBeLessThanOrEqual(3_500);

      // The DM's card says the call ended, on both sides.
      for (const u of [hank, carol]) {
        const card = u.page.getByTestId('call-activity-card').last();
        await expect(card).toBeVisible({ timeout: 10_000 });
        await expect(u.page.getByTestId('call-activity-card-live')).toHaveCount(0, { timeout: 10_000 });
        await expect(u.page.getByTestId('call-activity-card-join')).toHaveCount(0);
      }

      // The SFU lets the seats go.
      await expect.poll(async () => {
        const live = await sfu.channelForLobby(dmLobby(hank, carol));
        if (!live) return 0;
        return (await sfu.channelState(live.arn)).participantIds.length;
      }, { timeout: 30_000 }).toBe(0);
    } finally {
      await cleanup(pair);
    }
  });
});
