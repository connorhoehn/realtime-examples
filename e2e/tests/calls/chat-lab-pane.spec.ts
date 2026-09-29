// e2e/tests/calls/chat-lab-pane.spec.ts
//
// The agent lab as a side pane (docs/design/agent-loops/LAB-PANE-PLAN.md).
//
// The user-reported bug: on a docked DM call, `/agent …` from the composer
// swapped the whole chat column — list, composer AND the call shelf in
// ChatPanel's `dock` slot — for `ChatLabShell`, for as long as `?lab=` was
// set. Now a loop is a card in the transcript + the `lab` side pane
// (`?panel=lab:<runId>`) + the composer pill, and the conversation never
// leaves.
//
//   L1  On a live DM call, `/agent write a haiku about this call`:
//       - the shelf stays docked (`data-chrome="shelf"`), and the `call-dock`
//         node is the SAME node from before the command to the end (a
//         MutationObserver records any removal);
//       - the loop's card is in the transcript within 2 s of sending, saying
//         Planning…;
//       - the pane opens with `chat-lab-shell` (pane variant), and the URL
//         says `panel=lab:<runId>`;
//       - Escape inside the pane closes it and the pill shows.
//   L2  An old `?lab=<runId>` link opens the lab as the pane.

import { expect, test, type Page } from '@playwright/test';
import { createUserPair, type UserHandle } from '../../fixtures';
import { Hangout } from '../../page-objects';

const SHELF = '[data-testid="hangout-overlay"][data-chrome="shelf"]';

async function openDm(me: UserHandle, other: UserHandle): Promise<void> {
  await me.page.goto(`/social/chat/dm/${other.userId}?as=${me.asParam}`);
  await me.page.getByTestId('chat-panel-composer-slot').waitFor({ timeout: 20_000 });
}

async function startDmCall(caller: UserHandle, callee: UserHandle): Promise<void> {
  await caller.page.getByTestId('dm-thread-video-call').click();
  await new Hangout(callee.page).acceptIncomingCall();
  await caller.page.locator(SHELF).waitFor({ state: 'attached', timeout: 15_000 });
  await callee.page.locator(SHELF).waitFor({ state: 'attached', timeout: 15_000 });
}

/** Tag the docked `call-dock` node and record if it is ever taken out of the document. */
async function watchShelfNode(page: Page): Promise<void> {
  await page.evaluate(() => {
    const w = window as unknown as { __dockNode: Element | null; __dockRemoved: number; __chrome: string[] };
    w.__dockNode = document.querySelector('[data-testid="chat-panel-dock-slot"] [data-testid="call-dock"]');
    w.__dockRemoved = 0;
    const chrome = () => document.querySelector('[data-testid="hangout-overlay"]')?.getAttribute('data-chrome') ?? 'none';
    w.__chrome = [chrome()];
    new MutationObserver(() => {
      if (w.__dockNode && !w.__dockNode.isConnected) w.__dockRemoved += 1;
      const now = chrome();
      if (now !== w.__chrome[w.__chrome.length - 1]) w.__chrome.push(now);
    }).observe(document.body, { subtree: true, childList: true, attributes: true, attributeFilter: ['data-chrome'] });
  });
}

async function shelfNodeReport(page: Page): Promise<{ same: boolean; removed: number; chrome: string[] }> {
  return page.evaluate(() => {
    const w = window as unknown as { __dockNode: Element | null; __dockRemoved: number; __chrome: string[] };
    const now = document.querySelector('[data-testid="chat-panel-dock-slot"] [data-testid="call-dock"]');
    return { same: !!w.__dockNode && now === w.__dockNode, removed: w.__dockRemoved, chrome: w.__chrome };
  });
}

async function cleanup(pair: { a: UserHandle; b: UserHandle; disposeAll: () => Promise<void> }): Promise<void> {
  await new Hangout(pair.a.page).hangUp().catch(() => {});
  await new Hangout(pair.b.page).hangUp().catch(() => {});
  await pair.disposeAll();
}

test.describe('calls/chat-lab-pane', () => {
  test.setTimeout(150_000);

  test('L1: /agent on a docked DM call opens the lab as a pane; the shelf, the thread and the composer stay', async ({ browser }) => {
    const pair = await createUserPair(browser, { a: { as: 'hank' }, b: { as: 'carol' } });
    const hank = pair.a;
    const carol = pair.b;
    const page = hank.page;
    const panelParam = () => new URL(page.url()).searchParams.get('panel');
    try {
      await openDm(carol, hank);
      await openDm(hank, carol);
      await startDmCall(hank, carol);
      await expect(page.getByTestId('chat-panel-dock-slot').getByTestId('call-dock')).toBeVisible();
      await watchShelfNode(page);
      const cardsBefore = await page.getByTestId('agent-run-card').count();

      // RichChatComposer is a ProseMirror contenteditable — typed, not filled.
      const input = page.getByTestId('chat-panel').locator('[contenteditable="true"]').first();
      await input.click();
      await input.pressSequentially('/agent write a haiku about this call');
      await input.press('Enter');
      const sentAt = Date.now();

      // The card is in the transcript within 2 s, and says it is planning.
      const card = page.getByTestId('agent-run-card').nth(cardsBefore);
      await card.waitFor({ state: 'visible', timeout: 10_000 });
      const cardLatency = Date.now() - sentAt;
      expect(cardLatency, `loop card after ${cardLatency} ms`).toBeLessThanOrEqual(2_000);
      await expect(card).toHaveAttribute('data-mode', 'loop');
      await expect(card.getByTestId('agent-run-card-phase')).toHaveText(/Planning|Starting|Running/);

      // The lab opens as the right-hand pane, addressed as one.
      const shell = page.getByTestId('chat-lab-shell');
      await shell.waitFor({ state: 'visible', timeout: 15_000 });
      await expect(shell).toHaveAttribute('data-variant', 'pane');
      await expect.poll(panelParam).toMatch(/^lab:.+/);
      expect(new URL(page.url()).searchParams.get('lab')).toBeNull();

      // Nothing of the conversation left.
      await expect(page.locator(SHELF)).toHaveCount(1);
      await expect(page.getByTestId('chat-panel-dock-slot').getByTestId('call-dock')).toBeVisible();
      await expect(page.getByTestId('chat-panel-messages')).toBeVisible();
      await expect(page.getByTestId('chat-panel-composer-slot')).toBeVisible();

      // Escape inside the pane closes it; the loop is still one press away.
      await page.getByTestId('chat-lab-shell-stream').click();
      await page.keyboard.press('Escape');
      await expect(shell).toHaveCount(0);
      await expect.poll(panelParam).toBeNull();
      await expect(page.getByTestId('chat-lab-pill')).toBeVisible();

      // The shelf never unmounted: same node, never removed, never left 'shelf'.
      const report = await shelfNodeReport(page);
      expect(report.same, 'same call-dock node').toBe(true);
      expect(report.removed, 'call-dock removals').toBe(0);
      expect(report.chrome, `chrome: ${report.chrome.join(' → ')}`).toEqual(['shelf']);
    } finally {
      await cleanup(pair);
    }
  });

  test('L2: an old ?lab=<runId> link opens the lab as the pane', async ({ browser }) => {
    const pair = await createUserPair(browser, { a: { as: 'hank' }, b: { as: 'carol' } });
    const page = pair.a.page;
    try {
      await page.goto(`/social/chat/dm/${pair.b.userId}?as=${pair.a.asParam}&lab=legacy-run-1`);
      await page.getByTestId('chat-panel-composer-slot').waitFor({ timeout: 20_000 });
      await expect.poll(() => new URL(page.url()).searchParams.get('panel')).toBe('lab:legacy-run-1');
      expect(new URL(page.url()).searchParams.get('lab')).toBeNull();
      await expect(page.getByTestId('chat-lab-shell')).toHaveAttribute('data-variant', 'pane');
      await expect(page.getByTestId('chat-panel-composer-slot')).toBeVisible();
    } finally {
      await pair.disposeAll();
    }
  });
});
