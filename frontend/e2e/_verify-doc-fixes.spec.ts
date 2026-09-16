// TEMPORARY verification — delete after use.
import { test, expect } from '@playwright/test';
import { closeAll, openAs, runNonce, type Person } from './helpers/twoPeople';

const NONCE = runNonce();
const ANCHOR_TEXT = `Staffing for ${NONCE} needs a second reader.`;

test('verify: canvas comment @-picker + Call renders a panel', async ({ browser }) => {
  test.setTimeout(240_000);
  let grace: Person | undefined;
  const errors: string[] = [];
  try {
    grace = await openAs(browser, 'grace', NONCE, { path: '/documents' });
    grace.page.on('console', (m) => { if (m.type() === 'error') errors.push(m.text()); });
    grace.page.on('pageerror', (e) => errors.push(`pageerror: ${e.message}`));

    await grace.page.getByTestId('new-document-btn').first().click();
    await grace.page.getByTestId('doc-shape-page').click();
    const t = grace.page.getByTestId('new-doc-title');
    await t.click();
    await t.pressSequentially(`Verify ${NONCE}`, { delay: 20 });
    await grace.page.getByTestId('new-doc-submit').click({ timeout: 20_000 });
    await expect(grace.page.getByTestId('canvas-document-body')).toBeVisible({ timeout: 45_000 });

    // ---- 1. the @ picker -------------------------------------------------
    const editor = grace.page.getByTestId('canvas-document-body').locator('.ProseMirror').first();
    await editor.locator('p').first().click();
    await grace.page.keyboard.type(ANCHOR_TEXT);
    await expect(editor).toContainText(ANCHOR_TEXT, { timeout: 20_000 });
    await editor.getByText(ANCHOR_TEXT).click();
    await grace.page.keyboard.press('Home');
    await grace.page.keyboard.press('Shift+End');

    const commentBtn = grace.page.getByTestId('canvas-comment-selection');
    await expect(commentBtn).toBeEnabled({ timeout: 15_000 });
    await commentBtn.click();
    await expect(grace.page.getByTestId('canvas-comment-composer')).toBeVisible({ timeout: 15_000 });

    const input = grace.page.getByTestId('canvas-comment-input');
    await input.click();
    await input.pressSequentially('@Bob', { delay: 60 });

    const menu = grace.page.getByTestId('mention-dropdown');
    await expect(menu, 'typing @ produced no mention menu').toBeVisible({ timeout: 10_000 });
    const optionText = await menu.getByTestId('mention-option').first().textContent();
    await menu.getByTestId('mention-option').first().click();
    await expect(menu).toBeHidden({ timeout: 5000 });
    const value = await input.inputValue();

    // ---- 2. the Call button ---------------------------------------------
    await grace.page.keyboard.press('Escape');
    await grace.page.waitForTimeout(500);
    await grace.page.evaluate(() => {
      (document.querySelector('[data-testid="doc-call-button"]') as HTMLElement | null)?.click();
    });
    await grace.page.waitForTimeout(6000);
    const call = await grace.page.evaluate(() => {
      const slot = document.getElementById('inline-video-slot');
      const panel = document.querySelector('[data-testid="doc-video-panel"]');
      return {
        callLabel: document.querySelector('[data-testid="doc-call-button"]')?.textContent ?? null,
        slotExists: !!slot,
        panelConnected: !!panel && panel.isConnected,
        panelInsideSlot: !!slot && !!panel && slot.contains(panel),
        panelVisible: !!panel && (panel as HTMLElement).getBoundingClientRect().height > 0,
        panelText: (panel?.textContent ?? '').slice(0, 120),
      };
    });

    // eslint-disable-next-line no-console
    console.log('\n===VERIFY===\n' + JSON.stringify(
      { firstOption: optionText, inputValue: value, call, errors }, null, 2) + '\n===END===\n');

    expect(value, 'the picker did not insert "@<Display Name> "').toMatch(/^@[^@]+ $/);
    expect(call.panelInsideSlot, 'the video panel is not inside the on-screen slot').toBe(true);
    expect(call.panelVisible, 'the video panel has no height').toBe(true);
  } finally {
    if (grace) await closeAll(grace);
  }
});
