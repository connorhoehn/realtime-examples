import { test, expect } from '@playwright/test';

// `macro:field` — the fourth macro renderer and the last of the three citizens
// `MacroNode`'s header names ("action item, decision, typed field").
//
// It closes the same shape of gap `decision` just closed: the SECTION world has
// had typed scalars (text/date/number/boolean) for a long time and they do
// nothing at all on a page-shaped document, so until this landed a canvas page
// could not hold a typed value AT ALL.
//
// Two assertions here carry the design and nothing else can reach them:
//
//   * the RELOAD. A rendered block has no contentDOM but a plain YAML fence
//     DOES, so ProseMirror updates a fence in place and never asks for a new
//     view — which is exactly how a macro can look live until the page is
//     refreshed.
//   * the value that does NOT fit its type. "next tuesday" under a date field
//     is kept, shown as written, and flagged — never refused into a fence and
//     never silently swallowed by an `<input type="date">`, which renders such
//     a value EMPTY and would look to the author like the page ate their words.

test('a typed field inserts, keeps a value it cannot parse, and survives a reload as a live block', async ({ page }) => {
  test.setTimeout(180_000);

  await page.goto('/documents');
  await page.getByTestId('new-document-btn').click();
  // Wait for the shape button before clicking it. Playwright auto-waits for an
  // ATTACHED element, and the modal's starter list re-renders as the document
  // types resolve — so a click fired the instant it appears lands during that
  // re-render and is dropped, leaving the default shape. Measured: the
  // document came back SECTION-shaped, with no `.ProseMirror` anywhere and a
  // "Convert to page" button instead. Every other canvas spec in this suite
  // already waits here; `decision-macro.spec.ts` does not, and fails the same
  // way for the same reason.
  await expect(page.getByTestId('doc-shape-page')).toBeVisible({ timeout: 20_000 });
  await page.getByTestId('doc-shape-page').click();
  const title = `Field verify ${Math.random().toString(36).slice(2, 8)}`;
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
  await page.getByTestId('document-header-menu-insert-field').click();

  const block = page.getByTestId('field-block');
  await expect(block).toBeVisible({ timeout: 15_000 });
  // Seeded NAMED but UNANSWERED. "Not yet filled in" is the honest state of a
  // field a moment old, and it is stored by the ABSENCE of `value:` — writing
  // a placeholder would be the same lie as rendering an unanswered velocity
  // as a confident zero.
  await expect(block).toHaveAttribute('data-field-state', 'empty');
  await expect(block).toHaveAttribute('data-field-type', 'text');
  // A live block, not the YAML fence.
  expect(await page.locator('pre code').filter({ hasText: 'label:' }).count()).toBe(0);

  // Rename it. Committed on BLUR, never per keystroke — a transaction per
  // character would replace the whole scalar each time and turn one word into
  // an eleven-way merge.
  const label = page.getByTestId('field-block-label-input');
  await label.fill('Target date');
  await label.press('Tab');

  await page.getByTestId('field-block-input').fill('next tuesday');
  await page.getByTestId('field-block-input').press('Tab');
  await expect(block).toHaveAttribute('data-field-state', 'set', { timeout: 10_000 });

  // Retyping keeps the answer and FLAGS it. Silently deleting somebody's words
  // because they changed a dropdown is worse than showing them the words with
  // a chip, next to the dropdown that undoes it.
  await page.getByTestId('field-block-type').selectOption('date');
  await expect(block).toHaveAttribute('data-field-state', 'invalid', { timeout: 10_000 });
  await expect(page.getByTestId('field-block-invalid')).toHaveText('not a date');
  await expect(page.getByTestId('field-block-raw-input')).toHaveValue('next tuesday');
  // Still a live block — an invalid VALUE never degrades to the fence, only an
  // unreadable SHAPE does.
  expect(await page.locator('pre code').filter({ hasText: 'label:' }).count()).toBe(0);

  // Clearing removes the `value:` line, which is the only representation of
  // "unanswered" this format has.
  await page.getByTestId('field-block-clear').click();
  await expect(block).toHaveAttribute('data-field-state', 'empty', { timeout: 10_000 });

  await page.getByTestId('field-block-date-input').fill('2026-11-01');
  await expect(block).toHaveAttribute('data-field-state', 'set', { timeout: 10_000 });
  // Formatted in UTC — `new Date('2026-11-01')` is UTC midnight, and rendering
  // that in any timezone west of Greenwich says "Oct 31".
  await expect(page.getByTestId('field-block-formatted')).toHaveText('Nov 1, 2026');

  await page.waitForTimeout(2500);
  await page.reload();
  await expect(page.getByTestId('document-editor-page')).toBeVisible({ timeout: 25_000 });
  const after = page.getByTestId('field-block');
  await expect(after).toBeVisible({ timeout: 25_000 });
  await expect(after).toHaveAttribute('data-field-type', 'date');
  await expect(after).toHaveAttribute('data-field-state', 'set');
  await expect(page.getByTestId('field-block-date-input')).toHaveValue('2026-11-01');
  await expect(page.getByTestId('field-block-label-input')).toHaveValue('Target date');
  expect(await page.locator('pre code').filter({ hasText: 'label:' }).count()).toBe(0);
});
