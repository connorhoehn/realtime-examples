import { test, expect } from '@playwright/test';
import {
  connectNodes,
  createPipeline,
  expectNodeState,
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
// E2E: Fork / Join
//
//   1. Trigger → Fork → two LLM branches → Join: both branches run, Join
//      completes after them
//   2. A 3-branch fork runs its branches CONCURRENTLY and the Join waits for
//      every one of them
//
// SPEC ROT REPAIRED (2026-08-24):
//
//  a) THE RUNS NEVER STARTED (test 1). Both LLM prompts embedded
//     `{{ context.input }}`, which makes Run open the trigger-inputs modal
//     instead of triggering (PipelineEditorPage.tsx:121/971). A fresh LLM node
//     is already fully configured, so the prompts only needed the placeholder
//     removed.
//
//  b) `document.querySelector('[data-id=…]').getAttribute('data-state')`
//     RETURNS null (test 2) — `data-state` is on the BaseNode card inside the
//     wrapper. So `sawConcurrent` could only resolve through its
//     `.catch(() => false)`, and `toHaveAttribute('data-state', 'completed')`
//     on the wrapper could never pass.
//
//  c) CONCURRENCY WAS TESTED BY POLLING THE DOM for two nodes showing
//     `running` in the same animation frame. Even with the selector fixed that
//     is a race against the executor: three webhook steps finish in
//     milliseconds and a 120ms poll will usually miss the overlap, so the test
//     would have been flaky in the direction of false failure. Concurrency is
//     now proved from the server's own step timings — the branches' start/end
//     intervals must actually overlap — which is the claim being made and is
//     not sensitive to poll timing.
// ----------------------------------------------------------------------------

interface StepRecord {
  status: string;
  startedAt?: string;
  completedAt?: string;
}

const ms = (iso?: string) => (iso ? new Date(iso).getTime() : NaN);

test.describe('Pipeline Fork-Join E2E', () => {
  let sub: string;

  test.beforeEach(async ({ page }, testInfo) => {
    tolerateBackendErrors(page, 'pipeline-fork-join');
    sub = await useIsolatedIdentity(page, testInfo.title);
  });

  test('fork-join: both LLM branches execute and Join completes', async ({ page, request }) => {
    test.setTimeout(120_000);

    const { id: pipelineId } = await createPipeline(page, 'E2E Fork-Join');

    const triggerId = await findNodeIdByType(page, 'trigger');
    const forkId = await insertNode(page, 'fork');
    const llmAId = await insertNode(page, 'llm');
    const llmBId = await insertNode(page, 'llm');
    const joinId = await insertNode(page, 'join');

    await connectNodes(page, triggerId!, forkId);
    await connectNodes(page, forkId, llmAId, { sourceHandle: 'branch-0' });
    await connectNodes(page, forkId, llmBId, { sourceHandle: 'branch-1' });
    await connectNodes(page, llmAId, joinId, { targetHandle: 'in-0' });
    await connectNodes(page, llmBId, joinId, { targetHandle: 'in-1' });

    await updateNodeData(page, forkId, { type: 'fork', branchCount: 2 });
    await updateNodeData(page, joinId, { type: 'join', mode: 'all', mergeStrategy: 'merge' });
    await updateNodeData(page, llmAId, {
      type: 'llm',
      systemPrompt: 'You are branch A.',
      userPromptTemplate: 'Reply with the single word: alpha',
    });
    await updateNodeData(page, llmBId, {
      type: 'llm',
      systemPrompt: 'You are branch B.',
      userPromptTemplate: 'Reply with the single word: beta',
    });

    await expect(page.locator('.react-flow__node')).toHaveCount(5);
    await publishPipeline(page);

    const runId = await runPipeline(page, request, sub, pipelineId);

    await expectNodeState(page, llmAId, ['completed'], 90_000);
    await expectNodeState(page, llmBId, ['completed'], 90_000);
    await expectNodeState(page, joinId, ['completed'], 60_000);

    const run = await waitForRunStatus(request, sub, pipelineId, runId, ['completed'], 60_000);
    const steps = run.steps as Record<string, StepRecord>;
    for (const id of [forkId, llmAId, llmBId, joinId]) {
      expect(steps[id]?.status, `step ${id}`).toBe('completed');
    }
    // The Join cannot FINISH before both branches have. (Its `startedAt` is
    // stamped when the step is entered, before it blocks on its remaining
    // inputs, so `startedAt` legitimately precedes the last branch's end —
    // measured at ~200ms early. `completedAt` is the barrier being claimed.)
    expect(ms(steps[joinId].completedAt)).toBeGreaterThanOrEqual(
      Math.max(ms(steps[llmAId].completedAt), ms(steps[llmBId].completedAt)),
    );
  });

  test('a 3-branch fork runs its branches concurrently and the join waits for all', async ({
    page,
    request,
  }) => {
    test.setTimeout(120_000);

    const { id: pipelineId } = await createPipeline(page, 'E2E Fork-Join x3');

    const triggerId = await findNodeIdByType(page, 'trigger');
    const forkId = await insertNode(page, 'fork');
    const branchIds = [
      await insertNode(page, 'action'),
      await insertNode(page, 'action'),
      await insertNode(page, 'action'),
    ];
    const joinId = await insertNode(page, 'join');

    await connectNodes(page, triggerId!, forkId);
    for (const [i, id] of branchIds.entries()) {
      await connectNodes(page, forkId, id, { sourceHandle: `branch-${i}` });
      await connectNodes(page, id, joinId, { targetHandle: `in-${i}` });
      await updateNodeData(page, id, webhookAction());
    }
    await updateNodeData(page, forkId, { type: 'fork', branchCount: 3 });
    await updateNodeData(page, joinId, { type: 'join', mode: 'all', mergeStrategy: 'merge' });

    await expect(page.locator('.react-flow__node')).toHaveCount(6);
    await publishPipeline(page);

    const runId = await runPipeline(page, request, sub, pipelineId);
    for (const id of branchIds) await expectNodeState(page, id, ['completed'], 60_000);
    await expectNodeState(page, joinId, ['completed'], 60_000);

    const run = await waitForRunStatus(request, sub, pipelineId, runId, ['completed'], 60_000);
    const steps = run.steps as Record<string, StepRecord>;
    for (const id of branchIds) expect(steps[id]?.status, `branch ${id}`).toBe('completed');
    expect(steps[joinId]?.status).toBe('completed');

    // CONCURRENT, not sequential: at least one pair of branches has
    // overlapping [startedAt, completedAt] intervals. Sequential execution
    // would give three disjoint intervals.
    const intervals = branchIds.map((id) => [
      ms(steps[id].startedAt),
      ms(steps[id].completedAt),
    ]);
    const overlaps = intervals.some(([aStart, aEnd], i) =>
      intervals.some(([bStart, bEnd], j) => j !== i && aStart <= bEnd && bStart <= aEnd),
    );
    expect(
      overlaps,
      `fork branches ran sequentially; intervals were ${JSON.stringify(
        branchIds.map((id) => [steps[id].startedAt, steps[id].completedAt]),
      )}`,
    ).toBe(true);

    // …and the join did not FINISH until the last branch had. (A join's
    // `startedAt` is stamped when it is first entered and before it blocks on
    // its outstanding inputs, so it can precede the last branch's end; the
    // barrier the join promises is on completion.)
    const lastBranchEnd = Math.max(...branchIds.map((id) => ms(steps[id].completedAt)));
    expect(ms(steps[joinId].completedAt)).toBeGreaterThanOrEqual(lastBranchEnd);
  });
});
