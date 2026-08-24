import { test, expect, type Browser, type Page } from '@playwright/test';
import {
  connectNodes,
  createPipeline,
  expectNodeState,
  findNodeIdByType,
  insertNode,
  mintDevIdentity,
  publishPipeline,
  runPipeline,
  tolerateBackendErrors,
  updateNodeData,
  useIsolatedIdentity,
  waitForRunStatus,
} from './helpers/pipelines';

// ----------------------------------------------------------------------------
// E2E: Run history is PERSISTED, not just remembered by the tab that made it
//
// 1. A completed run survives into a brand-new browser context — runs list and
//    run detail both render it with its metadata
// 2. A failed run survives with its error message intact
//
// This is the only spec in the family that opens a second browser context, and
// that is the point: everything else asserts against the session that created
// the run, where a purely in-memory or localStorage-backed history would look
// identical to a durable one. A fresh context has empty storage, so anything
// still visible came back from the server.
//
// SPEC ROT REPAIRED (2026-08-24). The old version was written against an
// editor UI that no longer exists and could not get past its third line:
//
//  a) THE PUBLISH PATH IS GONE. `pipeline-menu-btn` → `Publish` →
//     `publish-confirm-btn` was the old overflow-menu-plus-modal flow. Publish
//     is one always-visible button now (`publishPipeline()` knows the shape).
//     Both tests timed out here, 60s each, before asserting anything.
//
//  b) NEITHER DID ANY OF THE REST OF THE SELECTORS. `run-pipeline-btn` (it is
//     `run-button`), `[data-run-status]` (does not exist), `run-card` (cards
//     are `run-card-<id>`), `run-timestamp` / `run-duration` (not emitted),
//     `pipeline-run-replay-page` (it is `pipeline-replay`), `[data-node-id]`
//     (React Flow uses `data-id`), `replay-run-btn` (it is `rerun-button`),
//     and `__pipelineEditor.getPipelineId()` (not on the bridge — the id is in
//     the URL).
//
//  c) THE FAILURE IT PROVOKED CANNOT HAPPEN. Test 2 gave a transform node
//     `expression: 'invalid.nonexistent.property'` and waited for the run to
//     fail. Transform nodes are SIMULATED: they ignore their config entirely
//     and return `{transformed: true, simulated: true, ignoredConfig: {…}}`,
//     so that pipeline completes. The deterministic failure available today is
//     a condition expression outside the executor's grammar.
// ----------------------------------------------------------------------------

/** Outside the condition grammar — the executor refuses it with a message. */
const UNSUPPORTED_EXPRESSION = "context.branch !== 'yes'";

/**
 * A second browser context carrying the same server identity but NO storage.
 * Anything it can still see was persisted server-side.
 */
async function freshSession(browser: Browser, sub: string): Promise<Page> {
  const { token, email } = mintDevIdentity(sub);
  const ctx = await browser.newContext({
    viewport: { width: 1920, height: 900 },
    extraHTTPHeaders: { Authorization: `Bearer ${token}` },
  });
  await ctx.addInitScript(
    ({ t, e }) => {
      try {
        sessionStorage.setItem('dev_identity', JSON.stringify({ token: t, email: e }));
      } catch {
        /* ignore */
      }
    },
    { t: token, e: email },
  );
  return ctx.newPage();
}

test.describe('Pipeline Run Persistence E2E', () => {
  let sub: string;

  test.beforeEach(async ({ page }, testInfo) => {
    tolerateBackendErrors(page, 'pipeline-ddb-persistence');
    sub = await useIsolatedIdentity(page, testInfo.title);
  });

  test('a completed run is readable from a brand-new browser session', async ({
    page,
    request,
    browser,
  }) => {
    test.setTimeout(120_000);

    const { id: pipelineId } = await createPipeline(page, 'E2E Persistence');

    const triggerId = await findNodeIdByType(page, 'trigger');
    const llmId = await insertNode(page, 'llm');
    const transformId = await insertNode(page, 'transform');
    await connectNodes(page, triggerId!, llmId);
    await connectNodes(page, llmId, transformId);
    await updateNodeData(page, llmId, {
      type: 'llm',
      systemPrompt: 'You are a test assistant.',
      userPromptTemplate: 'Reply with the single word: ok',
      maxTokens: 50,
    });
    // Transform is simulated and ignores this; it is here to make the run
    // multi-step, not to transform anything.
    await updateNodeData(page, transformId, { type: 'transform', expression: 'output.text' });

    await publishPipeline(page);
    const runId = await runPipeline(page, request, sub, pipelineId);
    await expectNodeState(page, transformId, ['completed'], 90_000);

    // The server's record carries the metadata the runs page renders.
    const run = await waitForRunStatus(request, sub, pipelineId, runId, ['completed'], 60_000);
    expect(run.startedAt, 'run should record a start time').toBeTruthy();
    expect(Number(run.durationMs), 'run should record a duration').toBeGreaterThan(0);
    const steps = run.steps as Record<string, { status: string; output?: unknown }>;
    expect(steps[llmId]?.status).toBe('completed');
    expect(steps[llmId]?.output, 'the LLM step output should be persisted').toBeTruthy();

    // Now the real test: a session that has never seen this pipeline.
    const fresh = await freshSession(browser, sub);
    try {
      await fresh.goto(`/pipelines/${pipelineId}/runs`);
      await expect(fresh.getByTestId('pipeline-runs-page')).toBeVisible({ timeout: 20_000 });
      await expect(fresh.getByTestId(`run-card-${runId}`)).toBeVisible({ timeout: 20_000 });
      await expect(fresh.getByTestId(`run-card-${runId}`)).toContainText(/completed/i);
      await expect(fresh.getByText(/\d+ runs? persisted/)).toBeVisible();

      // …and the run's own page rehydrates its steps.
      await fresh.goto(`/pipelines/${pipelineId}/runs/${runId}`);
      await expect(fresh.getByTestId('pipeline-replay')).toBeVisible({ timeout: 20_000 });
      await expect(fresh.getByTestId('pipeline-replay-missing')).toHaveCount(0);
      await expect(fresh.getByTestId('run-replay-tabs')).toBeVisible();
      await expect(fresh.getByTestId('pipeline-replay')).toContainText(/Llm|LLM/i);
    } finally {
      await fresh.context().close();
    }
  });

  test('a failed run is readable from a brand-new browser session, error and all', async ({
    page,
    request,
    browser,
  }) => {
    test.setTimeout(120_000);

    const { id: pipelineId } = await createPipeline(page, 'E2E Persistence Failure');

    const triggerId = await findNodeIdByType(page, 'trigger');
    const failingId = await insertNode(page, 'condition');
    await connectNodes(page, triggerId!, failingId);
    await updateNodeData(page, failingId, {
      type: 'condition',
      expression: UNSUPPORTED_EXPRESSION,
    });

    await publishPipeline(page);
    const runId = await runPipeline(page, request, sub, pipelineId);
    const run = await waitForRunStatus(request, sub, pipelineId, runId, ['failed'], 60_000);
    const steps = run.steps as Record<string, { status: string; error?: string }>;
    expect(steps[failingId]?.status).toBe('failed');
    expect(String(steps[failingId]?.error ?? '')).toMatch(/not supported/i);

    const fresh = await freshSession(browser, sub);
    try {
      await fresh.goto(`/pipelines/${pipelineId}/runs`);
      await expect(fresh.getByTestId(`run-card-${runId}`)).toBeVisible({ timeout: 20_000 });
      await expect(fresh.getByTestId(`run-card-${runId}`)).toContainText(/failed/i);

      // The error survived the round trip, not just the status.
      await fresh.goto(`/pipelines/${pipelineId}/runs/${runId}`);
      await expect(fresh.getByTestId('pipeline-replay')).toBeVisible({ timeout: 20_000 });
      await expect(fresh.getByTestId('pipeline-replay')).toContainText(/not supported/i, {
        timeout: 15_000,
      });
    } finally {
      await fresh.context().close();
    }
  });
});
