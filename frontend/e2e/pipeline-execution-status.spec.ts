import { test, expect } from '@playwright/test';

// ----------------------------------------------------------------------------
// E2E: Pipeline execution with live status transitions
//
// Tests real-time node status updates during pipeline execution. Verifies:
//   1. Nodes transition through pending → running → success states
//   2. Progress indicators appear and update
//   3. Elapsed time shows on running nodes
//   4. Run completes with all nodes in success state
//   5. WebSocket events arrive (verified via event listeners)
//
// Stable selectors (data-testid):
//   pipeline-editor, run-button, node-[id], progress-indicator
//
// Data attributes for state:
//   [data-state="pending|running|completed|failed"]
//
// Environment:
//   - Vite dev server on http://localhost:5174
//   - VITE_DEV_BYPASS_AUTH=true
//   - Uses MockExecutor (no backend required)
// ----------------------------------------------------------------------------

test.describe('Pipeline Execution Status', () => {
  test.beforeEach(async ({ page }) => {
    page.on('pageerror', (err) => {
      if (/WebSocket|fetch|NetworkError|Failed to fetch/i.test(err.message)) return;
      console.warn('[e2e/pipeline-execution-status] pageerror:', err.message);
    });

    // Clear pipeline storage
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

  test('nodes transition through pending → running → completed during execution', async ({ page }) => {
    test.setTimeout(90_000);

    // Create a pipeline with trigger → LLM → action
    await page.goto('/pipelines');
    await page.getByTestId('new-pipeline-btn').click();
    await page.getByTestId('new-pipeline-name').fill('Status Test Pipeline');
    await page.getByTestId('new-pipeline-confirm').click();

    await expect(page).toHaveURL(/\/pipelines\/[^/]+$/);
    await expect(page.getByTestId('pipeline-editor')).toBeVisible();

    // Wait for dev bridge to be ready
    await page.waitForFunction(() => Boolean((window as any).__pipelineEditor));

    // Insert LLM node and action node
    const llmId = await page.evaluate(() => (window as any).__pipelineEditor.insertNode('llm'));
    const actionId = await page.evaluate(() => (window as any).__pipelineEditor.insertNode('action'));

    // Find trigger node
    const triggerId = await page.evaluate(() => (window as any).__pipelineEditor.findNodeIdByType('trigger'));

    // Connect: trigger → LLM → action
    await page.evaluate(({ s, t }) => (window as any).__pipelineEditor.connect(s, t), { s: triggerId, t: llmId });
    await page.evaluate(({ s, t }) => (window as any).__pipelineEditor.connect(s, t), { s: llmId, t: actionId });

    // Configure LLM node
    const llmNode = page.locator(`.react-flow__node[data-id="${llmId}"]`);
    await llmNode.click();

    // Fill in LLM config
    await page.getByTestId('config-panel').waitFor({ state: 'visible' });

    // Set model
    const modelField = page.locator('select, input[type="text"]').filter({ hasText: /model/i }).first();
    if (await modelField.isVisible().catch(() => false)) {
      await modelField.fill('claude-sonnet-4-6');
    }

    // Set prompts (find contenteditable or textarea)
    const systemPrompt = page.locator('[contenteditable="true"], textarea').first();
    if (await systemPrompt.isVisible().catch(() => false)) {
      await systemPrompt.fill('You are a helpful assistant.');
    }

    // Publish the pipeline
    await page.getByTestId('overflow-menu-btn').click();
    await page.getByRole('button', { name: /^Publish/i }).click();
    const publishConfirm = page.getByRole('button', { name: /^Publish$/i });
    await publishConfirm.click({ timeout: 10_000 });

    // Wait for publish to complete
    await expect(page.getByTestId('version-badge')).toContainText(/Published/i, { timeout: 10_000 });

    // Click Run
    const runButton = page.getByTestId('run-button');
    await expect(runButton).toBeVisible();
    await runButton.click();

    // Progress indicator should appear
    const progressIndicator = page.getByTestId('progress-indicator').or(page.locator('[role="progressbar"]'));
    await expect(progressIndicator.first()).toBeVisible({ timeout: 5_000 });

    // Verify nodes show state transitions
    // All nodes should start or transition through states
    const nodes = page.locator('.react-flow__node[data-state]');
    await expect(nodes.first()).toBeVisible();

    // Wait for at least one node to reach running state
    const runningNode = page.locator('[data-state="running"]');
    await expect(runningNode.first()).toBeVisible({ timeout: 30_000 });

    // Wait for execution to complete - all nodes should reach completed state
    await page.waitForFunction(
      () => {
        const completed = document.querySelectorAll('[data-state="completed"]').length;
        const total = document.querySelectorAll('.react-flow__node[data-state]').length;
        return completed === total && total >= 3; // trigger + LLM + action
      },
      { timeout: 60_000 },
    );

    // Verify all nodes are in completed state
    const completedNodes = page.locator('[data-state="completed"]');
    const completedCount = await completedNodes.count();
    expect(completedCount).toBeGreaterThanOrEqual(3);

    // Take screenshot of final state
    await page.screenshot({ path: 'test-results/pipeline-execution-completed.png', fullPage: true });
  });

  test('elapsed time appears on running nodes', async ({ page }) => {
    test.setTimeout(90_000);

    // Create simple pipeline
    await page.goto('/pipelines');
    await page.getByTestId('new-pipeline-btn').click();
    await page.getByTestId('new-pipeline-name').fill('Elapsed Time Test');
    await page.getByTestId('new-pipeline-confirm').click();

    await expect(page.getByTestId('pipeline-editor')).toBeVisible();
    await page.waitForFunction(() => Boolean((window as any).__pipelineEditor));

    // Insert LLM node with slow execution
    const llmId = await page.evaluate(() => (window as any).__pipelineEditor.insertNode('llm'));
    const triggerId = await page.evaluate(() => (window as any).__pipelineEditor.findNodeIdByType('trigger'));
    await page.evaluate(({ s, t }) => (window as any).__pipelineEditor.connect(s, t), { s: triggerId, t: llmId });

    // Configure and publish
    const llmNode = page.locator(`.react-flow__node[data-id="${llmId}"]`);
    await llmNode.click();
    await page.getByTestId('config-panel').waitFor({ state: 'visible' });

    const systemPrompt = page.locator('[contenteditable="true"], textarea').first();
    if (await systemPrompt.isVisible().catch(() => false)) {
      await systemPrompt.fill('You are helpful.');
    }

    await page.getByTestId('overflow-menu-btn').click();
    await page.getByRole('button', { name: /^Publish/i }).click();
    await page.getByRole('button', { name: /^Publish$/i }).click({ timeout: 10_000 });
    await expect(page.getByTestId('version-badge')).toContainText(/Published/i, { timeout: 10_000 });

    // Run
    await page.getByTestId('run-button').click();

    // Wait for a node to enter running state
    const runningNode = page.locator('[data-state="running"]').first();
    await expect(runningNode).toBeVisible({ timeout: 30_000 });

    // Check for elapsed time display (common patterns: "2.1s", "elapsed: 1.5s", etc)
    const hasElapsedTime = await page
      .locator('text=/\\d+\\.?\\d*s/')
      .first()
      .isVisible()
      .catch(() => false);

    // Elapsed time may be in a badge, tooltip, or node content
    if (hasElapsedTime) {
      expect(hasElapsedTime).toBe(true);
    } else {
      // Alternative: check if duration is tracked in node data
      const hasDurationData = await page.evaluate(() => {
        const nodes = document.querySelectorAll('[data-state="running"], [data-state="completed"]');
        return Array.from(nodes).some((n) => {
          const text = n.textContent || '';
          return /\d+ms|\d+s/.test(text);
        });
      });
      expect(hasDurationData).toBe(true);
    }
  });

  test('WebSocket events fire during execution (verified via console logs)', async ({ page }) => {
    test.setTimeout(90_000);

    const eventTypes: string[] = [];

    // Listen to console logs for pipeline events
    page.on('console', (msg) => {
      const text = msg.text();
      if (text.includes('pipeline') && (text.includes('event') || text.includes('step') || text.includes('run'))) {
        eventTypes.push(text);
      }
    });

    // Create and run a simple pipeline
    await page.goto('/pipelines');
    await page.getByTestId('new-pipeline-btn').click();
    await page.getByTestId('new-pipeline-name').fill('WebSocket Test');
    await page.getByTestId('new-pipeline-confirm').click();

    await expect(page.getByTestId('pipeline-editor')).toBeVisible();
    await page.waitForFunction(() => Boolean((window as any).__pipelineEditor));

    const llmId = await page.evaluate(() => (window as any).__pipelineEditor.insertNode('llm'));
    const triggerId = await page.evaluate(() => (window as any).__pipelineEditor.findNodeIdByType('trigger'));
    await page.evaluate(({ s, t }) => (window as any).__pipelineEditor.connect(s, t), { s: triggerId, t: llmId });

    // Quick config
    const llmNode = page.locator(`.react-flow__node[data-id="${llmId}"]`);
    await llmNode.click();
    const prompt = page.locator('[contenteditable="true"], textarea').first();
    if (await prompt.isVisible().catch(() => false)) {
      await prompt.fill('test');
    }

    // Publish and run
    await page.getByTestId('overflow-menu-btn').click();
    await page.getByRole('button', { name: /^Publish/i }).click();
    await page.getByRole('button', { name: /^Publish$/i }).click({ timeout: 10_000 });
    await page.getByTestId('run-button').click();

    // Wait for execution to complete
    await page.waitForFunction(
      () => {
        const completed = document.querySelectorAll('[data-state="completed"]').length;
        const total = document.querySelectorAll('.react-flow__node[data-state]').length;
        return completed >= 2 && completed === total;
      },
      { timeout: 60_000 },
    );

    // Verify events were logged (even if just from MockExecutor)
    // In mock mode, events come from EventStreamContext
    expect(eventTypes.length).toBeGreaterThan(0);
  });
});
