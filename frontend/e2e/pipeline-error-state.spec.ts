import { test, expect, type Page } from '@playwright/test';

// ----------------------------------------------------------------------------
// E2E: Pipeline error state
//
// Hub task #1000 — verify that when a pipeline node fails:
// 1. Failed node shows error state (red) with error message visible
// 2. Downstream nodes show skipped state
// 3. Upstream completed nodes retain their success state and outputs
// 4. Overall run status is 'failed'
// 5. Error details panel shows stack trace or error message when clicking the failed node
//
// Environment:
//   - Vite dev server on http://localhost:5174 (or PLAYWRIGHT_BASE_URL)
//   - VITE_DEV_BYPASS_AUTH=true (skips Cognito)
//   - No backend required — pipeline run uses MockExecutor with chaos testing.
// ----------------------------------------------------------------------------

const PIPELINE_INDEX_KEY = 'ws_pipelines_v1_index';
const PIPELINE_KEY_PREFIX = 'ws_pipelines_v1:';
const RUN_KEY_PREFIX = 'ws_pipeline_runs_v1:';

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

async function clearPipelineStorage(page: Page) {
  await page.goto('/');
  await page.evaluate(({ idxKey, prefix, runPrefix }) => {
    try {
      const remove: string[] = [];
      for (let i = 0; i < localStorage.length; i++) {
        const k = localStorage.key(i);
        if (!k) continue;
        if (k === idxKey || k.startsWith(prefix) || k.startsWith(runPrefix)) {
          remove.push(k);
        }
      }
      remove.forEach((k) => localStorage.removeItem(k));
    } catch {
      /* ignore — incognito or quota errors */
    }
  }, { idxKey: PIPELINE_INDEX_KEY, prefix: PIPELINE_KEY_PREFIX, runPrefix: RUN_KEY_PREFIX });
}

function tolerateBackendErrors(page: Page) {
  page.on('pageerror', (err) => {
    if (/WebSocket|fetch|NetworkError|Failed to fetch/i.test(err.message)) return;
    // eslint-disable-next-line no-console
    console.warn('[e2e/pipeline-error-state] pageerror:', err.message);
  });
}

async function insertNodeViaBridge(page: Page, nodeType: string): Promise<string> {
  await page.waitForFunction(() => Boolean((window as unknown as { __pipelineEditor?: unknown }).__pipelineEditor));
  return page.evaluate((type) => {
    const bridge = (window as unknown as {
      __pipelineEditor: { insertNode: (t: string) => string };
    }).__pipelineEditor;
    return bridge.insertNode(type);
  }, nodeType);
}

async function connectViaBridge(page: Page, sourceId: string, targetId: string): Promise<string> {
  return page.evaluate(
    ({ s, t }) => {
      const bridge = (window as unknown as {
        __pipelineEditor: { connect: (s: string, t: string) => string };
      }).__pipelineEditor;
      return bridge.connect(s, t);
    },
    { s: sourceId, t: targetId },
  );
}

async function findNodeIdByType(page: Page, nodeType: string): Promise<string | undefined> {
  return page.evaluate((type) => {
    const bridge = (window as unknown as {
      __pipelineEditor: { findNodeIdByType: (t: string) => string | undefined };
    }).__pipelineEditor;
    return bridge.findNodeIdByType(type);
  }, nodeType);
}

async function updateNodeDataViaBridge(
  page: Page,
  nodeId: string,
  patch: Record<string, unknown>,
): Promise<void> {
  await page.evaluate(
    ({ id, p }) => {
      const bridge = (window as unknown as {
        __pipelineEditor: { updateNodeData: (id: string, patch: Record<string, unknown>) => void };
      }).__pipelineEditor;
      bridge.updateNodeData(id, p);
    },
    { id: nodeId, p: patch },
  );
}

async function getNodeDataState(page: Page, nodeId: string): Promise<string> {
  return page.evaluate((id) => {
    const node = document.querySelector(`[data-id="${id}"]`);
    return node?.getAttribute('data-state') || 'unknown';
  }, nodeId);
}

// ---------------------------------------------------------------------------
// Tests
// ---------------------------------------------------------------------------

test.describe('Pipeline Error State E2E', () => {
  test.beforeEach(async ({ page }) => {
    tolerateBackendErrors(page);
    await clearPipelineStorage(page);
  });

  test('failed node shows error state, downstream is skipped, upstream retains success', async ({ page }) => {
    test.setTimeout(90_000);

    // Create a pipeline with: Trigger → LLM1 → LLM2 (configured to fail) → LLM3
    await page.goto('/pipelines');
    await page.getByTestId('new-pipeline-btn').click();
    await page.getByTestId('new-pipeline-name').fill('E2E Error State Pipeline');
    await page.getByTestId('new-pipeline-confirm').click();
    await expect(page.getByTestId('pipeline-editor')).toBeVisible();

    // Get trigger node ID
    const triggerId = await findNodeIdByType(page, 'trigger');
    if (!triggerId) throw new Error('Trigger node not present after pipeline creation');

    // Insert three LLM nodes
    const llm1Id = await insertNodeViaBridge(page, 'llm');
    const llm2Id = await insertNodeViaBridge(page, 'llm');
    const llm3Id = await insertNodeViaBridge(page, 'llm');

    // Connect them in sequence
    await connectViaBridge(page, triggerId, llm1Id);
    await connectViaBridge(page, llm1Id, llm2Id);
    await connectViaBridge(page, llm2Id, llm3Id);

    // Configure LLM1 to succeed
    await updateNodeDataViaBridge(page, llm1Id, {
      provider: 'mock',
      model: 'mock-model',
      systemPrompt: 'You are helpful.',
      userPromptTemplate: 'Say hello.',
    });

    // Configure LLM2 to fail - use chaos testing feature with forceError
    await updateNodeDataViaBridge(page, llm2Id, {
      provider: 'mock',
      model: 'mock-model',
      systemPrompt: 'You will fail.',
      userPromptTemplate: 'This will fail.',
      _chaosConfig: {
        forceError: true,
        errorType: 'NetworkError',
        errorMessage: 'Simulated network failure for testing',
      },
    });

    // Configure LLM3 (downstream node that should be skipped)
    await updateNodeDataViaBridge(page, llm3Id, {
      provider: 'mock',
      model: 'mock-model',
      systemPrompt: 'You are helpful.',
      userPromptTemplate: 'This should not execute.',
    });

    // Publish the pipeline
    await page.getByTestId('overflow-menu-btn').click();
    const publishMenuItem = page.getByRole('button', { name: /^Publish…$/ });
    await publishMenuItem.click();
    const publishConfirm = page.getByRole('button', { name: /^Publish$/ });
    await publishConfirm.click();
    await expect(page.getByTestId('version-badge')).toContainText(/Published/i);

    // Run the pipeline
    const runBtn = page.getByTestId('run-button');
    await expect(runBtn).toBeEnabled();
    await runBtn.click();

    // Wait for the failed node to appear
    const failedNode = page.locator(`[data-id="${llm2Id}"][data-state="failed"]`);
    await expect(failedNode).toBeVisible({ timeout: 20_000 });

    // Wait a bit for all state transitions to complete
    await page.waitForTimeout(2000);

    // 1. Verify failed node shows error state (red)
    const llm2State = await getNodeDataState(page, llm2Id);
    expect(llm2State).toBe('failed');

    // Verify the node has error styling
    const llm2Node = page.locator(`[data-id="${llm2Id}"]`);
    await expect(llm2Node).toHaveClass(/error|failed/);

    // 2. Verify upstream node (LLM1) retained success state
    const llm1State = await getNodeDataState(page, llm1Id);
    expect(llm1State).toBe('completed');
    const llm1Node = page.locator(`[data-id="${llm1Id}"]`);
    await expect(llm1Node).toHaveClass(/completed|success/);

    // 3. Verify downstream node (LLM3) is skipped
    const llm3State = await getNodeDataState(page, llm3Id);
    expect(llm3State).toBe('skipped');

    // 4. Verify overall run status is 'failed'
    // The run status should be visible somewhere in the UI
    await expect(page.locator('text=/failed|Failed/i')).toBeVisible();

    // 5. Click the failed node and verify error details are visible
    await llm2Node.click();

    // Wait for the config/debug panel to open
    await page.waitForTimeout(500);

    // Look for error message in the panel
    const errorPanel = page.locator('[data-testid*="error"], [data-testid*="debug"]').first();
    if (await errorPanel.isVisible()) {
      const errorText = await errorPanel.textContent();
      expect(errorText).toMatch(/error|failure|failed/i);
      // Should show our simulated error message
      expect(errorText).toMatch(/network|simulated/i);
    } else {
      // If specific error panel isn't visible, check for error message anywhere on page
      await expect(page.locator('text=/Simulated network failure|NetworkError/i')).toBeVisible();
    }
  });

  test('error details panel shows stack trace or error message', async ({ page }) => {
    test.setTimeout(60_000);

    // Create a simple pipeline with one failing LLM node
    await page.goto('/pipelines');
    await page.getByTestId('new-pipeline-btn').click();
    await page.getByTestId('new-pipeline-name').fill('E2E Error Details');
    await page.getByTestId('new-pipeline-confirm').click();
    await expect(page.getByTestId('pipeline-editor')).toBeVisible();

    const triggerId = await findNodeIdByType(page, 'trigger');
    if (!triggerId) throw new Error('Trigger node not present');

    const llmId = await insertNodeViaBridge(page, 'llm');
    await connectViaBridge(page, triggerId, llmId);

    // Configure to fail with a specific error message
    await updateNodeDataViaBridge(page, llmId, {
      provider: 'mock',
      model: 'mock-invalid-model',
      systemPrompt: 'Test',
      userPromptTemplate: 'Fail',
      _chaosConfig: {
        forceError: true,
        errorType: 'ValidationError',
        errorMessage: 'Invalid model configuration: mock-invalid-model not found',
      },
    });

    // Publish
    await page.getByTestId('overflow-menu-btn').click();
    await page.getByRole('button', { name: /^Publish…$/ }).click();
    await page.getByRole('button', { name: /^Publish$/ }).click();
    await expect(page.getByTestId('version-badge')).toContainText(/Published/i);

    // Run
    await page.getByTestId('run-button').click();

    // Wait for failure
    const failedNode = page.locator(`[data-id="${llmId}"][data-state="failed"]`);
    await expect(failedNode).toBeVisible({ timeout: 15_000 });

    // Click the failed node
    await failedNode.click();
    await page.waitForTimeout(1000);

    // Verify error message is displayed
    const bodyText = await page.locator('body').textContent();
    expect(bodyText).toMatch(/Invalid model configuration|ValidationError/i);
  });
});
