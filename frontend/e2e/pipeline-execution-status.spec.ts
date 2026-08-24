import { test, expect } from '@playwright/test';
import {
  connectNodes,
  createPipeline,
  expectNodeState,
  findNodeIdByType,
  insertNode,
  publishPipeline,
  readNodeState,
  runPipeline,
  tolerateBackendErrors,
  updateNodeData,
  useIsolatedIdentity,
  waitForRealtime,
  waitForRunStatus,
  webhookAction,
} from './helpers/pipelines';

// ----------------------------------------------------------------------------
// E2E: Live execution status
//
//   1. Nodes move idle → running → completed while a run is in flight
//   2. The toolbar's run-status indicator shows step progress and elapsed time
//   3. The step/run lifecycle really arrives over the WebSocket
//
// SPEC ROT REPAIRED (2026-08-24):
//
//  a) `.react-flow__node[data-state]` MATCHES NOTHING — `data-state` lives on
//     the BaseNode card inside the wrapper. The completion wait was
//     `completed === total && total >= 3` with `total` computed from that
//     selector, i.e. `0 === 0 && 0 >= 3` — permanently false, so the test
//     could only ever time out.
//
//  b) `progress-indicator` DOES NOT EXIST, AND NEITHER DOES A PER-NODE TIMER.
//     Progress and elapsed time are one toolbar chip,
//     `run-status-indicator`, which reads
//     `Running (<done>/<total> steps) · <n>s` while active and
//     `Completed in <n>s` after (PipelineEditorPage.tsx:1310-1336). "Elapsed
//     time appears on running NODES" was describing a UI that never shipped.
//
//  c) THE ELAPSED-TIME TEST ASSERTED NOTHING. It was
//     `if (hasElapsedTime) { expect(hasElapsedTime).toBe(true) } else { … }` —
//     a tautology guarded by its own precondition, with a fallback that
//     scraped node text for `\d+ms|\d+s`.
//
//  d) THE WEBSOCKET TEST WATCHED console.log. It collected any console line
//     containing "pipeline" plus one of "event"/"step"/"run" and asserted the
//     count was > 0, which a single unrelated debug line satisfies. It now
//     reads the actual socket frames.
//
//  e) LLM CONFIG WAS TYPED INTO `locator('select, input').filter({hasText})`,
//     which matches no form control (inputs have no text content), behind an
//     `if (isVisible)`. A freshly inserted LLM node is fully pre-filled
//     anyway (PipelineEditorContext.tsx:97-107), so the whole dance was inert.
// ----------------------------------------------------------------------------

test.describe('Pipeline Execution Status', () => {
  let sub: string;

  test.beforeEach(async ({ page }, testInfo) => {
    tolerateBackendErrors(page, 'pipeline-execution-status');
    sub = await useIsolatedIdentity(page, testInfo.title);
  });

  test('nodes move idle → running → completed during execution', async ({ page, request }) => {
    test.setTimeout(120_000);

    const { id: pipelineId } = await createPipeline(page, 'E2E Status Transitions');

    const triggerId = await findNodeIdByType(page, 'trigger');
    const llmId = await insertNode(page, 'llm');
    const actionId = await insertNode(page, 'action');
    await connectNodes(page, triggerId!, llmId);
    await connectNodes(page, llmId, actionId);
    // A fresh LLM node arrives fully configured; only clear the placeholder so
    // Run does not stop to ask for trigger inputs.
    await updateNodeData(page, llmId, {
      type: 'llm',
      userPromptTemplate: 'Reply with the single word: ok',
    });
    await updateNodeData(page, actionId, webhookAction());

    await publishPipeline(page);

    // Every node starts idle.
    for (const id of [llmId, actionId]) {
      expect(await readNodeState(page, id), `node ${id} before the run`).toBe('idle');
    }

    // Sample the canvas while the run is in flight so `running` is observed,
    // not inferred. The LLM step shells out to the `claude` CLI, so there is
    // real wall-clock time to catch it in.
    const seen = new Set<string>();
    const sampling = (async () => {
      const deadline = Date.now() + 100_000;
      while (Date.now() < deadline) {
        const s = await readNodeState(page, llmId).catch(() => null);
        if (s) seen.add(s);
        if (seen.has('completed') || seen.has('failed')) return;
        await new Promise((r) => setTimeout(r, 150));
      }
    })();

    const runId = await runPipeline(page, request, sub, pipelineId);
    await sampling;

    expect([...seen], 'the LLM node should have been observed running').toContain('running');
    await expectNodeState(page, llmId, ['completed'], 90_000);
    await expectNodeState(page, actionId, ['completed'], 60_000);

    const run = await waitForRunStatus(request, sub, pipelineId, runId, ['completed'], 60_000);
    expect(Object.keys(run.steps as Record<string, unknown>)).toEqual(
      expect.arrayContaining([llmId, actionId]),
    );
  });

  test('the toolbar shows step progress while running and a duration when done', async ({
    page,
    request,
  }) => {
    test.setTimeout(120_000);

    const { id: pipelineId } = await createPipeline(page, 'E2E Status Indicator');

    const triggerId = await findNodeIdByType(page, 'trigger');
    const llmId = await insertNode(page, 'llm');
    await connectNodes(page, triggerId!, llmId);
    await updateNodeData(page, llmId, {
      type: 'llm',
      userPromptTemplate: 'Reply with the single word: ok',
    });
    await publishPipeline(page);

    const indicator = page.getByTestId('run-status-indicator');

    // Collect the indicator's text while the run is in flight.
    const texts: string[] = [];
    const sampling = (async () => {
      const deadline = Date.now() + 100_000;
      while (Date.now() < deadline) {
        const t = await indicator.textContent().catch(() => null);
        if (t) texts.push(t);
        if (texts.some((x) => /Completed in/i.test(x))) return;
        await new Promise((r) => setTimeout(r, 150));
      }
    })();

    const runId = await runPipeline(page, request, sub, pipelineId);
    await waitForRunStatus(request, sub, pipelineId, runId, ['completed'], 90_000);
    await sampling;

    // `Running (0/1 steps) · 1.4s` — progress AND elapsed seconds.
    expect(
      texts.some((t) => /Running \(\d+\/\d+ steps\) · \d+\.\d+s/.test(t)),
      `run-status-indicator never showed progress; saw: ${JSON.stringify(texts.slice(0, 8))}`,
    ).toBe(true);
    // …and it settles on a duration.
    await expect(indicator).toContainText(/Completed in \d+(\.\d+)?s/, { timeout: 20_000 });
  });

  test('the step and run lifecycle arrives over the WebSocket', async ({ page, request }) => {
    test.setTimeout(120_000);

    // Watch the real socket, not console.log.
    const frames: string[] = [];
    page.on('websocket', (ws) => {
      ws.on('framereceived', (f) => {
        const payload = typeof f.payload === 'string' ? f.payload : f.payload.toString('utf8');
        if (payload.includes('pipeline.')) frames.push(payload);
      });
    });

    const { id: pipelineId } = await createPipeline(page, 'E2E Status WS');
    await waitForRealtime(page);

    const triggerId = await findNodeIdByType(page, 'trigger');
    const actionId = await insertNode(page, 'action');
    await connectNodes(page, triggerId!, actionId);
    await updateNodeData(page, actionId, webhookAction());
    await publishPipeline(page);

    const runId = await runPipeline(page, request, sub, pipelineId);
    await waitForRunStatus(request, sub, pipelineId, runId, ['completed'], 60_000);
    await expectNodeState(page, actionId, ['completed'], 30_000);

    const joined = frames.join('\n');
    expect(joined, 'no pipeline frames arrived on the socket').toMatch(/pipeline\.step\./);
    expect(joined).toMatch(/pipeline\.run\.(completed|finished)/);
    expect(joined, 'frames should be about THIS run').toContain(runId);
  });
});
