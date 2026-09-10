// e2e/tests/pipelines/pipelines-transform.spec.ts
//
// "Transform to <type>" is a PIPELINE RUN (`document-transform`), not a
// request: the header menu creates an empty typed page, lands you on it, and
// the run fills it in as a collaborator while the original is left alone.
//
// Grace creates a fresh page-shaped document, types a heading + paragraph,
// reloads to prove the CRDT content is on the gateway (the pipeline's `read`
// step reads it from there, not from this tab), transforms it into Meeting
// Notes, approves the plan on /pipelines/approvals (every Transform is a
// "big edit" and pauses there), and watches the new page fill with the
// type's headings.
//
//   npx playwright test tests/pipelines/pipelines-transform.spec.ts --retries=0 --workers=1
//
// Budget: the plan step is a Haiku call through the claude CLI, observed
// 50–80s; the whole spec ran in ~65s on a quiet stack. A platform-api
// restart mid-run (ts-node-dev picks up any src save) cancels and re-runs
// the plan step from its checkpoint, which alone can blow the 120s cap.

import { expect, test } from '@playwright/test';
import { getRun, pollUntil } from '../../helpers/pipelines';

const TARGET_TYPE = 'Meeting Notes';
const NONCE = Math.random().toString(36).slice(2, 8);
const SOURCE_TITLE = `Transform source ${NONCE}`;
const HEADING = `Quarterly sync ${NONCE}`;
const PARAGRAPH =
  'Grace and Hank met on Tuesday to review the release plan, agreed to ship on Friday, ' +
  'and Hank took the action item to update the runbook.';

test.describe('pipelines/transform', () => {
  test.setTimeout(120_000);

  test('Transform to Meeting Notes creates a new page and a completed document-transform run fills it', async ({ page }) => {
    // ── 1. A fresh page-shaped document with real content ────────────────
    await page.goto('/documents?as=grace');
    await page.getByTestId('new-document-btn').click();
    await expect(page.getByTestId('doc-shape-page')).toBeVisible({ timeout: 20_000 });
    await page.getByTestId('doc-shape-page').click();
    await page.getByTestId('new-doc-title').fill(SOURCE_TITLE);
    await page.getByTestId('new-doc-submit').click();

    await page.waitForURL(/\/documents\/[0-9a-f-]{36}/, { timeout: 20_000 });
    const sourceId = /\/documents\/([0-9a-f-]{36})/.exec(page.url())![1];

    const body = page.getByTestId('canvas-document-body').locator('.ProseMirror').first();
    await expect(body, 'the new document did not open as a page (canvas) — Transform is canvas-only').toBeVisible({ timeout: 30_000 });

    // The first block, not the sheet's centre (a centre click on an empty
    // page lands in whitespace below the only paragraph).
    await body.locator('p').first().click();
    await page.keyboard.type(`# ${HEADING}`);
    await page.keyboard.press('Enter');
    await page.keyboard.type(PARAGRAPH);
    await expect(body.getByRole('heading', { name: HEADING })).toBeVisible();
    await expect(body).toContainText('update the runbook');

    // Reload: content that survives a reload is content the gateway holds,
    // which is what the pipeline's `read` step will see.
    await page.reload();
    await expect(body.getByRole('heading', { name: HEADING })).toBeVisible({ timeout: 30_000 });
    await expect(body).toContainText('update the runbook');

    // ── 2. Header ⋯ → Transform to Meeting Notes ─────────────────────────
    await page.locator('button[title="More actions"], button[aria-label="More actions"]').first().click();
    const item = page.getByRole('button', { name: `Transform to ${TARGET_TYPE}` });
    await expect(item, `no "Transform to ${TARGET_TYPE}" in the More menu — is the type defined?`).toBeVisible();
    const transformStartedAt = Date.now();
    // The menu item creates the target page and then POSTs the run; a failed
    // POST only surfaces as a toast, so catch it here by name.
    const triggered = page.waitForResponse((r) => r.url().includes('/transform-run') && r.request().method() === 'POST', { timeout: 30_000 });
    await item.click();
    const triggerRes = await triggered;
    expect(triggerRes.status(), `POST /transform-run failed: ${await triggerRes.text().catch(() => '')}`).toBe(202);
    const { runId } = (await triggerRes.json()) as { runId: string };

    // ── 3. A NEW document id, typed ──────────────────────────────────────
    await page.waitForURL(
      (u) => /\/documents\/[0-9a-f-]{36}/.test(u.pathname) && !u.pathname.includes(sourceId) && u.searchParams.get('type') === TARGET_TYPE,
      { timeout: 30_000 },
    );
    const url = new URL(page.url());
    const newId = /\/documents\/([0-9a-f-]{36})/.exec(url.pathname)![1];
    expect(newId).not.toBe(sourceId);
    expect(url.search).toContain('?type=Meeting%20Notes');

    const expectedTitle = `${SOURCE_TITLE} — ${TARGET_TYPE}`;
    await expect(page.getByText(expectedTitle).first()).toBeVisible({ timeout: 30_000 });

    const newBody = page.getByTestId('canvas-document-body').locator('.ProseMirror').first();
    await expect(newBody).toBeVisible({ timeout: 30_000 });

    // ── 4. The plan is a big edit → the run pauses for the requester ─────
    //
    // trigger → read → plan (Haiku) → review → approve → apply. Filling a
    // type with a dozen fields is always more than the review step's
    // `maxOpsWithoutApproval` (8), so every Transform waits at `approve` for
    // the person who asked. The document page itself never says so — the
    // approval lives on /pipelines/approvals — so approve it from there in
    // a second tab while this tab keeps the page open.
    const budgetLeft = () => Math.max(10_000, 100_000 - (Date.now() - transformStartedAt));
    const run = await pollUntil(
      `document-transform run ${runId} to reach awaiting_approval`,
      () => getRun('document-transform', runId),
      (r) => r.status === 'awaiting_approval' || r.status === 'completed' || r.status === 'failed',
      { timeoutMs: budgetLeft(), intervalMs: 2_000 },
    );
    expect(run.status, `run ${runId} ended ${run.status}: ${JSON.stringify(run.error ?? '')}`).not.toBe('failed');
    expect(run.steps?.trigger?.output?.documentId).toBe(newId);
    expect(run.steps?.read?.output?.documentOutline, 'the read step did not see the source content').toContain(HEADING);

    if (run.status === 'awaiting_approval') {
      expect(run.steps?.review?.output?.needsApproval).toBe(true);
      const approvals = await page.context().newPage();
      await approvals.goto('/pipelines/approvals?as=grace');
      const card = approvals.getByTestId(`approval-card-${run.runId}`);
      await expect(card, 'the pending approval is not listed on /pipelines/approvals').toBeVisible({ timeout: 30_000 });
      await expect(card).toContainText(/document.transform/i);
      await expect(card).toContainText(/more than 8/);
      await approvals.getByTestId(`approve-${run.runId}`).click();
      await expect(card).toHaveCount(0, { timeout: 15_000 });
      await approvals.close();
    }

    // ── 5. The pipeline writes the type's headings into the page, live ───
    await expect
      .poll(async () => newBody.getByRole('heading').count(), {
        timeout: budgetLeft(),
        message: 'the document-transform run never wrote more than one heading into the new page',
      })
      .toBeGreaterThan(1);
    await expect(newBody).toContainText(/Meeting Title|Attendees|Agenda|Action Items/);

    // ── 6. And the run itself says completed for THIS document ───────────
    const done = await pollUntil(
      `document-transform run ${run.runId} completed`,
      () => getRun('document-transform', run.runId),
      (r) => r.status === 'completed',
      { timeoutMs: budgetLeft(), intervalMs: 2_000 },
    );
    expect(done.status).toBe('completed');
    expect(done.steps?.apply?.status).toBe('completed');
    expect(Number(done.steps?.apply?.output?.applied)).toBeGreaterThan(1);
  });
});
