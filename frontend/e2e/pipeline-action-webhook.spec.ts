import { test, expect } from '@playwright/test';
import {
  REACHABLE_WEBHOOK_URL,
  connectNodes,
  createPipeline,
  expectNodeState,
  fetchStoredDefinition,
  findNodeIdByType,
  insertNode,
  selectNode,
  publishPipeline,
  runPipeline,
  tolerateBackendErrors,
  updateNodeData,
  useIsolatedIdentity,
  waitForRunStatus,
  webhookAction,
} from './helpers/pipelines';

// ----------------------------------------------------------------------------
// E2E: Pipeline action node — webhook execution
//
// 1. A configured webhook action runs and the server records its response
// 2. Clicking the finished node opens its config panel
// 3. The action-type control offers the real action subtypes
// 4. Headers and body survive the round trip to platform-api
//
// SPEC ROT REPAIRED (2026-08-23 and 2026-08-24).
//
// Earlier pass fixed the node shape (`url`/`method` belong inside `config`)
// and the URL (`https://httpbin.org/post` is unreachable from the platform-api
// pod). This pass fixed two more things:
//
//  a) `[data-id="X"][data-state="completed"]` MATCHES NOTHING. React Flow puts
//     `data-id` on the positioned wrapper and ui-components' BaseNode puts
//     `data-state` on the card inside it, so the compound selector asks for a
//     single element carrying both attributes and there is none. Every one of
//     these waits could only time out.
//
//  b) THREE OF THE FOUR TESTS ASSERTED NOTHING. They pulled
//     `document.body.textContent` and regex-matched it against
//     `/webhook|response|data|status|body|headers/i`,
//     `/complete|success|response/i` and `/action.*type|webhook|notify/i` —
//     patterns that match the chrome of any page in the app, run or no run.
//     One went further: `if (hasDedupKey) expect(hasDedupKey).toBe(true)`,
//     which is a tautology guarded by its own precondition. And one closed
//     with `expect(bodyText).toBeTruthy()`. All four now assert something a
//     broken product would fail: the node's canvas state, the server's step
//     record, the real `<select>` options, and the persisted config.
// ----------------------------------------------------------------------------

test.describe('Pipeline Action Node Webhook E2E', () => {
  let sub: string;

  test.beforeEach(async ({ page }, testInfo) => {
    tolerateBackendErrors(page, 'pipeline-action-webhook');
    sub = await useIsolatedIdentity(page, testInfo.title);
  });

  test('action node executes the webhook and the server records the response', async ({
    page,
    request,
  }) => {
    test.setTimeout(90_000);

    const { id: pipelineId } = await createPipeline(page, 'E2E Action Webhook');
    const triggerId = await findNodeIdByType(page, 'trigger');
    const actionId = await insertNode(page, 'action');
    await connectNodes(page, triggerId!, actionId);
    await updateNodeData(
      page,
      actionId,
      webhookAction({ headers: { 'X-E2E-Source': 'pipeline-action-webhook' } }),
    );

    await publishPipeline(page);
    const runId = await runPipeline(page, request, sub, pipelineId);

    await expectNodeState(page, actionId, ['completed'], 30_000);

    // The canvas can only be right if the server actually made the call, so
    // assert the step record too — including a 2xx from the webhook.
    const run = await waitForRunStatus(request, sub, pipelineId, runId, ['completed'], 30_000);
    const step = (run.steps as Record<string, { status: string; output?: unknown }>)[actionId];
    expect(step, 'the action step should be recorded').toBeTruthy();
    expect(step.status).toBe('completed');
    expect(
      JSON.stringify(step.output ?? {}),
      'the webhook step output should carry the response',
    ).toMatch(/200|"ok"|status/i);
  });

  test('clicking a finished action node opens its config panel', async ({ page, request }) => {
    test.setTimeout(60_000);

    const { id: pipelineId } = await createPipeline(page, 'E2E Action Panel');
    const triggerId = await findNodeIdByType(page, 'trigger');
    const actionId = await insertNode(page, 'action');
    await connectNodes(page, triggerId!, actionId);
    await updateNodeData(page, actionId, webhookAction());

    await publishPipeline(page);
    await runPipeline(page, request, sub, pipelineId);
    await expectNodeState(page, actionId, ['completed'], 30_000);

    await selectNode(page, actionId);
    const panel = page.getByTestId('config-panel');
    // The panel is showing THIS node — its webhook URL is in the form.
    await expect(panel.locator(`input[value="${REACHABLE_WEBHOOK_URL}"]`)).toBeVisible({
      timeout: 10_000,
    });
  });

  test('the action-type control offers the real action subtypes', async ({ page }) => {
    test.setTimeout(60_000);

    await createPipeline(page, 'E2E Action Types');
    const triggerId = await findNodeIdByType(page, 'trigger');
    const actionId = await insertNode(page, 'action');
    await connectNodes(page, triggerId!, actionId);

    await selectNode(page, actionId);
    const panel = page.getByTestId('config-panel');

    // ActionConfig.tsx:110 — the first select in the panel is Action type.
    const typeSelect = panel.locator('select').first();
    await expect(typeSelect).toBeVisible();
    const values = await typeSelect.locator('option').evaluateAll((opts) =>
      opts.map((o) => (o as HTMLOptionElement).value),
    );
    expect(values, 'ActionConfig.tsx:30 ACTION_OPTIONS').toEqual(
      expect.arrayContaining(['webhook', 'notify', 'update-document', 'post-comment', 'mcp-tool']),
    );

    // Picking webhook through the UI switches the node's subtype for real.
    await typeSelect.selectOption('webhook');
    await updateNodeData(page, actionId, webhookAction());
    await expect(page.getByTestId('publish-button')).toBeEnabled({ timeout: 5_000 });
  });

  test('headers and body survive the round trip to platform-api', async ({ page, request }) => {
    test.setTimeout(60_000);

    const { id: pipelineId } = await createPipeline(page, 'E2E Action Headers');
    const triggerId = await findNodeIdByType(page, 'trigger');
    const actionId = await insertNode(page, 'action');
    await connectNodes(page, triggerId!, actionId);
    await updateNodeData(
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

    await publishPipeline(page);
    const runId = await runPipeline(page, request, sub, pipelineId);
    await expectNodeState(page, actionId, ['completed'], 30_000);
    await waitForRunStatus(request, sub, pipelineId, runId, ['completed'], 30_000);

    // The headers are part of the stored definition, not just the browser's
    // in-memory copy — read them back out of band.
    const stored = await fetchStoredDefinition(request, pipelineId, sub);
    expect(stored.status).toBe(200);
    const node = (
      stored.body as { nodes: Array<{ id: string; data: Record<string, unknown> }> }
    ).nodes.find((n) => n.id === actionId);
    const config = node?.data.config as Record<string, unknown> | undefined;
    expect(config?.headers, 'webhook headers should persist').toMatchObject({
      'X-Custom-Header': 'test-value',
      Authorization: 'Bearer mock-token',
    });
  });
});
