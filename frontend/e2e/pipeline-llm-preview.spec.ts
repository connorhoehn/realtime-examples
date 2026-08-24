import { test, expect, type Page } from '@playwright/test';
import {
  connectNodes,
  createPipeline,
  expectNodeState,
  findNodeIdByType,
  insertNode,
  publishPipeline,
  runPipeline,
  selectNode,
  tolerateBackendErrors,
  updateNodeData,
  useIsolatedIdentity,
  waitForRunStatus,
} from './helpers/pipelines';

// ----------------------------------------------------------------------------
// E2E: LLM node preview
//
//   1. "Preview with sample context" resolves the prompt templates
//   2. Unknown placeholders are left alone rather than blanked
//   3. The live output panel carries the model's tokens during a real run
//   4. No unexpected console errors across the preview lifecycle
//
// WHAT THIS SPEC USED TO CLAIM, AND WHY NONE OF IT COULD PASS (2026-08-24):
//
//  a) THERE IS NO STREAMING PREVIEW. Every test drove a `preview-button` /
//     `preview-output` pair and asserted that the output text GREW between two
//     samples 2s apart. The LLM node's preview is a template resolver: a
//     "Preview with sample context" disclosure that renders the system and
//     user prompts with `{{context.…}}` substituted from a fixed SAMPLE_CONTEXT
//     (LLMConfig.tsx:54-65, 230-292). It makes no request, streams nothing, and
//     has nothing to cancel. Token streaming happens during a RUN, in
//     `live-output-panel` — which is what test 3 now exercises.
//
//  b) SO "closing config panel cancels preview stream" HAD NO SUBJECT. It is
//     replaced by (2), a property of the resolver that can actually be wrong.
//
//  c) TWO TESTS WERE ENTIRELY OPTIONAL. Both bodies were wrapped in
//     `if (await previewButton.isVisible().catch(() => false)) { … }` against a
//     testid that does not exist — so they did nothing and passed. The error
//     test's payoff was `expect(hasError || !hasOutput).toBe(true)`, which is
//     satisfied by "no output", i.e. by the feature being absent.
//
//  d) THE PROMPT FIELDS WERE NEVER FILLED. `locator('textarea').filter({
//     hasText: /system/i })` matches nothing — a textarea's value is not text
//     content — and the fill was itself behind an `isVisible()` guard. Prompts
//     go in through the dev bridge now.
// ----------------------------------------------------------------------------

/** Keys LLMConfig's preview knows how to substitute (LLMConfig.tsx:54). */
const SAMPLE_TITLE = 'Sample Document Title';

/**
 * The two `<pre>` blocks the open preview renders — resolved system prompt
 * first, resolved user prompt second (LLMConfig.tsx:249-289). They are the
 * only `<pre>`s in the panel, which the callers assert before indexing.
 */
function resolvedBlocks(panel: ReturnType<Page['getByTestId']>) {
  const pres = panel.locator('pre');
  return { pres, system: pres.nth(0), user: pres.nth(1) };
}

test.describe('LLM Node Preview', () => {
  let sub: string;

  test.beforeEach(async ({ page }, testInfo) => {
    tolerateBackendErrors(page, 'pipeline-llm-preview');
    sub = await useIsolatedIdentity(page, testInfo.title);
  });

  test('preview resolves prompt templates against the sample context', async ({ page }) => {
    test.setTimeout(60_000);

    await createPipeline(page, 'E2E LLM Preview');
    const llmId = await insertNode(page, 'llm');
    await updateNodeData(page, llmId, {
      type: 'llm',
      systemPrompt: 'You summarise {{context.doc.title}}.',
      userPromptTemplate: 'Summarise this: {{context.doc.body}}',
    });

    await selectNode(page, llmId);
    const panel = page.getByTestId('config-panel');

    const previewToggle = panel.getByRole('button', { name: /Preview with sample context/i });
    await expect(previewToggle).toBeVisible();

    // Collapsed by default — the resolved text is not on screen yet.
    await expect(panel.getByText(/Resolved system prompt/i)).toHaveCount(0);

    await previewToggle.click();
    await expect(panel.getByText(/Resolved system prompt/i)).toBeVisible();
    await expect(panel.getByText(/Resolved user prompt/i)).toBeVisible();

    // Scope to the RESOLVED blocks. The panel as a whole legitimately still
    // shows `{{context.doc.title}}` — in the insert pills and in the
    // "Sample values:" legend — so asserting over `panel.innerText()` would be
    // asserting about the wrong text.
    const { pres, system: resolvedSystem, user: resolvedUser } = resolvedBlocks(panel);
    await expect(pres).toHaveCount(2);
    await expect(resolvedSystem).toContainText(SAMPLE_TITLE);
    await expect(resolvedUser).toContainText('Lorem ipsum dolor sit amet');
    expect(
      await resolvedSystem.innerText(),
      'the placeholder itself must not survive resolution',
    ).not.toContain('{{context.doc.title}}');

    // Toggling back hides it again.
    await previewToggle.click();
    await expect(panel.getByText(/Resolved system prompt/i)).toHaveCount(0);
  });

  test('preview leaves unknown placeholders visible instead of blanking them', async ({ page }) => {
    test.setTimeout(60_000);

    await createPipeline(page, 'E2E LLM Preview Unknown');
    const llmId = await insertNode(page, 'llm');
    await updateNodeData(page, llmId, {
      type: 'llm',
      systemPrompt: 'System.',
      userPromptTemplate: 'Known: {{context.doc.title}} / Unknown: {{context.nope.missing}}',
    });

    await selectNode(page, llmId);
    const panel = page.getByTestId('config-panel');
    await panel.getByRole('button', { name: /Preview with sample context/i }).click();
    await expect(panel.getByText(/Resolved user prompt/i)).toBeVisible();

    const { pres, user: resolvedUser } = resolvedBlocks(panel);
    await expect(pres).toHaveCount(2);
    // A key the sample context knows is substituted…
    await expect(resolvedUser).toContainText(SAMPLE_TITLE);
    // …and one it does not know is left as-is, so the author can see what is
    // unresolved rather than getting a silently empty prompt.
    await expect(resolvedUser).toContainText('{{context.nope.missing}}');
  });

  test('the live output panel carries the model output during a run', async ({ page, request }) => {
    test.setTimeout(120_000);

    const { id: pipelineId } = await createPipeline(page, 'E2E LLM Live Output');
    const triggerId = await findNodeIdByType(page, 'trigger');
    const llmId = await insertNode(page, 'llm');
    await connectNodes(page, triggerId!, llmId);
    await updateNodeData(page, llmId, {
      type: 'llm',
      streaming: true,
      systemPrompt: 'You are terse.',
      userPromptTemplate: 'Reply with exactly: hello from the pipeline',
    });
    await publishPipeline(page);

    // The panel is mounted only while a run is active, so watch for it.
    const panel = page.getByTestId('live-output-panel');
    let sawPanel = false;
    const sampling = (async () => {
      const deadline = Date.now() + 100_000;
      while (Date.now() < deadline) {
        if (!sawPanel && (await panel.count())) sawPanel = true;
        const state = await page
          .evaluate((id) => {
            const c = document
              .querySelector(`.react-flow__node[data-id="${id}"]`)
              ?.querySelector('[data-pipeline-node="true"]');
            return c?.getAttribute('data-state') ?? null;
          }, llmId)
          .catch(() => null);
        if (state === 'completed' || state === 'failed') return;
        await new Promise((r) => setTimeout(r, 120));
      }
    })();

    const runId = await runPipeline(page, request, sub, pipelineId);
    await sampling;

    expect(sawPanel, 'the live output panel should mount while a run is active').toBe(true);
    await expectNodeState(page, llmId, ['completed'], 60_000);

    // The model really produced output, and it is on the server's step record.
    const run = await waitForRunStatus(request, sub, pipelineId, runId, ['completed'], 60_000);
    const step = (run.steps as Record<string, { output?: unknown }>)[llmId];
    expect(step?.output, 'the LLM step should record its output').toBeTruthy();
    expect(JSON.stringify(step.output).length, 'output should not be empty').toBeGreaterThan(10);
  });

  test('no unexpected console errors across the preview lifecycle', async ({ page }) => {
    test.setTimeout(60_000);

    const consoleErrors: string[] = [];
    page.on('console', (msg) => {
      if (msg.type() !== 'error') return;
      const text = msg.text();
      if (/WebSocket|fetch|NetworkError|Failed to fetch|ERR_/i.test(text)) return;
      consoleErrors.push(text);
    });

    await createPipeline(page, 'E2E LLM Preview Console');
    const llmId = await insertNode(page, 'llm');
    await updateNodeData(page, llmId, {
      type: 'llm',
      systemPrompt: 'System {{context.doc.title}}',
      userPromptTemplate: 'User {{context.doc.body}}',
    });

    // Open the panel, open the preview, close the preview, deselect. The old
    // version wrapped all of this in `if (previewButton.isVisible())`, so the
    // assertion below was reached with nothing having happened.
    await selectNode(page, llmId);
    const panel = page.getByTestId('config-panel');
    const previewToggle = panel.getByRole('button', { name: /Preview with sample context/i });
    await previewToggle.click();
    await expect(panel.getByText(/Resolved system prompt/i)).toBeVisible();
    await previewToggle.click();
    await page.keyboard.press('Escape');
    await page.waitForTimeout(1000);

    expect(consoleErrors, `unexpected console errors: ${consoleErrors.join(' | ')}`).toHaveLength(
      0,
    );
  });
});
