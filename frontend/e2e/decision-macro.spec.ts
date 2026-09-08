import { test, expect } from '@playwright/test';

// `macro:decision` — the third macro renderer, and the one that closes the
// canvas gap: `decisions` has been a rich SECTION renderer for a long time and
// did nothing at all on a page-shaped document.
//
// The reload assertion is the load-bearing one. A rendered card has no
// contentDOM but a plain YAML fence DOES, so ProseMirror updates a fence in
// place and never asks for a new view — which is exactly how a macro can look
// live until the page is refreshed.

test('a decision inserts, changes status, and survives a reload as a live block', async ({ page }) => {
  test.setTimeout(180_000);

  await page.goto('/documents');
  await page.getByTestId('new-document-btn').click();
  await page.getByTestId('doc-shape-page').click();
  const title = `Decision verify ${Math.random().toString(36).slice(2, 8)}`;
  await page.getByTestId('new-doc-title').fill(title);
  await page.getByTestId('new-doc-submit').click();
  await expect(page.getByTestId('modal-backdrop')).toBeHidden({ timeout: 10_000 });

  // The list re-renders constantly, so a row click races a detach. Read the id.
  const id = await page.waitForFunction((t) => {
    const btn = [...document.querySelectorAll('[data-testid="document-card-title"]')]
      .find((b) => (b.textContent || '').trim() === t);
    const card = btn?.parentElement?.closest('[data-testid^="document-card-"]');
    const rest = (card?.getAttribute('data-testid') || '').slice('document-card-'.length);
    return /^[0-9a-f-]{36}$/.test(rest) ? rest : null;
  }, title, { timeout: 30_000 }).then((h) => h.jsonValue());

  await page.goto(`/documents/${id}`);
  await expect(page.getByTestId('document-editor-page')).toBeVisible({ timeout: 20_000 });
  await expect(page.locator('.ProseMirror')).toBeVisible({ timeout: 25_000 });
  await page.waitForTimeout(3000);

  await page.locator('button[title="More actions"]').click();
  await page.getByTestId('document-header-menu-insert-decision').click();

  const block = page.getByTestId('decision-block');
  await expect(block).toBeVisible({ timeout: 15_000 });
  // Seeded proposed, NOT accepted — pre-marking someone's decision as in force
  // is a claim the author has not made.
  await expect(block).toHaveAttribute('data-status', 'proposed');
  // A live block, not the YAML fence.
  expect(await page.locator('pre code').filter({ hasText: 'decision:' }).count()).toBe(0);

  await page.getByTestId('decision-block-set-accepted').click();
  await expect(block).toHaveAttribute('data-status', 'accepted', { timeout: 10_000 });
  await expect(page.getByTestId('decision-block-status')).toHaveText('Accepted');

  // Superseding must NOT read as rejection: the claim keeps full contrast.
  await page.getByTestId('decision-block-set-superseded').click();
  await expect(block).toHaveAttribute('data-status', 'superseded', { timeout: 10_000 });
  await expect(page.getByTestId('decision-block-claim')).not.toHaveClass(/line-through/);
  await expect(page.getByTestId('decision-block-superseded-input')).toBeVisible();

  await page.waitForTimeout(2500);
  await page.reload();
  await expect(page.getByTestId('document-editor-page')).toBeVisible({ timeout: 25_000 });
  const after = page.getByTestId('decision-block');
  await expect(after).toBeVisible({ timeout: 25_000 });
  await expect(after).toHaveAttribute('data-status', 'superseded');
  expect(await page.locator('pre code').filter({ hasText: 'decision:' }).count()).toBe(0);
});
