import { test, expect } from '@playwright/test';

// The two document-admin paths that have each shipped broken before:
// 1. The fourteen ready-made types are the FIRST thing in the create dialog.
// 2. A `macro:hitl` callout can be inserted, answered, and survives a reload
//    as a live block rather than a YAML fence.

test('cookbook gallery is in the create dialog and starts a document', async ({ page }) => {
  await page.goto('/documents');
  await page.getByTestId('new-document-btn').click();

  const modal = page.getByTestId('modal-backdrop');
  await expect(modal).toBeVisible();

  await expect(page.getByTestId('starter-cookbook-meeting-notes')).toBeVisible();
  expect(await page.locator('[data-testid^="starter-cookbook-"]').count()).toBe(14);

  await page.getByTestId('starter-cookbook-rfc').click();
  await expect(modal).toBeVisible();
  await expect(page.getByTestId('new-doc-title')).toHaveValue(/RFC/i);

  await page.getByTestId('new-doc-submit').click();
  await expect(modal).toBeHidden({ timeout: 10_000 });
});

test('search then Enter starts the first match', async ({ page }) => {
  await page.goto('/documents');
  await page.getByTestId('new-document-btn').click();
  await page.getByTestId('new-doc-search').fill('retro');
  await expect(page.getByTestId('starter-cookbook-sprint-retro')).toBeVisible();
  await page.getByTestId('new-doc-search').press('Enter');
  await expect(page.getByTestId('modal-backdrop')).toBeHidden({ timeout: 10_000 });
});

test('a hitl callout inserts, answers, and survives a reload as a live block', async ({ page }) => {
  test.setTimeout(180_000);

  // A blank Page — the canvas shape, which is where macros live.
  await page.goto('/documents');
  await page.getByTestId('new-document-btn').click();
  await page.getByTestId('doc-shape-page').click();
  const title = `HITL verify ${Math.random().toString(36).slice(2, 8)}`;
  await page.getByTestId('new-doc-title').fill(title);
  await page.getByTestId('new-doc-submit').click();
  await expect(page.getByTestId('modal-backdrop')).toBeHidden({ timeout: 10_000 });

  // The list re-renders constantly (live presence, other sessions creating
  // documents), so a row click races a detach. Read the id and navigate.
  const id = await page.waitForFunction((t) => {
    const btn = [...document.querySelectorAll('[data-testid="document-card-title"]')]
      .find((b) => (b.textContent || '').trim() === t);
    const card = btn?.parentElement?.closest('[data-testid^="document-card-"]');
    const tid = card?.getAttribute('data-testid') || '';
    const rest = tid.slice('document-card-'.length);
    return /^[0-9a-f-]{36}$/.test(rest) ? rest : null;
  }, title, { timeout: 30_000 }).then((h) => h.jsonValue());

  const url = `/documents/${id}`;
  await page.goto(url);
  await expect(page.getByTestId('document-editor-page')).toBeVisible({ timeout: 20_000 });

  // The canvas editor registers the insert callbacks on mount; the menu row
  // only exists once it has.
  await expect(page.locator('.ProseMirror')).toBeVisible({ timeout: 25_000 });
  await page.waitForTimeout(3000);

  // Insert through the document header's overflow menu.
  await page.locator('button[title="More actions"]').click();
  await page.getByTestId('document-header-menu-insert-hitl').click();

  // It must draw as a BLOCK, not a YAML fence.
  const block = page.getByTestId('hitl');
  await expect(block).toBeVisible({ timeout: 20_000 });
  await expect(block).toHaveAttribute('data-phase', 'waiting');
  await expect(page.getByTestId('hitl-question')).toContainText('What should we do?');
  await expect(page.getByTestId('hitl-option-0')).toBeVisible();

  // Prove it is a live node view and not a fence rendering YAML text.
  const fenceText = await page.locator('pre code').filter({ hasText: 'question:' }).count();
  expect(fenceText, 'a hitl fence is showing raw YAML instead of the block').toBe(0);

  // Answer it in place.
  await page.getByTestId('hitl-option-0').click();
  await expect(page.getByTestId('hitl-answer')).toHaveText('Approve', { timeout: 15_000 });
  await expect(block).toHaveAttribute('data-phase', 'answered');

  // Let the CRDT flush, then FULL PAGE RELOAD.
  await page.waitForTimeout(3000);
  await page.goto(url);
  await expect(page.getByTestId('document-editor-page')).toBeVisible({ timeout: 25_000 });

  const after = page.getByTestId('hitl');
  await expect(after).toBeVisible({ timeout: 25_000 });
  await expect(after).toHaveAttribute('data-phase', 'answered');
  await expect(page.getByTestId('hitl-answer')).toHaveText('Approve', { timeout: 15_000 });
  expect(await page.locator('pre code').filter({ hasText: 'question:' }).count()).toBe(0);
});
