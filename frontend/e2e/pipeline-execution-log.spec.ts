import { test, expect } from '@playwright/test';
import {
  connectNodes,
  createPipeline,
  findNodeIdByType,
  insertNode,
  publishPipeline,
  runPipeline,
  tolerateBackendErrors,
  updateNodeData,
  useIsolatedIdentity,
  waitForRunStatus,
  webhookAction,
} from './helpers/pipelines';

// ----------------------------------------------------------------------------
// E2E: The run's event log (hub task #361)
//
//   1. A completed run's lifecycle shows up in the log, in order, attributed
//      to the right steps
//   2. The action chips and the actor box narrow the timeline
//
// WHERE THIS SPEC USED TO POINT. It drove `ExecutionLog`, the collapsed 40px
// strip along the bottom of the EDITOR that expanded to 240px, with rows
// `execution-log-row-<id>`, an event-filter `<select>` and a "Jump to latest"
// autoscroll pill. `src/components/pipelines/canvas/ExecutionLog.tsx` still
// exists on disk but NOTHING IMPORTS IT — it is dead code, like
// `replay/Scrubber.tsx` before it. The live surface is the "Executor Log" tab
// of the run detail page (`run-replay-tab-log` → `executor-log`,
// PipelineRunReplayPage.tsx:692), which is audit-backed: rows are
// `executor-log-row` carrying `data-action`, filtering is by action chips
// (`executor-log-chip-steps`, `-run-lifecycle`, `-errors`, …), a time preset
// and an actor box.
//
// So tests 1 and 2 are rewritten against the replacement — same claims, real
// surface. The third test is NOT carried over: it asserted the collapsed strip
// auto-scrolled and surfaced a "Jump to latest" pill on scroll-up, and the
// replacement has no such affordance (it is a newest-first timeline with a
// "Load more"). There is nothing left to assert, and a test whose subject was
// deleted is worse than no test. Failure-side log coverage
// (`pipeline.step.failed` / `pipeline.run.failed` and the Errors chip) lives
// in pipeline-failure.spec.ts.
// ----------------------------------------------------------------------------

test.describe('Pipeline Execution Log E2E', () => {
  let sub: string;

  test.beforeEach(async ({ page }, testInfo) => {
    tolerateBackendErrors(page, 'pipeline-execution-log');
    sub = await useIsolatedIdentity(page, testInfo.title);
  });

  /** Trigger → action → action, run to completion. Returns ids. */
  async function runThreeStepPipeline(
    page: Parameters<typeof createPipeline>[0],
    request: Parameters<typeof runPipeline>[1],
    name: string,
  ) {
    const { id: pipelineId } = await createPipeline(page, name);
    const triggerId = await findNodeIdByType(page, 'trigger');
    const firstId = await insertNode(page, 'action');
    const secondId = await insertNode(page, 'action');
    await connectNodes(page, triggerId!, firstId);
    await connectNodes(page, firstId, secondId);
    await updateNodeData(page, firstId, webhookAction());
    await updateNodeData(page, secondId, webhookAction());
    await publishPipeline(page);
    const runId = await runPipeline(page, request, sub, pipelineId);
    await waitForRunStatus(request, sub, pipelineId, runId, ['completed'], 60_000);
    return { pipelineId, runId, triggerId: triggerId!, firstId, secondId };
  }

  test('a completed run’s lifecycle appears in the executor log', async ({ page, request }) => {
    test.setTimeout(90_000);

    const { pipelineId, runId, firstId } = await runThreeStepPipeline(
      page,
      request,
      'E2E Exec Log',
    );

    await page.goto(`/pipelines/${pipelineId}/runs/${runId}`);
    await expect(page.getByTestId('pipeline-replay')).toBeVisible({ timeout: 20_000 });
    await page.getByTestId('run-replay-tab-log').click();

    const log = page.getByTestId('executor-log');
    await expect(log).toBeVisible();
    await expect(page.getByTestId('executor-log-timeline')).toBeVisible();

    const rows = page.locator('[data-testid="executor-log-row"]');
    await expect(rows.first()).toBeVisible({ timeout: 20_000 });
    await expect(page.getByTestId('executor-log-empty')).toHaveCount(0);

    const actions = await rows.evaluateAll((els) =>
      els.map((e) => e.getAttribute('data-action') ?? ''),
    );
    // The run was triggered, steps started and completed, and the run finished.
    expect(actions).toContain('pipeline.trigger');
    expect(actions).toContain('pipeline.step.started');
    expect(actions).toContain('pipeline.step.completed');
    expect(actions.some((a) => /^pipeline\.run\./.test(a))).toBe(true);
    // Two action nodes ran, so there are at least two of each step event.
    expect(actions.filter((a) => a === 'pipeline.step.completed').length).toBeGreaterThanOrEqual(2);

    // Rows are attributed to the steps they describe.
    const stepIds = await page
      .getByTestId('executor-log-stepid')
      .evaluateAll((els) => els.map((e) => e.textContent ?? ''));
    expect(stepIds.join(' ')).toContain(firstId.slice(0, 14));

    // Newest first — the trigger is the oldest event, so it is last.
    expect(actions[actions.length - 1]).toBe('pipeline.trigger');
  });

  test('the action chips and actor box narrow the timeline', async ({ page, request }) => {
    test.setTimeout(90_000);

    const { pipelineId, runId } = await runThreeStepPipeline(page, request, 'E2E Exec Log Filter');

    await page.goto(`/pipelines/${pipelineId}/runs/${runId}`);
    await expect(page.getByTestId('pipeline-replay')).toBeVisible({ timeout: 20_000 });
    await page.getByTestId('run-replay-tab-log').click();

    const rows = page.locator('[data-testid="executor-log-row"]');
    await expect(rows.first()).toBeVisible({ timeout: 20_000 });
    const total = await rows.count();
    expect(total).toBeGreaterThan(2);

    // "Steps" leaves only pipeline.step.* rows, and fewer than the full set.
    const stepsChip = page.getByTestId('executor-log-chip-steps');
    await stepsChip.click();
    await expect(stepsChip).toHaveAttribute('aria-pressed', 'true');
    await expect(async () => {
      const shown = await rows.evaluateAll((els) =>
        els.map((e) => e.getAttribute('data-action') ?? ''),
      );
      expect(shown.length).toBeGreaterThan(0);
      expect(shown.every((a) => a.startsWith('pipeline.step.'))).toBe(true);
      expect(shown.length).toBeLessThan(total);
    }).toPass({ timeout: 5_000 });

    // "Run lifecycle" instead leaves only pipeline.run.* / trigger rows.
    await stepsChip.click();
    const lifecycleChip = page.getByTestId('executor-log-chip-run-lifecycle');
    await lifecycleChip.click();
    await expect(async () => {
      const shown = await rows.evaluateAll((els) =>
        els.map((e) => e.getAttribute('data-action') ?? ''),
      );
      expect(shown.length).toBeGreaterThan(0);
      expect(
        shown.every((a) => a.startsWith('pipeline.run.') || a === 'pipeline.trigger'),
      ).toBe(true);
    }).toPass({ timeout: 5_000 });

    // Clearing the chip restores every row.
    await lifecycleChip.click();
    await expect(rows).toHaveCount(total);

    // An actor that matches nothing empties the timeline and says so — the
    // filter really filters rather than merely re-rendering the same list.
    await page.getByTestId('executor-log-actor-input').fill('nobody-by-this-name');
    await expect(page.getByTestId('executor-log-no-matches')).toBeVisible({ timeout: 5_000 });
    await expect(rows).toHaveCount(0);

    await page.getByTestId('executor-log-actor-input').fill('');
    await expect(rows).toHaveCount(total);
  });
});
