import { test, expect, type Page } from '@playwright/test';

// ----------------------------------------------------------------------------
// E2E: DynamoDB Persistence (hub task #998)
//
// Verify that completed runs persist to DynamoDB and appear in the runs list.
// Test the full lifecycle: run → persist → navigate to history → verify data →
// replay → verify both runs appear.
// ----------------------------------------------------------------------------

const PIPELINE_INDEX_KEY = 'ws_pipelines_v1_index';
const PIPELINE_KEY_PREFIX = 'ws_pipelines_v1:';

async function clearPipelineStorage(page: Page) {
  await page.goto('/');
  await page.evaluate(({ idxKey, prefix }) => {
    try {
      const remove: string[] = [];
      for (let i = 0; i < localStorage.length; i++) {
        const k = localStorage.key(i);
        if (!k) continue;
        if (k === idxKey || k.startsWith(prefix)) remove.push(k);
      }
      remove.forEach((k) => localStorage.removeItem(k));
    } catch {
      /* ignore */
    }
  }, { idxKey: PIPELINE_INDEX_KEY, prefix: PIPELINE_KEY_PREFIX });
}

function tolerateBackendErrors(page: Page) {
  page.on('pageerror', (err) => {
    if (/WebSocket|fetch|NetworkError|Failed to fetch/i.test(err.message)) return;
    // eslint-disable-next-line no-console
    console.warn('[e2e/pipeline-ddb-persistence] pageerror:', err.message);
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

async function runPipelineViaBridge(page: Page): Promise<string> {
  return page.evaluate(() => {
    const bridge = (window as unknown as {
      __pipelineEditor: { runPipeline: () => string };
    }).__pipelineEditor;
    return bridge.runPipeline();
  });
}

test.describe('Pipeline DynamoDB Persistence E2E', () => {
  test.beforeEach(async ({ page }) => {
    tolerateBackendErrors(page);
    await clearPipelineStorage(page);
  });

  test('completed run persists and appears in runs list with correct metadata', async ({ page }) => {
    test.setTimeout(60_000);

    // 1. Create a simple pipeline: Trigger → LLM → Transform
    await page.goto('/pipelines');
    await page.getByTestId('new-pipeline-btn').click();
    await page.getByTestId('new-pipeline-name').fill('E2E DDB Persistence Test');
    await page.getByTestId('new-pipeline-confirm').click();
    await expect(page.getByTestId('pipeline-editor')).toBeVisible();

    // Insert nodes
    const triggerId = await findNodeIdByType(page, 'trigger');
    const llmId = await insertNodeViaBridge(page, 'llm');
    const transformId = await insertNodeViaBridge(page, 'transform');

    // Connect: Trigger → LLM → Transform
    await connectViaBridge(page, triggerId!, llmId);
    await connectViaBridge(page, llmId, transformId);

    // Configure LLM node with minimal prompt
    await updateNodeDataViaBridge(page, llmId, {
      systemPrompt: 'You are a test assistant.',
      userPromptTemplate: 'Say "test complete"',
      model: 'claude-sonnet-4',
      maxTokens: 50,
    });

    // Configure Transform node
    await updateNodeDataViaBridge(page, transformId, {
      expression: 'output.text',
    });

    // Publish pipeline
    await page.getByTestId('pipeline-menu-btn').click();
    await page.getByText('Publish').click();
    await page.getByTestId('publish-confirm-btn').click();

    // 2. Run the pipeline
    await page.getByTestId('run-pipeline-btn').click();

    // Wait for completion (MockExecutor should complete in <5s)
    await page.waitForSelector('[data-run-status="completed"]', { timeout: 10_000 });

    // 3. Navigate to runs list
    const pipelineId = await page.evaluate(() => {
      const bridge = (window as unknown as {
        __pipelineEditor: { getPipelineId: () => string };
      }).__pipelineEditor;
      return bridge.getPipelineId();
    });

    await page.goto(`/pipelines/${pipelineId}/runs`);
    await expect(page.getByTestId('pipeline-runs-page')).toBeVisible();

    // 4. Verify run appears in list with correct metadata
    const runCard = page.getByTestId('run-card').first();
    await expect(runCard).toBeVisible();

    // Check status chip shows "completed"
    await expect(runCard.getByText(/completed/i)).toBeVisible();

    // Check timestamp is visible
    await expect(runCard.getByTestId('run-timestamp')).toBeVisible();

    // Check duration is visible
    await expect(runCard.getByTestId('run-duration')).toBeVisible();

    // 5. Click into the run to view details
    await runCard.click();
    await expect(page.getByTestId('pipeline-run-replay-page')).toBeVisible();

    // Verify nodes are visible on canvas
    await expect(page.getByTestId('pipeline-canvas')).toBeVisible();

    // Verify we can see nodes with their terminal states
    const llmNode = page.locator(`[data-node-id="${llmId}"]`).first();
    await expect(llmNode).toBeVisible();

    // Click node to inspect output
    await llmNode.click();
    const configPanel = page.getByTestId('config-panel');
    await expect(configPanel).toBeVisible();

    // Verify output data is preserved
    await expect(configPanel.getByText(/output/i)).toBeVisible();

    // 6. Test replay functionality
    await page.getByTestId('replay-run-btn').click();

    // Should trigger new run
    await page.waitForSelector('[data-run-status="running"]', { timeout: 5_000 });
    await page.waitForSelector('[data-run-status="completed"]', { timeout: 10_000 });

    // 7. Navigate back to runs list
    await page.goto(`/pipelines/${pipelineId}/runs`);

    // Verify both runs now appear
    const runCards = page.getByTestId('run-card');
    await expect(runCards).toHaveCount(2);
  });

  test('failed run persists with error details visible', async ({ page }) => {
    test.setTimeout(60_000);

    // Create pipeline with a node that will fail
    await page.goto('/pipelines');
    await page.getByTestId('new-pipeline-btn').click();
    await page.getByTestId('new-pipeline-name').fill('E2E Failure Persistence Test');
    await page.getByTestId('new-pipeline-confirm').click();
    await expect(page.getByTestId('pipeline-editor')).toBeVisible();

    const triggerId = await findNodeIdByType(page, 'trigger');
    const transformId = await insertNodeViaBridge(page, 'transform');

    await connectViaBridge(page, triggerId!, transformId);

    // Configure transform with invalid expression to force failure
    await updateNodeDataViaBridge(page, transformId, {
      expression: 'invalid.nonexistent.property',
    });

    // Publish and run
    await page.getByTestId('pipeline-menu-btn').click();
    await page.getByText('Publish').click();
    await page.getByTestId('publish-confirm-btn').click();
    await page.getByTestId('run-pipeline-btn').click();

    // Wait for failure
    await page.waitForSelector('[data-run-status="failed"]', { timeout: 10_000 });

    // Navigate to runs list
    const pipelineId = await page.evaluate(() => {
      const bridge = (window as unknown as {
        __pipelineEditor: { getPipelineId: () => string };
      }).__pipelineEditor;
      return bridge.getPipelineId();
    });

    await page.goto(`/pipelines/${pipelineId}/runs`);

    // Verify failed run appears with "failed" status
    const runCard = page.getByTestId('run-card').first();
    await expect(runCard).toBeVisible();
    await expect(runCard.getByText(/failed/i)).toBeVisible();

    // Click into failed run
    await runCard.click();
    await expect(page.getByTestId('pipeline-run-replay-page')).toBeVisible();

    // Click failed node to see error details
    const transformNode = page.locator(`[data-node-id="${transformId}"]`).first();
    await transformNode.click();

    const configPanel = page.getByTestId('config-panel');
    await expect(configPanel).toBeVisible();

    // Verify error message is displayed
    await expect(configPanel.getByText(/error|fail/i)).toBeVisible();
  });
});
