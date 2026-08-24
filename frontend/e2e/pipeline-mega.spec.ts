import { test, expect } from '@playwright/test';
import {
  connectNodes,
  createPipeline,
  expectNodeState,
  fetchStoredDefinition,
  findNodeIdByType,
  insertNode,
  pipelineCards,
  publishPipeline,
  runPipeline,
  scopeListTo,
  seedPipelineViaApi,
  selectNode,
  tolerateBackendErrors,
  updateNodeData,
  useIsolatedIdentity,
  waitForRunStatus,
  webhookAction,
} from './helpers/pipelines';

// ----------------------------------------------------------------------------
// E2E MEGA: one continuous session across every pipeline surface
//
// This is the only spec that walks list → editor → canvas → publish → run →
// run detail → runs list → stats → back to the list in ONE browser session.
// Everything else in this family tests a single surface in isolation, so what
// mega is for is the thing isolation cannot show: that the app holds together
// when a user does all of it in a row.
//
// WHY IT SHRANK, AND WHY THAT IS AN IMPROVEMENT (2026-08-24).
//
// The previous version described itself as "100+ steps" with "lenient
// (try/catch with annotations)" assertions. In practice that meant roughly
// forty `if (await locator.count()) { … }` guards and four `try { … } catch {
// annotate }` blocks, so nearly every check was skipped rather than failed
// when the thing it was looking for was missing — and much of what it looked
// for no longer exists (`execution-log`, `execution-log-row-*`,
// `execution-log-fullscreen-btn`, replay ticks, `__pipelineDemo`-seeded cards
// on a server-backed list). A 789-line test that cannot fail is not coverage;
// it is a green light with nothing behind it.
//
// Two of its three tests are gone rather than repaired, because each duplicated
// a spec that now covers the same ground properly and unconditionally:
//   - "fork-join + approval: build complex topology" → pipeline-fork-join.spec
//     (both topologies, with server-side timing proof) and
//     pipeline-approval-node.spec (block, approve, reject-branch).
//   - "seeded data: bulk operations, compare, and search" → pipelines.spec
//     (bulk archive, verified server-side) and pipeline-compare.spec.
// What survives is the journey, with every checkpoint asserted.
// ----------------------------------------------------------------------------

test.describe('Pipeline Mega E2E', () => {
  let sub: string;

  test.beforeEach(async ({ page }, testInfo) => {
    tolerateBackendErrors(page, 'pipeline-mega');
    sub = await useIsolatedIdentity(page, testInfo.title);
  });

  test('one session: list → build → publish → run → detail → runs → stats → list', async ({
    page,
    request,
  }) => {
    test.setTimeout(180_000);

    // ── 1. The list starts empty for this identity ────────────────────────
    await page.goto('/pipelines');
    await expect(page.getByTestId('pipelines-page')).toBeVisible();
    await expect(pipelineCards(page)).toHaveCount(0);

    // ── 2. Build a five-node pipeline in the editor ───────────────────────
    const { id: pipelineId, name } = await createPipeline(page, 'E2E Mega Journey');

    const triggerId = await findNodeIdByType(page, 'trigger');
    expect(triggerId).toBeTruthy();
    const llmId = await insertNode(page, 'llm');
    const conditionId = await insertNode(page, 'condition');
    const takenId = await insertNode(page, 'action');
    const untakenId = await insertNode(page, 'action');

    await connectNodes(page, triggerId!, llmId);
    await connectNodes(page, llmId, conditionId);
    await connectNodes(page, conditionId, untakenId, { sourceHandle: 'true' });
    await connectNodes(page, conditionId, takenId, { sourceHandle: 'false' });

    await updateNodeData(page, llmId, {
      type: 'llm',
      systemPrompt: 'You are terse.',
      userPromptTemplate: 'Reply with the single word: ok',
    });
    await updateNodeData(page, conditionId, {
      type: 'condition',
      // No trigger payload on a manual run, so this is deterministically false.
      expression: "context.branch === 'yes'",
    });
    await updateNodeData(page, takenId, webhookAction());
    await updateNodeData(page, untakenId, webhookAction());

    await expect(page.locator('.react-flow__node')).toHaveCount(5);
    await expect(page.locator('.react-flow__edge')).toHaveCount(4);

    // ── 3. The config panel opens on a node and shows that node ───────────
    await selectNode(page, llmId);
    await expect(page.getByTestId('config-panel')).toContainText(/Llm|LLM/i);

    // ── 4. The tags row is a preference that persists ─────────────────────
    await page.getByTestId('overflow-menu-btn').click();
    await page.getByTestId('toggle-tags-row').click();
    await expect(page.getByTestId('tags-row')).toBeVisible();

    // ── 5. Publish, then run ──────────────────────────────────────────────
    await publishPipeline(page);
    await expect(page.getByTestId('version-badge')).toContainText(/Published/i);

    const runId = await runPipeline(page, request, sub, pipelineId);

    // ── 6. The canvas reflects the run, branch decision included ──────────
    await expectNodeState(page, llmId, ['completed'], 90_000);
    await expectNodeState(page, takenId, ['completed'], 60_000);
    await expectNodeState(page, untakenId, ['idle'], 10_000);
    await expect(page.getByTestId('run-status-indicator')).toContainText(
      /Completed in \d+(\.\d+)?s/,
      { timeout: 20_000 },
    );

    const run = await waitForRunStatus(request, sub, pipelineId, runId, ['completed'], 60_000);
    const steps = Object.keys(run.steps as Record<string, unknown>);
    expect(steps).toEqual(expect.arrayContaining([llmId, conditionId, takenId]));
    expect(steps).not.toContain(untakenId);

    // ── 7. The run's own page: steps tab, then the executor log ───────────
    await page.goto(`/pipelines/${pipelineId}/runs/${runId}`);
    await expect(page.getByTestId('pipeline-replay')).toBeVisible({ timeout: 20_000 });
    await expect(page.getByTestId('pipeline-replay-missing')).toHaveCount(0);
    await expect(page.getByTestId('run-replay-tab-steps')).toHaveAttribute(
      'aria-selected',
      'true',
    );
    await page.getByTestId('run-replay-tab-log').click();
    await expect(page.getByTestId('executor-log')).toBeVisible();
    await expect(page.locator('[data-testid="executor-log-row"]').first()).toBeVisible({
      timeout: 20_000,
    });

    // ── 8. The runs list has exactly this run ────────────────────────────
    await page.goto(`/pipelines/${pipelineId}/runs`);
    await expect(page.getByTestId('pipeline-runs-page')).toBeVisible();
    await expect(page.getByTestId(`run-card-${runId}`)).toBeVisible({ timeout: 15_000 });
    await expect(page.getByTestId(`run-card-${runId}`)).toContainText(/Completed/i);
    await expect(page.getByText(/1 run persisted/)).toBeVisible();

    // ── 9. Stats for the same pipeline ───────────────────────────────────
    await page.goto(`/pipelines/${pipelineId}/stats`);
    await expect(page.getByText('Execution stats')).toBeVisible();
    await expect(page.getByTestId('stats-kpis')).toBeVisible();
    await expect(page.getByTestId('stats-success-rate')).toContainText(/\d+\/\d+/);

    // ── 10. Back on the list, the pipeline we built is there and findable ─
    await page.goto('/pipelines');
    await expect(page.getByTestId('pipelines-page')).toBeVisible();
    await expect(pipelineCards(page)).toHaveCount(1);
    await expect(page.getByTestId(`pipeline-card-${pipelineId}`)).toContainText(name);

    // Seed two more so search has something to exclude, then search.
    const other = await seedPipelineViaApi(request, sub, 'E2E Mega Decoy One');
    await seedPipelineViaApi(request, sub, 'E2E Mega Decoy Two');
    await page.reload();
    await expect(pipelineCards(page)).toHaveCount(3);

    await scopeListTo(page, 'Decoy One');
    await expect(pipelineCards(page)).toHaveCount(1);
    await expect(page.getByTestId(`pipeline-card-${other.id}`)).toBeVisible();

    // ── 11. Bulk-select the searched-for card and archive it ─────────────
    await page.getByTestId('pipeline-select-all').check();
    await page.getByTestId('bulk-archive').click();
    // Archived pipelines drop out of the default view.
    await expect(pipelineCards(page)).toHaveCount(0);

    // …and it landed on the server, not only in the browser.
    const stored = await fetchStoredDefinition(request, other.id, sub);
    expect(stored.status).toBe(200);
    expect((stored.body as { status?: string }).status).toBe('archived');
  });
});
