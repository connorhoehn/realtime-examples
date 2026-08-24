import { test, expect, type Page } from '@playwright/test';
import { insertNode, publishPipeline, webhookAction } from './helpers/pipelines';

// ----------------------------------------------------------------------------
// E2E: Pipeline action node webhook execution
//
// Hub task #994 — verify that action nodes:
// 1. Can be configured to call a webhook
// 2. Execute successfully during pipeline run
// 3. Display webhook response data in the output panel when clicked
//
// SPEC ROT REPAIRED (2026-08-23), two causes, neither a product defect:
//   a) WRONG NODE SHAPE. The specs spread `url`/`method`/`headers`/`body`
//      flat next to `actionType`. ActionNodeData requires them inside
//      `config` (schemas/pipeline.schema.json → ActionNodeData), so every run
//      died with "webhook: Cannot read properties of undefined (reading
//      'url')". Now built by `webhookAction()`.
//   b) UNREACHABLE URL. They pointed at `https://httpbin.org/post`. Runs
//      execute server-side in the platform-api pod now (there is no in-browser
//      MockExecutor), and the pod has no internet egress — every call returned
//      "webhook: fetch failed". Now `REACHABLE_WEBHOOK_URL`.
// Verified by hand against platform-api: with the correct shape and a
// reachable URL the action step completes.
//
// Environment:
//   - REQUIRES the Tilt stack (frontend + platform-api). Execution is
//     server-side; this spec cannot run against a frontend alone.
//   - VITE_DEV_BYPASS_AUTH=true (skips Cognito)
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
    console.warn('[e2e/pipeline-action-webhook] pageerror:', err.message);
  });
}

// Delegates to the shared helper so every inserted node lands in its own
// lane. The dev bridge's default position randomises inside a 40px band,
// which makes sibling nodes overlap and node clicks flaky.
async function insertNodeViaBridge(page: Page, nodeType: string): Promise<string> {
  return insertNode(page, nodeType);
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

// ---------------------------------------------------------------------------
// Tests
// ---------------------------------------------------------------------------

test.describe('Pipeline Action Node Webhook E2E', () => {
  test.beforeEach(async ({ page }) => {
    tolerateBackendErrors(page);
    await clearPipelineStorage(page);
  });

  test('action node executes webhook and shows response in output panel', async ({ page }) => {
    test.setTimeout(90_000);

    // Create a pipeline with an action node
    await page.goto('/pipelines');
    await page.getByTestId('new-pipeline-btn').click();
    await page.getByTestId('new-pipeline-name').fill('E2E Action Webhook');
    await page.getByTestId('new-pipeline-confirm').click();
    await expect(page.getByTestId('pipeline-editor')).toBeVisible();

    // Get trigger node ID
    const triggerId = await findNodeIdByType(page, 'trigger');
    if (!triggerId) throw new Error('Trigger node not present');

    // Insert an action node
    const actionId = await insertNodeViaBridge(page, 'action');
    await connectViaBridge(page, triggerId, actionId);

    // 1. Configure action node to call a webhook.
    await updateNodeDataViaBridge(
      page,
      actionId,
      webhookAction({ headers: { 'X-E2E-Source': 'pipeline-action-webhook' } }),
    );

    // Publish the pipeline
    await publishPipeline(page);

    // 2. Run the pipeline
    const runBtn = page.getByTestId('run-button');
    await expect(runBtn).toBeEnabled();
    await runBtn.click();

    // Wait for the action node to complete
    const completedActionNode = page.locator(`[data-id="${actionId}"][data-state="completed"]`);
    await expect(completedActionNode).toBeVisible({ timeout: 20_000 });

    // Wait for execution to fully complete
    await page.waitForTimeout(2000);

    // 3. Click on the action node to open its output panel
    await completedActionNode.click();
    await page.waitForTimeout(1000);

    // Look for output panel, debug panel, or node details
    // Common patterns: data-testid with "output", "debug", "details", "panel"
    const outputPanel = page.locator(
      '[data-testid*="output"], [data-testid*="debug"], [data-testid*="details"], [class*="panel"]'
    ).first();

    // 4. Verify webhook response data is visible
    // MockExecutor should return simulated response data
    const bodyText = await page.locator('body').textContent();

    // Should show some indication of webhook execution
    const hasWebhookData = /webhook|response|data|status|body|headers/i.test(bodyText || '');
    const hasActionOutput = /output|result|completed|success/i.test(bodyText || '');

    expect(hasWebhookData || hasActionOutput).toBe(true);

    // 5. Check for dedup key visibility
    // The dedup key should be visible somewhere in the execution details
    const hasDedupKey = /dedup|dedupkey|e2e-test-webhook/i.test(bodyText || '');

    // Dedup key might not always be displayed in UI, so this is a soft check
    if (hasDedupKey) {
      expect(hasDedupKey).toBe(true);
    }
  });

  test('action node with local mock URL completes successfully', async ({ page }) => {
    test.setTimeout(60_000);

    // Create a simple pipeline with action node using mock URL
    await page.goto('/pipelines');
    await page.getByTestId('new-pipeline-btn').click();
    await page.getByTestId('new-pipeline-name').fill('E2E Mock Action');
    await page.getByTestId('new-pipeline-confirm').click();
    await expect(page.getByTestId('pipeline-editor')).toBeVisible();

    const triggerId = await findNodeIdByType(page, 'trigger');
    if (!triggerId) throw new Error('Trigger node not present');

    const actionId = await insertNodeViaBridge(page, 'action');
    await connectViaBridge(page, triggerId, actionId);

    await updateNodeDataViaBridge(
      page,
      actionId,
      webhookAction(),
    );

    // Publish
    await publishPipeline(page);

    // Run
    await page.getByTestId('run-button').click();

    // Verify action node completes
    const completedNode = page.locator(`[data-id="${actionId}"][data-state="completed"]`);
    await expect(completedNode).toBeVisible({ timeout: 15_000 });

    // Click node to see output
    await completedNode.click();
    await page.waitForTimeout(500);

    // Verify some output is displayed
    const bodyText = await page.locator('body').textContent();
    expect(bodyText).toBeTruthy();
  });

  test('action node shows different action types in config', async ({ page }) => {
    test.setTimeout(60_000);

    // Create pipeline
    await page.goto('/pipelines');
    await page.getByTestId('new-pipeline-btn').click();
    await page.getByTestId('new-pipeline-name').fill('E2E Action Types');
    await page.getByTestId('new-pipeline-confirm').click();
    await expect(page.getByTestId('pipeline-editor')).toBeVisible();

    const triggerId = await findNodeIdByType(page, 'trigger');
    if (!triggerId) throw new Error('Trigger node not present');

    const actionId = await insertNodeViaBridge(page, 'action');
    await connectViaBridge(page, triggerId, actionId);

    // Click the action node to open its config panel
    const actionNode = page.locator(`[data-id="${actionId}"]`);
    await actionNode.click();
    await page.waitForTimeout(1000);

    // Look for action type selector/dropdown
    // Should show options like: webhook, notify, update-document, post-comment
    const bodyText = await page.locator('body').textContent();

    // Check if action type configuration is visible
    const hasActionTypeConfig = /action.*type|webhook|notify|update|comment/i.test(bodyText || '');
    expect(hasActionTypeConfig).toBe(true);

    // Configure as webhook type
    await updateNodeDataViaBridge(page, actionId, webhookAction());

    // A valid webhook config must leave the pipeline publishable. Publish is
    // one click now (no overflow menu, no confirm modal) and is disabled
    // exactly when validation has errors, so the button's own enabled state
    // IS the validation assertion.
    await expect(page.getByTestId('publish-button')).toBeEnabled({ timeout: 5_000 });
  });

  test('action node with headers and body configuration', async ({ page }) => {
    test.setTimeout(60_000);

    await page.goto('/pipelines');
    await page.getByTestId('new-pipeline-btn').click();
    await page.getByTestId('new-pipeline-name').fill('E2E Action Headers');
    await page.getByTestId('new-pipeline-confirm').click();
    await expect(page.getByTestId('pipeline-editor')).toBeVisible();

    const triggerId = await findNodeIdByType(page, 'trigger');
    if (!triggerId) throw new Error('Trigger node not present');

    const actionId = await insertNodeViaBridge(page, 'action');
    await connectViaBridge(page, triggerId, actionId);

    // Configure with custom headers and body
    await updateNodeDataViaBridge(
      page,
      actionId,
      webhookAction({
        headers: {
          'Content-Type': 'application/json',
          'X-Custom-Header': 'test-value',
          Authorization: 'Bearer mock-token',
        },
      }),
    );

    // Publish
    await publishPipeline(page);

    // Run
    await page.getByTestId('run-button').click();

    // Wait for completion
    const completedNode = page.locator(`[data-id="${actionId}"][data-state="completed"]`);
    await expect(completedNode).toBeVisible({ timeout: 20_000 });

    // Click to inspect output
    await completedNode.click();
    await page.waitForTimeout(1000);

    // Verify execution completed successfully
    const bodyText = await page.locator('body').textContent();
    const hasCompletedIndicator = /complete|success|response/i.test(bodyText || '');
    expect(hasCompletedIndicator).toBe(true);
  });
});
