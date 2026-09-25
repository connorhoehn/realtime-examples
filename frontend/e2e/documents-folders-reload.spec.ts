import { test, expect, type Page } from '@playwright/test';

// ----------------------------------------------------------------------------
// E2E: the Documents explorer's folders load on EVERY page load, not only the
// first one in a tab.
//
// Regression: the folders store lives in DocumentsDomainProvider, which mounts
// with the app — before the gateway socket is open. Its `document-folders`
// subscribe went out while the socket was still connecting, the socket's send
// dropped it silently, and nothing sent it again. The first load in a tab got
// lucky (a token-less socket is replaced by a session socket, which changed the
// transport); a reload, a re-visit or a back-navigation restores the session on
// the first socket and sat on "Loading folders…" for good. The fix gives the
// hook the socket's session epoch, and the hook subscribes per session.
//
// Needs the live stack (gateway + a readable document), like the other
// explorer specs.
// ----------------------------------------------------------------------------

const TREE = '[data-testid="explorer-folders"]';

async function foldersLoaded(page: Page) {
  await expect(page.getByText('Loading folders…')).toHaveCount(0, { timeout: 15_000 });
  await expect(page.locator(TREE).first()).toBeVisible();
}

test('folders load on reload, re-visit and back-navigation of a document', async ({ page }) => {
  await page.goto('/documents?as=connor');
  await foldersLoaded(page);
  const href = await page.locator('a[href*="/documents/"]').first().getAttribute('href');
  expect(href).toBeTruthy();
  const docUrl = `/documents/${href!.split('/documents/')[1].split('?')[0]}?as=connor`;

  await page.goto(docUrl);
  await foldersLoaded(page);

  // 1. The same URL again in the same page.
  await page.goto(docUrl);
  await foldersLoaded(page);

  // 2. A full reload.
  await page.reload();
  await foldersLoaded(page);

  // 3. Away to the list and back (history).
  await page.goto('/documents?as=connor');
  await foldersLoaded(page);
  await page.goBack();
  await foldersLoaded(page);

  // 4. In-app navigation away and back (no page load; the store is remounted
  //    only if the provider is — either way the tree must be there).
  await page.evaluate(() => { history.pushState({}, '', '/documents?as=connor'); dispatchEvent(new PopStateEvent('popstate')); });
  await foldersLoaded(page);
  await page.evaluate((u) => { history.pushState({}, '', u); dispatchEvent(new PopStateEvent('popstate')); }, docUrl);
  await foldersLoaded(page);
});
