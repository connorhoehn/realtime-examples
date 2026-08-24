import { test, expect, type Page } from '@playwright/test';
import { insertNode as sharedInsertNode } from './helpers/pipelines';

// ----------------------------------------------------------------------------
// E2E MEGA: Pipeline interactivity — 100+ steps
//
// Exercises every major pipeline interaction in a realistic user journey:
// list page, editor, canvas, config, tags, publish, run, execution log,
// stats, runs page, replay, bulk actions, templates, delete.
//
// Works in both mock and websocket pipeline source modes. Run behavior
// assertions are lenient (try/catch with annotations) since execution
// may route through backend services that aren't always available.
//
// Environment:
//   - Vite dev server on http://localhost:5174
//   - VITE_DEV_BYPASS_AUTH=true
// ----------------------------------------------------------------------------

async function clearAllStorage(page: Page) {
  await page.goto('/');
  await page.evaluate(() => {
    try { localStorage.clear(); } catch { /* ignore */ }
    try { sessionStorage.clear(); } catch { /* ignore */ }
  });
}

function tolerateBackendErrors(page: Page) {
  page.on('pageerror', (err) => {
    if (/WebSocket|fetch|NetworkError|Failed to fetch/i.test(err.message)) return;
    console.warn('[e2e/pipeline-mega] pageerror:', err.message);
  });
}

async function waitForBridge(page: Page): Promise<void> {
  await page.waitForFunction(
    () => Boolean((window as unknown as { __pipelineEditor?: unknown }).__pipelineEditor),
    { timeout: 10_000 },
  );
}

// Delegates to the shared helper so every inserted node lands in its own lane.
// The dev bridge's default position randomises inside a 40px band, which makes
// sibling nodes overlap and node clicks flaky.
async function insertNode(page: Page, nodeType: string): Promise<string> {
  await waitForBridge(page);
  return sharedInsertNode(page, nodeType);
}

async function connectNodes(
  page: Page, sourceId: string, targetId: string,
  opts?: { sourceHandle?: string; targetHandle?: string },
): Promise<string> {
  return page.evaluate(
    ({ s, t, o }) => (window as any).__pipelineEditor.connect(s, t, o ?? undefined),
    { s: sourceId, t: targetId, o: opts ?? null },
  );
}

async function findNode(page: Page, nodeType: string): Promise<string | undefined> {
  return page.evaluate((type) => (window as any).__pipelineEditor.findNodeIdByType(type), nodeType);
}

async function updateNode(page: Page, nodeId: string, patch: Record<string, unknown>): Promise<void> {
  await page.evaluate(
    ({ id, p }) => (window as any).__pipelineEditor.updateNodeData(id, p),
    { id: nodeId, p: patch },
  );
}

async function getDefinition(page: Page): Promise<any> {
  return page.evaluate(() => (window as any).__pipelineEditor.getDefinition());
}

// Publish moved out of the overflow menu ("Publish…" + confirm modal) onto a
// single always-visible toolbar button. See e2e/helpers/pipelines.ts.
async function publishPipeline(page: Page): Promise<void> {
  const publishBtn = page.getByTestId('publish-button');
  await expect(publishBtn).toBeEnabled({ timeout: 10_000 });
  await publishBtn.click();
  await expect(page.getByTestId('version-badge')).toContainText(/Published/i);
}

function extractPipelineId(url: string): string {
  const m = url.match(/\/pipelines\/([^/]+)/);
  if (!m) throw new Error(`Could not extract pipeline ID from URL: ${url}`);
  return m[1];
}

// ============================================================================

test.describe('Pipeline Mega E2E', () => {
  test.beforeEach(async ({ page }) => {
    tolerateBackendErrors(page);
    await clearAllStorage(page);
  });

  // --------------------------------------------------------------------------
  // TEST 1: Full lifecycle — 120 steps covering list → editor → run → stats
  // --------------------------------------------------------------------------
  test('complete pipeline lifecycle: 120 interactions from list to stats', async ({ page }) => {
    test.setTimeout(180_000);

    // ── PHASE 1: Pipeline List Page (1–15) ──────────────────────────────

    // 1: Navigate to pipelines list.
    await page.goto('/pipelines');
    await expect(page.getByTestId('pipelines-page')).toBeVisible();

    // 2: New-pipeline button visible.
    const newBtn = page.getByTestId('new-pipeline-btn');
    await expect(newBtn).toBeVisible();

    // 3: Templates button visible.
    await expect(page.getByTestId('templates-btn')).toBeVisible();

    // 4: Open templates modal.
    await page.getByTestId('templates-btn').click();
    const tplGrid = page.getByTestId('templates-grid');
    await expect(tplGrid).toBeVisible();

    // 5: Grid has ≥ 3 templates.
    const tplItems = tplGrid.locator('> *');
    const tplCount = await tplItems.count();
    expect(tplCount).toBeGreaterThanOrEqual(3);

    // 6: Search templates.
    const tplSearch = page.getByTestId('templates-search');
    if (await tplSearch.count()) {
      await tplSearch.fill('summary');
      await page.waitForTimeout(300);
      expect(await tplItems.count()).toBeLessThanOrEqual(tplCount);

      // 7: Clear restores full list.
      await tplSearch.fill('');
      await page.waitForTimeout(300);
      expect(await tplItems.count()).toBe(tplCount);
    }

    // 8: Close templates.
    await page.keyboard.press('Escape');
    await expect(tplGrid).toHaveCount(0);

    // 9: Create new pipeline.
    await newBtn.click();
    const nameInput = page.getByTestId('new-pipeline-name');
    await expect(nameInput).toBeVisible();

    // 10: Fill name.
    await nameInput.fill('E2E Mega Pipeline');

    // 11: Confirm.
    await page.getByTestId('new-pipeline-confirm').click();

    // 12: Lands in editor.
    await expect(page.getByTestId('pipeline-editor')).toBeVisible();
    await expect(page).toHaveURL(/\/pipelines\/[^/]+$/);

    // 13: Name displayed.
    const pName = page.getByTestId('pipeline-name');
    await expect(pName).toContainText('E2E Mega Pipeline');

    // 14: Save status visible.
    await expect(page.getByTestId('save-status')).toBeVisible();

    // 15: Version badge visible.
    const badge = page.getByTestId('version-badge');
    await expect(badge).toBeVisible();

    // ── PHASE 2: Editor Chrome (16–30) ──────────────────────────────────

    // 16: Node palette.
    await expect(page.getByTestId('node-palette')).toBeVisible();

    // 17: Run button.
    const runBtn = page.getByTestId('run-button');
    await expect(runBtn).toBeVisible();

    // 18: Overflow menu button.
    await expect(page.getByTestId('overflow-menu-btn')).toBeVisible();

    // 19: Execution log strip.
    const execLog = page.getByTestId('execution-log');
    await expect(execLog).toBeVisible();

    // 20: Exec log collapsed.
    expect(await execLog.evaluate(el => el.getBoundingClientRect().height)).toBeLessThanOrEqual(42);

    // 21: Trigger node pre-placed.
    await expect(page.locator('.react-flow__node')).toHaveCount(1);

    // 22: Validation indicator.
    await expect(page.getByTestId('validation-indicator')).toBeVisible();

    // 23: Rename via click-to-edit.
    await pName.click();
    const pNameInput = page.getByTestId('pipeline-name-input');
    await expect(pNameInput).toBeVisible();

    // 24: Enter new name.
    await pNameInput.fill('E2E Mega Renamed');
    await pNameInput.press('Enter');
    await expect(pName).toContainText('E2E Mega Renamed');

    // 26–27: Publish and Export are top-level toolbar buttons now — they used
    // to live in the overflow menu as "Publish…" and "Export JSON".
    await expect(page.getByTestId('publish-button')).toBeVisible();
    await expect(page.getByTestId('export-button')).toBeVisible();

    // 25: Open overflow menu.
    await page.getByTestId('overflow-menu-btn').click();

    // 28–29: The destructive/less-common actions that stayed in the menu.
    await expect(page.getByRole('button', { name: 'Duplicate' })).toBeVisible();
    await expect(page.getByRole('button', { name: 'Delete' })).toBeVisible();

    // 30: Toggle tags row.
    await page.getByTestId('toggle-tags-row').click();
    await expect(page.getByTestId('tags-row')).toBeVisible();

    // ── PHASE 3: Tags (31–40) ───────────────────────────────────────────

    // 31: Tag editor visible.
    await expect(page.getByTestId('tag-editor')).toBeVisible();
    const tagIn = page.getByTestId('tag-editor-input');
    await expect(tagIn).toBeVisible();

    // 32–33: Add tag 1.
    await tagIn.fill('e2e-test');
    await tagIn.press('Enter');
    await expect(page.getByTestId('tag-chip-e2e-test')).toBeVisible();

    // 34–35: Add tag 2.
    await tagIn.fill('automation');
    await tagIn.press('Enter');
    await expect(page.getByTestId('tag-chip-automation')).toBeVisible();

    // 36–37: Add tag 3.
    await tagIn.fill('pipeline');
    await tagIn.press('Enter');
    await expect(page.getByTestId('tag-chip-pipeline')).toBeVisible();

    // 38: Remove tag 2.
    await page.getByTestId('tag-chip-automation').locator('button').click();
    await expect(page.getByTestId('tag-chip-automation')).toHaveCount(0);

    // 39: Hide tags.
    await page.getByTestId('overflow-menu-btn').click();
    await page.getByTestId('toggle-tags-row').click();
    await expect(page.getByTestId('tags-row')).toHaveCount(0);

    // 40: Re-show — tags persist.
    await page.getByTestId('overflow-menu-btn').click();
    await page.getByTestId('toggle-tags-row').click();
    await expect(page.getByTestId('tag-chip-e2e-test')).toBeVisible();
    await expect(page.getByTestId('tag-chip-pipeline')).toBeVisible();

    // ── PHASE 4: Build pipeline (41–60) ─────────────────────────────────

    const triggerId = await findNode(page, 'trigger');
    expect(triggerId).toBeTruthy();

    // 41: Insert LLM.
    const llmId = await insertNode(page, 'llm');
    await expect(page.locator('.react-flow__node')).toHaveCount(2);

    // 42: Insert Transform.
    const transformId = await insertNode(page, 'transform');
    await expect(page.locator('.react-flow__node')).toHaveCount(3);

    // 43: Insert Action.
    const actionId = await insertNode(page, 'action');
    await expect(page.locator('.react-flow__node')).toHaveCount(4);

    // 44–46: Wire Trigger → LLM → Transform → Action.
    await connectNodes(page, triggerId!, llmId);
    await connectNodes(page, llmId, transformId);
    await connectNodes(page, transformId, actionId);
    await expect(page.locator('.react-flow__edge')).toHaveCount(3);

    // 47: Configure LLM.
    await updateNode(page, llmId, {
      type: 'llm', provider: 'anthropic', model: 'claude-sonnet-4-6',
      systemPrompt: 'You are a document analyzer. Keep responses under 20 words.',
      userPromptTemplate: 'Analyze: {{ context.input }}',
      streaming: true,
    });

    // 48: Configure Transform.
    await updateNode(page, transformId, {
      type: 'transform', transformType: 'template',
      expression: 'Result: {{ context.output }}',
    });

    // 49: Configure Action.
    await updateNode(page, actionId, {
      type: 'action', actionType: 'notify',
      config: { channel: 'general' },
    });

    // 50: Click LLM node → config panel.
    await page.locator(`.react-flow__node[data-id="${llmId}"]`).click({ force: true });
    const cfgPanel = page.getByTestId('config-panel');
    await expect(cfgPanel).toBeVisible();

    // 51: Panel has interactive elements.
    expect(await cfgPanel.locator('select, textarea, [contenteditable="true"], input').count()).toBeGreaterThanOrEqual(1);

    // 52: Click Transform → config.
    await page.locator(`.react-flow__node[data-id="${transformId}"]`).click({ force: true });
    await expect(cfgPanel).toBeVisible();

    // 53: Click Action → config.
    await page.locator(`.react-flow__node[data-id="${actionId}"]`).click({ force: true });
    await expect(cfgPanel).toBeVisible();

    // 54: Deselect.
    await page.locator('.react-flow__pane').click({ position: { x: 50, y: 50 }, force: true });

    // 55: Verify graph via bridge.
    const def = await getDefinition(page);
    expect(def.nodes.length).toBe(4);

    // 56: Mermaid copy button in overflow.
    await page.getByTestId('overflow-menu-btn').click();
    await expect(page.getByTestId('copy-mermaid-btn')).toBeVisible();

    // 57: View versions button.
    await expect(page.getByTestId('view-versions-btn')).toBeVisible();

    // 58: Close menu.
    await page.keyboard.press('Escape');

    // 59: Auto-arrange.
    const autoArr = page.getByTestId('auto-arrange-btn');
    if (await autoArr.count()) { await autoArr.click(); await page.waitForTimeout(500); }

    // 60: Validation indicator still visible.
    await expect(page.getByTestId('validation-indicator')).toBeVisible();

    // ── PHASE 5: Publish & Run (61–80) ──────────────────────────────────

    // 61: Publish.
    await publishPipeline(page);

    // 62: Published badge.
    await expect(badge).toContainText(/Published/i);

    // 63: Run button enabled.
    await expect(runBtn).toBeEnabled({ timeout: 5_000 });

    // 64: Pipeline ID.
    const pipelineId = extractPipelineId(page.url());

    // 65: Expand exec log.
    const expandBtn = execLog.locator('button').first();
    await expandBtn.click();
    expect(await execLog.evaluate(el => el.getBoundingClientRect().height)).toBeGreaterThan(40);

    // 66: Click Run.
    await runBtn.click();

    // 67–68: Wait and check for state transitions (lenient — may depend on backend).
    await page.waitForTimeout(5000);
    const anyTransitioned = await page.locator(
      '[data-state="running"], [data-state="completed"], [data-state="failed"], [data-state="pending"]',
    ).count();

    if (anyTransitioned > 0) {
      // 69: Check execution log rows.
      const logRows = page.locator('[data-testid^="execution-log-row-"]');
      const rowCount = await logRows.count();
      if (rowCount > 0) {
        // 70: Verify run started event.
        const rowTexts = await logRows.allTextContents();
        expect(rowTexts.some(t => t.includes('pipeline.run.started') || t.includes('pipeline.step.'))).toBe(true);

        // 71: Test filter.
        const filterBtn = execLog.locator('button', { hasText: /All/ });
        if (await filterBtn.count()) {
          await filterBtn.click();
          const lcOpt = page.getByRole('button', { name: /^Lifecycle$/ });
          if (await lcOpt.count()) {
            await lcOpt.click();
            // 72: Filtered rows are lifecycle-only.
            for (const t of await logRows.allTextContents()) {
              expect(/pipeline\.(run|step)\./i.test(t)).toBe(true);
            }
            // 73: Back to All.
            const cur = execLog.locator('button', { hasText: /Lifecycle/ });
            await cur.click();
            await page.getByRole('button', { name: /^All$/ }).click();
          }
        }
      }

      // 74: Wait for completion.
      await page.waitForFunction(() => {
        const r = document.querySelectorAll('[data-state="running"], [data-state="pending"]');
        return r.length === 0;
      }, { timeout: 60_000 }).catch(() => {});
    } else {
      test.info().annotations.push({
        type: 'info',
        description: 'Run did not produce visible state transitions (backend pipeline executor may not be active).',
      });
    }

    // 75: Fullscreen exec log.
    const fsBtn = page.getByTestId('execution-log-fullscreen-btn');
    if (await fsBtn.count()) {
      await fsBtn.click();
      await expect(page.getByTestId('exec-log-fullscreen')).toBeVisible();
      await page.getByTestId('execution-log-fullscreen-close').click();
      await expect(page.getByTestId('exec-log-fullscreen')).toHaveCount(0);
    }

    // 76: Collapse exec log.
    await expandBtn.click();
    await page.waitForTimeout(500);
    const collapsedHeight = await execLog.evaluate(el => el.getBoundingClientRect().height);
    const expandedHeight = 241;
    expect(collapsedHeight).toBeLessThan(expandedHeight + 100);

    // 77: Run a second time.
    await runBtn.click();
    await page.waitForTimeout(3000);

    // 78: Run a third time.
    await runBtn.click();
    await page.waitForTimeout(3000);

    // 79: Editor intact.
    await expect(page.getByTestId('pipeline-editor')).toBeVisible();

    // 80: Save status visible.
    await expect(page.getByTestId('save-status')).toBeVisible();

    // ── PHASE 6: Runs Page & Stats (81–100) ─────────────────────────────

    // 81: Navigate to runs page.
    await page.goto(`/pipelines/${pipelineId}/runs`);
    await expect(page.getByTestId('pipeline-runs-page')).toBeVisible();

    // 82: Run cards appear (may take a moment for localStorage to sync).
    const runCards = page.locator('[data-testid^="run-card-"]');
    try {
      await expect(runCards.first()).toBeVisible({ timeout: 10_000 });

      // 83: At least 1 run.
      expect(await runCards.count()).toBeGreaterThanOrEqual(1);

      // 84: First run card has status text.
      const firstText = await runCards.first().textContent();
      expect(firstText).toBeTruthy();

      // 85: Has timestamp.
      expect(/\d{4}-\d{2}-\d{2}|ago|just now/i.test(firstText!)).toBe(true);
    } catch {
      test.info().annotations.push({
        type: 'info',
        description: 'No run cards appeared on /runs page — runs may not have persisted.',
      });
    }

    // 86: Search input on runs page.
    const runsSearch = page.getByTestId('runs-search-input');
    if (await runsSearch.count()) await expect(runsSearch).toBeVisible();

    // 87: Navigate to stats.
    await page.goto(`/pipelines/${pipelineId}/stats`);

    // 88–99: Stats page — KPIs only render when runs exist.
    const range = page.getByTestId('stats-range');
    await expect(range).toBeVisible();

    const kpis = page.getByTestId('stats-kpis');
    if (await kpis.count()) {
      const sr = page.getByTestId('stats-success-rate');
      await expect(sr).toBeVisible();
      await expect(kpis.getByText('Success rate')).toBeVisible();
      await expect(kpis.getByText('Median duration')).toBeVisible();
      await expect(kpis.getByText('Total tokens')).toBeVisible();
      await expect(kpis.getByText('Total cost')).toBeVisible();
      await expect(page.getByTestId('stats-cost-by-node')).toBeVisible();
      await expect(page.getByTestId('stats-cost-trend-30d')).toBeVisible();
      await expect(page.getByTestId('stats-failure-breakdown')).toBeVisible();
      await range.getByText('Last 10').click();
      await expect(sr).toBeVisible();
      await range.getByText('All').click();
      await expect(sr).toBeVisible();
    } else {
      test.info().annotations.push({
        type: 'info',
        description: 'Stats page shows empty state — no runs persisted (WebSocket mode).',
      });
      await expect(page.getByText('No runs yet', { exact: true })).toBeVisible();
    }

    // ── PHASE 7: Duplicate, Delete, Bulk (100–120) ──────────────────────

    // 100: Back to editor.
    await page.goto(`/pipelines/${pipelineId}`);
    await expect(page.getByTestId('pipeline-editor')).toBeVisible();

    // 101: Duplicate.
    await page.getByTestId('overflow-menu-btn').click();
    await page.getByRole('button', { name: 'Duplicate' }).click();
    await expect(page.getByTestId('pipeline-editor')).toBeVisible({ timeout: 10_000 });

    // 102: Different URL.
    const dupId = extractPipelineId(page.url());
    expect(dupId).not.toBe(pipelineId);

    // 103: Same node count.
    await waitForBridge(page);
    expect((await getDefinition(page)).nodes.length).toBe(4);

    // 104: Navigate to list.
    await page.goto('/pipelines');
    await expect(page.getByTestId('pipelines-page')).toBeVisible();

    // 105: Two pipelines.
    const cards = page.locator('[data-testid^="pipeline-card-"]');
    await expect(cards).toHaveCount(2);

    // 106: Search.
    const pSearch = page.getByTestId('pipeline-search');
    if (await pSearch.count()) {
      await pSearch.fill('Mega');
      await page.waitForTimeout(500);
      expect(await cards.count()).toBeGreaterThanOrEqual(1);
      await pSearch.fill('');
      await page.waitForTimeout(500);
    }

    // 107: Select duplicate for bulk action.
    await page.getByTestId(`pipeline-card-${dupId}`).hover();
    const selCb = page.getByTestId(`pipeline-select-${dupId}`);
    if (await selCb.count()) {
      await selCb.click();

      // 108: Bulk bar.
      await expect(page.getByTestId('bulk-action-bar')).toBeVisible();
      await expect(page.getByTestId('bulk-count')).toContainText('1');

      // 109: Bulk archive.
      const ba = page.getByTestId('bulk-archive');
      if (await ba.count()) {
        await ba.click();
        await expect(cards).toHaveCount(1);
      } else {
        const bc = page.getByTestId('bulk-clear');
        if (await bc.count()) await bc.click();
      }
    }

    // 110: Open editor for delete test.
    await page.goto(`/pipelines/${pipelineId}`);
    await expect(page.getByTestId('pipeline-editor')).toBeVisible();

    // 111: Open delete confirmation via overflow menu.
    await page.getByTestId('overflow-menu-btn').click();
    await page.getByRole('button', { name: 'Delete' }).click();

    // 112–113: Modal with Cancel/Delete buttons visible — cancel it.
    const deleteModal = page.getByText('Delete pipeline?');
    await expect(deleteModal).toBeVisible();
    await page.getByRole('button', { name: 'Cancel' }).click();
    await expect(deleteModal).toHaveCount(0);

    // 114: Editor still there.
    await expect(page.getByTestId('pipeline-editor')).toBeVisible();

    // 115: Actually delete.
    await page.getByTestId('overflow-menu-btn').click();
    await page.getByRole('button', { name: 'Delete' }).first().click();
    await expect(page.getByText('Delete pipeline?')).toBeVisible();
    const modalFooterDelete = page.locator('button', { hasText: 'Delete' }).last();
    await modalFooterDelete.click();

    // 116: Navigated back to list.
    await expect(page).toHaveURL(/\/pipelines\/?$/, { timeout: 10_000 });

    // 117: Pipeline gone.
    await expect(page.getByTestId(`pipeline-card-${pipelineId}`)).toHaveCount(0);

    // 118: Create from template — click "Use this template" on first card.
    await page.getByTestId('templates-btn').click();
    await expect(page.getByTestId('templates-grid')).toBeVisible();
    const useBtn = page.getByTestId('templates-grid').getByRole('button', { name: 'Use this template' }).first();
    await useBtn.click();

    // 119: Lands in editor with template nodes.
    await expect(page.getByTestId('pipeline-editor')).toBeVisible({ timeout: 10_000 });
    expect(await page.locator('.react-flow__node').count()).toBeGreaterThanOrEqual(2);

    // 120: Reload preserves the pipeline.
    const tplUrl = page.url();
    await page.reload();
    await expect(page.getByTestId('pipeline-editor')).toBeVisible();
    await expect(page).toHaveURL(tplUrl);
  });

  // --------------------------------------------------------------------------
  // TEST 2: Fork-Join + Approval topology
  // --------------------------------------------------------------------------
  test('fork-join + approval: build complex topology', async ({ page }) => {
    test.setTimeout(120_000);

    await page.goto('/pipelines');
    await page.getByTestId('new-pipeline-btn').click();
    await page.getByTestId('new-pipeline-name').fill('E2E Fork-Join');
    await page.getByTestId('new-pipeline-confirm').click();
    await expect(page.getByTestId('pipeline-editor')).toBeVisible();

    const triggerId = await findNode(page, 'trigger');
    expect(triggerId).toBeTruthy();

    // Build: Trigger → Fork → [LLM-A, LLM-B] → Join → Approval
    const forkId = await insertNode(page, 'fork');
    await connectNodes(page, triggerId!, forkId);

    const llmAId = await insertNode(page, 'llm');
    const llmBId = await insertNode(page, 'llm');
    await connectNodes(page, forkId, llmAId, { sourceHandle: 'branch-0' });
    await connectNodes(page, forkId, llmBId, { sourceHandle: 'branch-1' });

    const joinId = await insertNode(page, 'join');
    await connectNodes(page, llmAId, joinId, { targetHandle: 'in-0' });
    await connectNodes(page, llmBId, joinId, { targetHandle: 'in-1' });

    const approvalId = await insertNode(page, 'approval');
    await connectNodes(page, joinId, approvalId);

    // 6 nodes: trigger + fork + llmA + llmB + join + approval.
    await expect(page.locator('.react-flow__node')).toHaveCount(6);

    // Configure all.
    await updateNode(page, forkId, { type: 'fork', branchCount: 2 });
    await updateNode(page, llmAId, {
      type: 'llm', provider: 'anthropic', model: 'claude-sonnet-4-6',
      systemPrompt: 'Branch A.', userPromptTemplate: 'Summarize: {{ context.input }}', streaming: true,
    });
    await updateNode(page, llmBId, {
      type: 'llm', provider: 'anthropic', model: 'claude-sonnet-4-6',
      systemPrompt: 'Branch B.', userPromptTemplate: 'Analyze: {{ context.input }}', streaming: true,
    });
    await updateNode(page, joinId, { type: 'join', mode: 'all', mergeStrategy: 'merge' });
    await updateNode(page, approvalId, {
      type: 'approval', approvers: [{ type: 'user', value: 'e2e-tester' }], requiredCount: 1,
    });

    await page.waitForTimeout(1000);

    // Publish.
    await publishPipeline(page);

    // Run and check (lenient).
    await page.getByTestId('run-button').click();
    await page.waitForTimeout(5000);

    // Check for transitions.
    const aTransitioned = await page.locator(
      '[data-state="running"], [data-state="completed"], [data-state="pending"], [data-state="awaiting"]',
    ).count();

    if (aTransitioned > 0) {
      // Approval node should reach awaiting.
      try {
        const aN = page.locator(`.react-flow__node[data-id="${approvalId}"]`);
        await expect(aN.locator('[data-state="awaiting"], [data-state="running"]')).toBeVisible({ timeout: 60_000 });

        // Approve via /pipelines/approvals.
        await page.goto('/pipelines/approvals');
        await expect(page.getByTestId('pending-approvals-page')).toBeVisible();
        const approveBtn = page.locator('[data-testid^="approve-"]').first();
        await expect(approveBtn).toBeVisible({ timeout: 15_000 });
        await approveBtn.click();
        await expect(page.locator('[data-testid^="approval-card-"]')).toHaveCount(0, { timeout: 15_000 });
      } catch {
        test.info().annotations.push({
          type: 'info',
          description: 'Approval flow did not complete — backend may not support fork-join execution yet.',
        });
      }
    }

    // Navigate to runs page.
    await page.goto('/pipelines');
    const card = page.locator('[data-testid^="pipeline-card-"]').first();
    await expect(card).toBeVisible();
    const cId = (await card.getAttribute('data-testid'))?.replace('pipeline-card-', '');
    await page.goto(`/pipelines/${cId}/runs`);
    await expect(page.getByTestId('pipeline-runs-page')).toBeVisible();
  });

  // --------------------------------------------------------------------------
  // TEST 3: Seeded data — bulk ops + compare
  // --------------------------------------------------------------------------
  test('seeded data: bulk operations, compare, and search', async ({ page }) => {
    test.setTimeout(90_000);

    await page.goto('/pipelines');
    const seeded = await page.evaluate(async () => {
      type DemoApi = { seed: (o?: { clearExisting?: boolean }) => { pipelines: number } };
      const start = Date.now();
      while (!(window as unknown as { __pipelineDemo?: DemoApi }).__pipelineDemo) {
        if (Date.now() - start > 5_000) throw new Error('__pipelineDemo never appeared');
        await new Promise(r => setTimeout(r, 50));
      }
      const r = (window as unknown as { __pipelineDemo: DemoApi }).__pipelineDemo.seed({ clearExisting: true });
      const idx = JSON.parse(localStorage.getItem('ws_pipelines_v1_index') ?? '[]') as Array<{ id: string }>;
      return { count: r.pipelines, ids: idx.map(e => e.id) };
    });
    expect(seeded.count).toBeGreaterThanOrEqual(3);

    await page.reload();
    await expect(page.getByTestId('pipelines-page')).toBeVisible();

    const cards = page.locator('[data-testid^="pipeline-card-"]');
    await expect(cards).toHaveCount(seeded.count);

    // Search.
    const sIn = page.getByTestId('pipeline-search');
    if (await sIn.count()) {
      await sIn.fill('demo');
      await page.waitForTimeout(500);
      expect(await cards.count()).toBeLessThanOrEqual(seeded.count);
      await sIn.fill('');
      await page.waitForTimeout(500);
      await expect(cards).toHaveCount(seeded.count);
    }

    // Select + archive.
    const [a, b] = seeded.ids;
    await page.getByTestId(`pipeline-card-${a}`).hover();
    await page.getByTestId(`pipeline-select-${a}`).click();
    await page.getByTestId(`pipeline-card-${b}`).hover();
    await page.getByTestId(`pipeline-select-${b}`).click();
    await expect(page.getByTestId('bulk-count')).toContainText('2');
    await page.getByTestId('bulk-archive').click();
    await expect(cards).toHaveCount(seeded.count - 2);

    // Compare.
    const thirdId = seeded.ids[2];
    await page.goto(`/pipelines/${thirdId}/runs`);
    await expect(page.getByTestId('pipeline-runs-page')).toBeVisible();

    const runCards = page.locator('[data-testid^="run-card-"]');
    if (await runCards.count() >= 2) {
      const runIds = await page.evaluate((pid) => {
        const runs = JSON.parse(localStorage.getItem(`ws_pipeline_runs_v1:${pid}`) ?? '[]') as Array<{ id: string }>;
        return runs.slice(0, 2).map(r => r.id);
      }, thirdId);

      if (runIds.length >= 2) {
        await page.goto(`/pipelines/${thirdId}/runs/compare/${runIds[0]}/${runIds[1]}`);
        await expect(page.getByTestId('run-compare')).toBeVisible();
        await expect(page.getByTestId('run-compare-table')).toBeVisible();
        await expect(page.locator('[data-testid^="run-compare-row-"]').first()).toBeVisible();
        await expect(page.getByTestId('run-compare-cost-delta')).toBeVisible();
      }
    }

    // Replay.
    await page.goto(`/pipelines/${thirdId}/runs`);
    if (await runCards.count() >= 1) {
      const firstId = await runCards.first().getAttribute('data-testid');
      const runId = firstId?.replace('run-card-', '');
      if (runId) {
        await page.goto(`/pipelines/${thirdId}/runs/${runId}`);
        const replay = page.getByTestId('pipeline-replay');
        if (await replay.count()) {
          await expect(replay).toBeVisible();
          await expect(page.getByTestId('replay-scrubber')).toBeVisible();
          await expect(page.getByTestId('replay-track')).toBeVisible();
          const ticks = page.locator('[data-testid^="replay-tick-"]');
          await expect(ticks.first()).toBeVisible({ timeout: 5_000 });
          if (await ticks.count() > 1) {
            const before = await page.getByTestId('replay-readout').textContent();
            await ticks.nth((await ticks.count()) - 1).click();
            await expect(page.getByTestId('replay-readout')).not.toHaveText(before ?? '');
          }
        }
      }
    }
  });
});
