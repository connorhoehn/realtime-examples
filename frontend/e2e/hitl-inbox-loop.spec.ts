import { test, expect } from '@playwright/test';

// The loop this whole change exists to close: a `macro:hitl` callout written
// into a document body is answered FROM THE INBOX, and the body agrees.
//
// Every step here was previously impossible, and each one fails differently if
// a different half is broken:
//
//   * the block appears with an ADDRESSEE — without one the mirror row is in
//     nobody's inbox and the answer endpoint refuses everybody;
//   * the row reaches `/documents/inbox` at all — that is the projection, and
//     it is the half that cannot be faked, because nothing outside an open
//     editor can read a Y.Doc;
//   * the inbox draws a PROSE composer and no named buttons — the row cannot
//     carry the callout's declared options, so drawing them would be inventing
//     the ask;
//   * the body catches up after a reload — that is the row -> body direction
//     of `HITL_CONVERGENCE`, and without it the page would keep telling the
//     next reader that an answered agent is still waiting.

test('a callout inserted in a page is answered from the inbox, and the body agrees', async ({ page }) => {
  test.setTimeout(180_000);

  // ---- A page-shaped document with a callout on it -----------------------
  await page.goto('/documents');
  await page.getByTestId('new-document-btn').click();
  await page.getByTestId('doc-shape-page').click();
  const title = `HITL inbox ${Math.random().toString(36).slice(2, 8)}`;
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
  await page.getByTestId('document-header-menu-insert-hitl').click();

  const block = page.getByTestId('hitl');
  await expect(block).toBeVisible({ timeout: 15_000 });
  await expect(block).toHaveAttribute('data-phase', 'waiting');
  // A live block, not the YAML fence.
  expect(await page.locator('pre code').filter({ hasText: 'question:' }).count()).toBe(0);

  // Addressed to somebody, and changeable. Seeded to the author because that
  // is the one addressee the page can name without guessing.
  const picker = page.getByTestId('hitl-assign');
  await expect(picker).toBeVisible();
  const assignee = await picker.inputValue();
  expect(assignee).not.toBe('');

  // In the page the declared choices ARE drawn — the body carries them.
  await expect(page.getByTestId('hitl-option-0')).toHaveText('Approve');

  // Give the projection a moment to land, then prove it did rather than
  // trusting the absence of an error.
  await page.waitForTimeout(2500);
  const rows = await page.evaluate(async (docId) => {
    const token =
      localStorage.getItem('auth_id_token') ?? sessionStorage.getItem('auth_id_token');
    const res = await fetch(
      `http://localhost:13001/api/documents/${docId}/sections/_macro/items`,
      token ? { headers: { Authorization: `Bearer ${token}` } } : undefined,
    );
    return res.ok ? ((await res.json()).items ?? []) : [];
  }, id);
  // The row exists, is a callout, and is addressed to an AUTH SUBJECT rather
  // than to a per-tab client id — which is the whole difference between a row
  // in somebody's inbox and a row in nobody's. See `useHitlMirror`.
  const row = rows.find((r: { category?: string }) => r.category === 'hitl');
  expect(row).toBeTruthy();
  expect(row.assigneeId).toBe(assignee);

  // ---- The inbox, which has never opened this document -------------------
  await page.goto('/documents/inbox');
  await expect(page.getByTestId('inbox-page')).toBeVisible({ timeout: 20_000 });

  const question = page.getByText('What should we do?').first();
  await expect(question).toBeVisible({ timeout: 20_000 });

  // Prose, and nothing else. The row does not carry the options, so the two
  // buttons that are on the block must NOT be here.
  await expect(page.getByRole('button', { name: 'Approve' })).toHaveCount(0);
  await expect(page.getByRole('button', { name: 'Reject' })).toHaveCount(0);

  const answer = 'answered from the inbox';
  await page.getByPlaceholder(/Answer the agent/).first().fill(answer);
  await page.getByRole('button', { name: 'Send answer' }).first().click();

  // Answered rows are not waiting: the card goes.
  await expect(page.getByText('What should we do?')).toHaveCount(0, { timeout: 20_000 });

  // ---- And the body agrees, after a full reload --------------------------
  await page.goto(`/documents/${id}`);
  await expect(page.getByTestId('document-editor-page')).toBeVisible({ timeout: 25_000 });
  const after = page.getByTestId('hitl');
  await expect(after).toBeVisible({ timeout: 25_000 });
  await expect(after).toHaveAttribute('data-phase', 'answered', { timeout: 25_000 });
  await expect(page.getByTestId('hitl-answer')).toHaveText(answer);
  // Still a live block, not a fence that happens to contain the right words.
  expect(await page.locator('pre code').filter({ hasText: 'question:' }).count()).toBe(0);
});
