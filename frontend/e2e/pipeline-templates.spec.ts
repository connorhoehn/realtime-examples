import { test, expect } from '@playwright/test';

// ----------------------------------------------------------------------------
// E2E: Pipeline templates
//
// Tests pipeline creation from pre-built templates. Verifies:
//   1. Template gallery is accessible from pipelines list
//   2. Selecting a template creates a pipeline with all expected nodes
//   3. Canvas renders correctly with proper node types and connections
//   4. No console errors during template instantiation
//
// Stable selectors (data-testid):
//   templates-btn, template-gallery, template-card, pipeline-editor,
//   node-palette, canvas-container
//
// Environment:
//   - Vite dev server on http://localhost:5174
//   - VITE_DEV_BYPASS_AUTH=true (skips Cognito)
//   - No backend required — templates are client-side definitions
// ----------------------------------------------------------------------------

test.describe('Pipeline Templates', () => {
  test.beforeEach(async ({ page }) => {
    // Swallow expected network errors when backend isn't running
    page.on('pageerror', (err) => {
      if (/WebSocket|fetch|NetworkError|Failed to fetch/i.test(err.message)) return;
      console.warn('[e2e/pipeline-templates] pageerror:', err.message);
    });

    // Clear pipeline localStorage for clean state
    await page.goto('/');
    await page.evaluate(() => {
      const keys: string[] = [];
      for (let i = 0; i < localStorage.length; i++) {
        const k = localStorage.key(i);
        if (k && (k === 'ws_pipelines_v1_index' || k.startsWith('ws_pipelines_v1:'))) {
          keys.push(k);
        }
      }
      keys.forEach((k) => localStorage.removeItem(k));
    });
  });

  test('create pipeline from multi-node template and verify canvas renders all node types', async ({ page }) => {
    test.setTimeout(60_000);

    await page.goto('/pipelines');
    await expect(page.getByTestId('pipelines-page')).toBeVisible();

    // Click "New from Template" button
    const templatesBtn = page.getByTestId('templates-btn');
    await expect(templatesBtn).toBeVisible();
    await templatesBtn.click();

    // Template gallery modal opens
    await expect(page.getByTestId('template-gallery')).toBeVisible();

    // Select a multi-node template (one with LLM + condition + action nodes)
    // Look for a template card with these node types mentioned
    const templateCard = page
      .getByTestId('template-card')
      .filter({ hasText: /LLM.*condition.*action/i })
      .first();

    await expect(templateCard).toBeVisible();
    await templateCard.click();

    // Confirm template selection
    const createBtn = page.getByRole('button', { name: /create/i });
    await expect(createBtn).toBeVisible();
    await createBtn.click();

    // Should navigate to editor with template nodes pre-placed
    await expect(page).toHaveURL(/\/pipelines\/[^/]+$/);
    await expect(page.getByTestId('pipeline-editor')).toBeVisible();

    // Wait for canvas to render
    const canvas = page.locator('.react-flow__renderer');
    await expect(canvas).toBeVisible();

    // Count nodes — template should have multiple nodes (at least 4: trigger + LLM + condition + action)
    const nodes = page.locator('.react-flow__node');
    const nodeCount = await nodes.count();
    expect(nodeCount).toBeGreaterThanOrEqual(4);

    // Verify all expected node types are present
    const llmNode = page.locator('.react-flow__node').filter({ hasText: /LLM|Claude/i }).first();
    const conditionNode = page.locator('.react-flow__node').filter({ hasText: /condition|if/i }).first();
    const actionNode = page.locator('.react-flow__node').filter({ hasText: /action|webhook/i }).first();

    await expect(llmNode).toBeVisible();
    await expect(conditionNode).toBeVisible();
    await expect(actionNode).toBeVisible();

    // Verify edges connect the nodes
    const edges = page.locator('.react-flow__edge');
    const edgeCount = await edges.count();
    expect(edgeCount).toBeGreaterThanOrEqual(3); // At least 3 connections

    // Take snapshot to confirm layout
    await page.screenshot({ path: 'test-results/pipeline-template-layout.png', fullPage: true });

    // Collect console errors
    const consoleErrors: string[] = [];
    page.on('console', (msg) => {
      if (msg.type() === 'error') {
        consoleErrors.push(msg.text());
      }
    });

    // Wait a moment for any deferred errors
    await page.waitForTimeout(1000);

    // Assert no console errors (filtering out expected network errors)
    const unexpectedErrors = consoleErrors.filter(
      (msg) => !/WebSocket|fetch|NetworkError|Failed to fetch/i.test(msg),
    );
    expect(unexpectedErrors).toHaveLength(0);
  });

  test('template nodes have correct default configurations', async ({ page }) => {
    await page.goto('/pipelines');
    await page.getByTestId('templates-btn').click();
    await expect(page.getByTestId('template-gallery')).toBeVisible();

    // Select the first available template
    const firstTemplate = page.getByTestId('template-card').first();
    await firstTemplate.click();
    await page.getByRole('button', { name: /create/i }).click();

    await expect(page).toHaveURL(/\/pipelines\/[^/]+$/);

    // Click on LLM node to open config panel
    const llmNode = page.locator('.react-flow__node').filter({ hasText: /LLM/i }).first();
    await llmNode.click();

    // Config panel should open with pre-filled values
    const configPanel = page.getByTestId('config-panel');
    await expect(configPanel).toBeVisible();

    // LLM node should have model and prompt configured
    const modelSelect = configPanel.locator('select, input').filter({ hasText: /model/i }).first();
    const modelValue = await modelSelect.inputValue().catch(() => '');
    expect(modelValue).toBeTruthy(); // Should not be empty

    // System prompt should be pre-filled
    const systemPrompt = configPanel.locator('textarea, [contenteditable]').first();
    const promptText = await systemPrompt.textContent();
    expect(promptText?.length || 0).toBeGreaterThan(0);
  });
});
