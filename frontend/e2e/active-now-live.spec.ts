import { expect, test, type Page } from '@playwright/test';

// Real acceptance for the isolated Active now stack. This is intentionally
// opt-in: the normal frontend E2E suite does not own platform-api, the gateway,
// Redis, or DynamoDB Local.
test.describe('Active now — isolated live stack', () => {
  test.skip(
    process.env.ACTIVE_NOW_LIVE_E2E !== 'true',
    'requires the isolated Active now platform/gateway/DynamoDB stack',
  );
  test.use({ timezoneId: 'UTC' });

  test('opens a shared graph and preserves the chat draft across split/full view', async ({ browser }) => {
    const workGraphFailures: string[] = [];
    const watchWorkGraphFailures = (page: Page) => {
      page.on('response', (response) => {
        if (response.url().includes('/api/work-graph/') && response.status() >= 400) {
          workGraphFailures.push(`${response.status()} ${response.request().method()} ${response.url()}`);
        }
      });
    };

    // Keep the graph owner connected to the real gateway so the people/presence
    // join exercised by the rail has both durable sharing and live presence.
    const ownerContext = await browser.newContext({ timezoneId: 'UTC' });
    const ownerPage = await ownerContext.newPage();
    watchWorkGraphFailures(ownerPage);
    await ownerPage.goto('/social/chat?channel=room%3Aactive-now-browser-room&as=alice', {
      waitUntil: 'domcontentloaded',
    });
    await expect(ownerPage.getByTestId('rich-chat-surface')).toBeVisible({ timeout: 20_000 });

    const readerContext = await browser.newContext({ timezoneId: 'UTC' });
    const readerPage = await readerContext.newPage();
    watchWorkGraphFailures(readerPage);
    await readerPage.goto('/social/chat?channel=room%3Aactive-now-browser-room&as=bob', {
      waitUntil: 'domcontentloaded',
    });
    await expect(readerPage.getByTestId('rich-chat-surface')).toBeVisible({ timeout: 20_000 });

    const activeSection = readerPage.getByTestId('rail-active-now-section');
    await expect(activeSection).toBeVisible({ timeout: 20_000 });
    await expect(activeSection).toContainText('Active now');

    const ownerTile = readerPage.getByTestId('rail-active-now-person-dev-alice');
    await expect(ownerTile).toBeVisible();
    await expect(ownerTile).toContainText('Alice');

    const draft = readerPage.getByTestId('rich-chat-surface-input');
    await draft.fill('Draft survives Active now layout changes');
    const graphResponsePromise = readerPage.waitForResponse((response) => (
      response.url().includes('/api/work-graph/people/dev-alice/graph?')
      && response.request().method() === 'GET'
    ));
    await ownerTile.click();
    const graphResponse = await graphResponsePromise;
    expect(graphResponse.status()).toBe(200);
    const graphSnapshot = await graphResponse.json() as { nodes?: Array<{ title?: string }> };
    expect(graphSnapshot.nodes?.map((node) => node.title)).toContain('Active now integration room');

    const panel = readerPage.getByTestId('active-work-graph-panel');
    await expect(panel).toBeVisible({ timeout: 20_000 });
    // Kept in the failure message so a live invalidation is distinguishable
    // from a graph-renderer failure without relying on screenshots.
    const panelText = await panel.innerText();
    await expect(panel.getByTestId('work-node-title'), panelText).toHaveText('Active now integration room');
    await expect(readerPage).toHaveURL(/panel=work-graph%3Adev-alice/);
    await expect(draft).toHaveText('Draft survives Active now layout changes');

    await readerPage.getByTestId('chat-side-panel-expand').click();
    await expect(readerPage.getByTestId('work-graph-full-view')).toBeVisible();
    await expect(readerPage.getByTestId('work-graph-full-panel')).toBeVisible();
    await expect(readerPage).toHaveURL(/workGraphFull=1/);
    await expect(draft).toHaveText('Draft survives Active now layout changes');

    await readerPage.getByTestId('chat-side-panel-expand').click();
    await expect(readerPage.getByTestId('work-graph-full-panel')).toHaveCount(0);
    await expect(readerPage).not.toHaveURL(/workGraphFull=1/);
    await expect(draft).toHaveText('Draft survives Active now layout changes');
    expect(workGraphFailures).toEqual([]);

    await readerContext.close();
    await ownerContext.close();
  });
});
