import { test, expect } from '@playwright/test';

// ----------------------------------------------------------------------------
// E2E: Condition node branching
//
// Tests conditional logic in pipelines with true/false path execution. Verifies:
//   1. Condition node with true-path input: only true branch executes
//   2. False-branch nodes remain skipped/pending
//   3. Condition node with false-path input: only false branch executes
//   4. True-branch nodes remain skipped when condition is false
//   5. Downstream nodes after branches execute correctly
//
// Stable selectors (data-testid):
//   pipeline-editor, config-panel, run-button
//
// Data attributes:
//   [data-state="completed|skipped|pending"]
//
// Environment:
//   - Vite dev server on http://localhost:5174
//   - VITE_DEV_BYPASS_AUTH=true
//   - Uses MockExecutor
// ----------------------------------------------------------------------------

test.describe('Condition Node Branching', () => {
  test.beforeEach(async ({ page }) => {
    page.on('pageerror', (err) => {
      if (/WebSocket|fetch|NetworkError|Failed to fetch/i.test(err.message)) return;
      console.warn('[e2e/pipeline-condition-branching] pageerror:', err.message);
    });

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

  test('condition true: true-branch executes, false-branch skipped', async ({ page }) => {
    test.setTimeout(90_000);

    // Create pipeline: trigger → condition → [true: action1, false: action2]
    await page.goto('/pipelines');
    await page.getByTestId('new-pipeline-btn').click();
    await page.getByTestId('new-pipeline-name').fill('Condition True Test');
    await page.getByTestId('new-pipeline-confirm').click();

    await expect(page.getByTestId('pipeline-editor')).toBeVisible();
    await page.waitForFunction(() => Boolean((window as any).__pipelineEditor));

    // Insert nodes
    const conditionId = await page.evaluate(() => (window as any).__pipelineEditor.insertNode('condition'));
    const action1Id = await page.evaluate(() => (window as any).__pipelineEditor.insertNode('action'));
    const action2Id = await page.evaluate(() => (window as any).__pipelineEditor.insertNode('action'));
    const triggerId = await page.evaluate(() => (window as any).__pipelineEditor.findNodeIdByType('trigger'));

    // Connect: trigger → condition
    await page.evaluate(({ s, t }) => (window as any).__pipelineEditor.connect(s, t), { s: triggerId, t: conditionId });

    // Connect: condition --true--> action1
    await page.evaluate(({ s, t }) => (window as any).__pipelineEditor.connect(s, t, { sourceHandle: 'true' }), {
      s: conditionId,
      t: action1Id,
    });

    // Connect: condition --false--> action2
    await page.evaluate(({ s, t }) => (window as any).__pipelineEditor.connect(s, t, { sourceHandle: 'false' }), {
      s: conditionId,
      t: action2Id,
    });

    // Configure condition node with expression that evaluates to true
    const conditionNode = page.locator(`.react-flow__node[data-id="${conditionId}"]`);
    await conditionNode.click();

    const configPanel = page.getByTestId('config-panel');
    await expect(configPanel).toBeVisible();

    // Set condition expression to always true (e.g., "1 === 1" or "true")
    const expressionField = configPanel.locator('textarea, input[type="text"], [contenteditable="true"]').filter({ hasText: /expression|condition/i }).first();
    if (await expressionField.isVisible().catch(() => false)) {
      await expressionField.fill('1 === 1');
    } else {
      // Try any text input
      const anyInput = configPanel.locator('textarea, input[type="text"], [contenteditable="true"]').first();
      if (await anyInput.isVisible().catch(() => false)) {
        await anyInput.fill('1 === 1');
      }
    }

    // Publish
    await page.getByTestId('overflow-menu-btn').click();
    await page.getByRole('button', { name: /^Publish/i }).click();
    await page.getByRole('button', { name: /^Publish$/i }).click({ timeout: 10_000 });
    await expect(page.getByTestId('version-badge')).toContainText(/Published/i, { timeout: 10_000 });

    // Run
    await page.getByTestId('run-button').click();

    // Wait for execution to complete
    await page.waitForFunction(
      ({ cond, a1, a2 }) => {
        const condNode = document.querySelector(`[data-id="${cond}"]`);
        const a1Node = document.querySelector(`[data-id="${a1}"]`);
        const a2Node = document.querySelector(`[data-id="${a2}"]`);
        return (
          condNode?.getAttribute('data-state') === 'completed' &&
          a1Node?.getAttribute('data-state') === 'completed' &&
          (a2Node?.getAttribute('data-state') === 'skipped' || a2Node?.getAttribute('data-state') === 'pending')
        );
      },
      { conditionId, action1Id, action2Id },
      { timeout: 60_000 },
    );

    // Verify: condition completed, true-branch (action1) completed, false-branch (action2) skipped
    const condNode = page.locator(`[data-id="${conditionId}"]`);
    const a1Node = page.locator(`[data-id="${action1Id}"]`);
    const a2Node = page.locator(`[data-id="${action2Id}"]`);

    await expect(condNode).toHaveAttribute('data-state', 'completed');
    await expect(a1Node).toHaveAttribute('data-state', 'completed');

    const a2State = await a2Node.getAttribute('data-state');
    expect(['skipped', 'pending']).toContain(a2State);

    await page.screenshot({ path: 'test-results/condition-true-branch.png', fullPage: true });
  });

  test('condition false: false-branch executes, true-branch skipped', async ({ page }) => {
    test.setTimeout(90_000);

    // Create pipeline with same structure
    await page.goto('/pipelines');
    await page.getByTestId('new-pipeline-btn').click();
    await page.getByTestId('new-pipeline-name').fill('Condition False Test');
    await page.getByTestId('new-pipeline-confirm').click();

    await expect(page.getByTestId('pipeline-editor')).toBeVisible();
    await page.waitForFunction(() => Boolean((window as any).__pipelineEditor));

    const conditionId = await page.evaluate(() => (window as any).__pipelineEditor.insertNode('condition'));
    const action1Id = await page.evaluate(() => (window as any).__pipelineEditor.insertNode('action'));
    const action2Id = await page.evaluate(() => (window as any).__pipelineEditor.insertNode('action'));
    const triggerId = await page.evaluate(() => (window as any).__pipelineEditor.findNodeIdByType('trigger'));

    await page.evaluate(({ s, t }) => (window as any).__pipelineEditor.connect(s, t), { s: triggerId, t: conditionId });
    await page.evaluate(({ s, t }) => (window as any).__pipelineEditor.connect(s, t, { sourceHandle: 'true' }), {
      s: conditionId,
      t: action1Id,
    });
    await page.evaluate(({ s, t }) => (window as any).__pipelineEditor.connect(s, t, { sourceHandle: 'false' }), {
      s: conditionId,
      t: action2Id,
    });

    // Configure condition to false
    const conditionNode = page.locator(`.react-flow__node[data-id="${conditionId}"]`);
    await conditionNode.click();

    const configPanel = page.getByTestId('config-panel');
    const expressionField = configPanel.locator('textarea, input[type="text"], [contenteditable="true"]').first();
    if (await expressionField.isVisible().catch(() => false)) {
      await expressionField.fill('1 === 2'); // Always false
    }

    // Publish and run
    await page.getByTestId('overflow-menu-btn').click();
    await page.getByRole('button', { name: /^Publish/i }).click();
    await page.getByRole('button', { name: /^Publish$/i }).click({ timeout: 10_000 });
    await page.getByTestId('run-button').click();

    // Wait for execution
    await page.waitForFunction(
      ({ cond, a1, a2 }) => {
        const condNode = document.querySelector(`[data-id="${cond}"]`);
        const a1Node = document.querySelector(`[data-id="${a1}"]`);
        const a2Node = document.querySelector(`[data-id="${a2}"]`);
        return (
          condNode?.getAttribute('data-state') === 'completed' &&
          (a1Node?.getAttribute('data-state') === 'skipped' || a1Node?.getAttribute('data-state') === 'pending') &&
          a2Node?.getAttribute('data-state') === 'completed'
        );
      },
      { conditionId, action1Id, action2Id },
      { timeout: 60_000 },
    );

    // Verify: condition completed, false-branch (action2) completed, true-branch (action1) skipped
    const condNode = page.locator(`[data-id="${conditionId}"]`);
    const a1Node = page.locator(`[data-id="${action1Id}"]`);
    const a2Node = page.locator(`[data-id="${action2Id}"]`);

    await expect(condNode).toHaveAttribute('data-state', 'completed');
    await expect(a2Node).toHaveAttribute('data-state', 'completed');

    const a1State = await a1Node.getAttribute('data-state');
    expect(['skipped', 'pending']).toContain(a1State);

    await page.screenshot({ path: 'test-results/condition-false-branch.png', fullPage: true });
  });

  test('downstream nodes after branches execute correctly', async ({ page }) => {
    test.setTimeout(90_000);

    // Create pipeline: trigger → condition → [true: action1, false: action2] → joinAction
    await page.goto('/pipelines');
    await page.getByTestId('new-pipeline-btn').click();
    await page.getByTestId('new-pipeline-name').fill('Condition Downstream Test');
    await page.getByTestId('new-pipeline-confirm').click();

    await expect(page.getByTestId('pipeline-editor')).toBeVisible();
    await page.waitForFunction(() => Boolean((window as any).__pipelineEditor));

    const conditionId = await page.evaluate(() => (window as any).__pipelineEditor.insertNode('condition'));
    const action1Id = await page.evaluate(() => (window as any).__pipelineEditor.insertNode('action'));
    const action2Id = await page.evaluate(() => (window as any).__pipelineEditor.insertNode('action'));
    const joinActionId = await page.evaluate(() => (window as any).__pipelineEditor.insertNode('action'));
    const triggerId = await page.evaluate(() => (window as any).__pipelineEditor.findNodeIdByType('trigger'));

    await page.evaluate(({ s, t }) => (window as any).__pipelineEditor.connect(s, t), { s: triggerId, t: conditionId });
    await page.evaluate(({ s, t }) => (window as any).__pipelineEditor.connect(s, t, { sourceHandle: 'true' }), {
      s: conditionId,
      t: action1Id,
    });
    await page.evaluate(({ s, t }) => (window as any).__pipelineEditor.connect(s, t, { sourceHandle: 'false' }), {
      s: conditionId,
      t: action2Id,
    });

    // Connect both branches to joinAction
    await page.evaluate(({ s, t }) => (window as any).__pipelineEditor.connect(s, t), { s: action1Id, t: joinActionId });
    await page.evaluate(({ s, t }) => (window as any).__pipelineEditor.connect(s, t), { s: action2Id, t: joinActionId });

    // Configure condition to true
    const conditionNode = page.locator(`.react-flow__node[data-id="${conditionId}"]`);
    await conditionNode.click();
    const expressionField = page.getByTestId('config-panel').locator('textarea, input, [contenteditable="true"]').first();
    if (await expressionField.isVisible().catch(() => false)) {
      await expressionField.fill('true');
    }

    // Publish and run
    await page.getByTestId('overflow-menu-btn').click();
    await page.getByRole('button', { name: /^Publish/i }).click();
    await page.getByRole('button', { name: /^Publish$/i }).click({ timeout: 10_000 });
    await page.getByTestId('run-button').click();

    // Wait for execution - joinAction should execute after true branch completes
    await page.waitForFunction(
      ({ join }) => {
        const joinNode = document.querySelector(`[data-id="${join}"]`);
        return joinNode?.getAttribute('data-state') === 'completed';
      },
      { joinActionId },
      { timeout: 60_000 },
    );

    // Verify downstream node executed
    const joinNode = page.locator(`[data-id="${joinActionId}"]`);
    await expect(joinNode).toHaveAttribute('data-state', 'completed');
  });
});
