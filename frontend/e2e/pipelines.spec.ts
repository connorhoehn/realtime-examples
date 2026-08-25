import { test, expect, type Page } from '@playwright/test';
import {
  authHeaders,
  clearPipelineCache,
  connectNodes,
  createPipeline,
  fetchStoredDefinition,
  getDefinition,
  insertNode,
  publishPipeline,
  seedPipelineViaApi,
  tolerateBackendErrors,
  uniquePipelineName,
  useIsolatedIdentity,
  waitForRealtime,
  waitForRuns,
  waitForRunStatus,
} from './helpers/pipelines';

// ----------------------------------------------------------------------------
// E2E: Pipelines list + editor
//
//   1. /pipelines list — empty state + create-new flow
//   2. /pipelines/:id editor — palette → quick-insert → LLM config
//   3. Publish + Run lifecycle (runs execute SERVER-SIDE in platform-api)
//   4. TAGS row default-hidden behavior
//
// ISOLATION (read this before adding a spec here).
//
// Runs and definitions live in platform-api now, not in localStorage, so
// clearing `ws_pipelines_v1*` isolates nothing — it only drops a write-through
// cache. Every spec therefore takes its own server-side identity via
// `useIsolatedIdentity()` in `beforeEach`, which gives it a private, EMPTY
// pipeline list and its own read-rate-limit budget. See the long comment on
// that helper for why the shared `dev-user` bucket made the tail of this file
// fail with 429s while each spec passed alone.
//
// Consequences: absolute list assertions are legitimate again, and specs may
// run alone, in any order, or as a full file with the same result.
//
// ONE MORE GATE, ADDED 2026-08-24 while repairing the sibling specs. The canvas
// learns about step transitions ONLY from the WebSocket and does not rehydrate
// them on reload, so a run triggered before the app's pipeline `subscribe`
// frame is registered leaves every node at `idle` for good. That window is
// widest on the first navigation of a session (Vite still compiling) and it
// made the first test of a whole-family run fail intermittently. Every Run
// click here is now preceded by `waitForRealtime(page)`, which waits for the
// connected indicator AND for the subscribe frame to be on the wire.
//
// Environment:
//   - Vite dev server on http://localhost:15174 (or PLAYWRIGHT_BASE_URL)
//   - VITE_DEV_BYPASS_AUTH=true (skips Cognito)
//   - platform-api on :13001 with SKIP_AUTH=true — REQUIRED, runs are executed
//     server-side; there is no in-browser MockExecutor any more.
// ----------------------------------------------------------------------------

// HTML5 drag-and-drop with custom dataTransfer types is not reliably
// supported by the Chromium DevTools Protocol in headless mode, and React
// Flow's connect-handle drag is similarly fragile. To keep workflow tests
// deterministic, we drive the editor through the dev-only imperative bridge
// exposed at `window.__pipelineEditor` (see useDevEditorBridge.ts). The
// bridge is stripped from production builds via import.meta.env.DEV.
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

test.describe('Pipelines E2E', () => {
  /**
   * The server-side subject the current spec owns. Set in `beforeEach`;
   * specs use it for out-of-browser reads and API seeding as themselves.
   *
   * Module-scoped is safe: a Playwright worker runs its tests one at a time
   * and each worker is its own process.
   */
  let identity = '';

  test.beforeEach(async ({ page }, testInfo) => {
    tolerateBackendErrors(page);
    // Private server-side user for this spec — see helpers/pipelines.ts.
    identity = await useIsolatedIdentity(page, testInfo.title.slice(0, 24));
    await clearPipelineCache(page);
  });

  test('empty state → create new pipeline → land in editor with Trigger pre-placed', async ({ page }) => {
    await page.goto('/pipelines');

    // Page mounts.
    await expect(page.getByTestId('pipelines-page')).toBeVisible();

    // This spec's user owns no pipelines, so the list really is empty and the
    // empty state is assertable — that is what per-spec identity buys.
    await expect(page.locator('[data-testid^="pipeline-card-"]')).toHaveCount(0);
    await expect(page.getByTestId('empty-state-demo')).toBeVisible();

    const newBtn = page.getByTestId('new-pipeline-btn');
    await expect(newBtn).toBeVisible();
    await newBtn.click();

    // Modal opens.
    const nameInput = page.getByTestId('new-pipeline-name');
    await expect(nameInput).toBeVisible();
    await nameInput.fill('E2E Pipeline');
    await page.getByTestId('new-pipeline-confirm').click();

    // Navigated to /pipelines/:id and editor mounted.
    await expect(page).toHaveURL(/\/pipelines\/[^/]+$/);
    await expect(page.getByTestId('pipeline-editor')).toBeVisible();
    await expect(page.getByTestId('node-palette')).toBeVisible();

    // Trigger node is pre-placed by createPipeline().
    // BaseNode renders `data-state=...`; trigger is the only node so far.
    const nodes = page.locator('.react-flow__node');
    await expect(nodes).toHaveCount(1);
  });

  test('add LLM node, configure it, publish, and run to completion', async ({ page, request }) => {
    test.setTimeout(90_000);

    // Bootstrap: create pipeline through UI to get an ID + ensure router state.
    const { id: pipelineId } = await createPipeline(page, 'E2E Run Pipeline');

    // Insert an LLM node and wire it to the pre-placed Trigger via the
    // dev-only imperative bridge (drag-drop + handle-drag are unreliable in
    // headless Chromium, see useDevEditorBridge.ts).
    const llmId = await insertNodeViaBridge(page, 'llm');
    const triggerId = await findNodeIdByType(page, 'trigger');
    if (!triggerId) throw new Error('Trigger node not present after pipeline creation');
    await connectViaBridge(page, triggerId, llmId);

    // Two nodes now: trigger + llm.
    const nodes = page.locator('.react-flow__node');
    await expect(nodes).toHaveCount(2);

    // Open LLM config — click the LLM node. (React Flow nodes are
    // selectable on click; selectedNodeId then shows ConfigPanel.)
    const llmNode = page.locator(`.react-flow__node[data-id="${llmId}"]`);
    await llmNode.click();
    const configPanel = page.getByTestId('config-panel');
    await expect(configPanel).toBeVisible();

    // Fill in provider + model + system prompt + user prompt.
    // The selects/textareas inside the config panel don't have testids yet, so
    // we scope by role within the panel and rely on label text.
    // TODO(agent-3): add data-testid="llm-config-{provider,model,system-prompt,user-prompt}".
    const providerSel = configPanel.locator('select').nth(0);
    const modelSel = configPanel.locator('select').nth(1);
    const systemPrompt = configPanel.locator('textarea').first();

    if (await providerSel.count()) {
      await providerSel.selectOption({ index: 0 });
    }
    if (await modelSel.count()) {
      await modelSel.selectOption({ index: 0 });
    }
    if (await systemPrompt.count()) {
      await systemPrompt.fill('You are a helpful assistant.');
    }
    // User prompt template uses CodeEditor (contenteditable). Type into it.
    //
    // Deliberately NO `{{context.…}}` placeholder. Any such reference makes
    // the pipeline "expect input data", so the Run button opens the Trigger
    // inputs modal instead of starting a run
    // (extractTriggerInputKeys + handleRunClick, PipelineEditorPage.tsx:121,
    // 971-977). The old prompt here was `Summarize: {{ context.input }}`,
    // which is exactly why no node ever left idle and the assertion below
    // had to be wrapped in a try/catch.
    const userPromptEditor = configPanel
      .locator('[contenteditable="true"], textarea')
      .last();
    await expect(userPromptEditor).toBeVisible();
    await userPromptEditor.click();
    // The field is pre-filled with `{{context.input}}` (defaultNodeData),
    // and typing into a CodeEditor appends — clear it, or the placeholder
    // survives and the Run button opens the trigger-inputs modal.
    await page.keyboard.press('ControlOrMeta+a');
    await page.keyboard.press('Delete');
    await page.keyboard.type('Reply with the single word OK.');
    // Guard the above: no `{{context.…}}` may remain, or nothing will run.
    const promptText = (await getDefinition(page))?.nodes.find((n) => n.id === llmId)?.data
      .userPromptTemplate as string | undefined;
    expect(promptText, 'user prompt must not carry a trigger-input placeholder').not.toMatch(
      /\{\{\s*context\./,
    );

    // Publish (one click, no confirm modal) and check the version badge flips.
    await publishPipeline(page);

    // Click Run.
    const runBtn = page.getByTestId('run-button');
    await expect(runBtn).toBeEnabled();
    await runBtn.click();

    // The LLM node is wired to the Trigger, so the executor must run it to
    // completion — and this step really does call the model (~3-6s in the dev
    // stack). Assert the SERVER's verdict first: if the model call fails, the
    // failure message names the reason instead of "locator not found".
    const runs = await waitForRuns(request, identity, pipelineId, 1, 30_000);
    const run = await waitForRunStatus(
      request, identity, pipelineId, runs[0].id, ['completed', 'failed'], 60_000,
    );
    const llmStep = Object.values(run.steps as Record<string, { nodeId: string; status: string; error?: string; llm?: { response?: string } }>)
      .find((s) => s.nodeId === llmId);
    expect(
      run.status,
      `run did not complete — llm step ${llmStep?.status}: ${llmStep?.error ?? 'no error recorded'}`,
    ).toBe('completed');
    expect(llmStep?.llm?.response, 'LLM step must record a model response').toBeTruthy();

    // …and the canvas mirrors it.
    await expect(
      page.locator(`.react-flow__node[data-id="${llmId}"] [data-state="completed"]`),
    ).toBeVisible({ timeout: 20_000 });
  });

  // --------------------------------------------------------------------------
  // TAGS row
  //
  // The row is hidden by default and revealed from the overflow menu
  // ("Show tags", `data-testid="toggle-tags-row"`, PipelineEditorPage.tsx:1644)
  // — the choice persists in localStorage under `ws_pipelines_v1_show_tags`
  // (PipelineEditorPage.tsx:1078-1085).
  //
  // The reveal half of this spec used to look for a `show-tags-toggle` testid
  // that has never existed, inside an `if (count > 0)` — so it silently did
  // nothing and the spec passed while only ever checking the default state.
  // --------------------------------------------------------------------------
  test('TAGS row is hidden by default and revealed via the overflow toggle', async ({ page }) => {
    await createPipeline(page, 'E2E Tags Pipeline');

    const tagsRow = page.getByTestId('tags-row');
    await expect(tagsRow).toHaveCount(0);

    // Reveal.
    await page.getByTestId('overflow-menu-btn').click();
    await page.getByTestId('toggle-tags-row').click();
    await expect(tagsRow).toBeVisible();

    // The preference survives a reload…
    await page.reload();
    await expect(page.getByTestId('pipeline-editor')).toBeVisible();
    await expect(tagsRow).toBeVisible();

    // …and the same control hides it again.
    await page.getByTestId('overflow-menu-btn').click();
    await page.getByTestId('toggle-tags-row').click();
    await expect(tagsRow).toHaveCount(0);
  });

  // --------------------------------------------------------------------------
  // Validation gate
  //
  // Publish is disabled while the pipeline has any `severity: 'error'`
  // validation issue (canPublish = hasUnpublishedChanges && !hasErrors,
  // PipelineEditorPage.tsx:927). Orphan/unreachable nodes are only *warnings*
  // (validatePipeline.ts:341), so the gate has to be provoked with a real
  // error — MISSING_CONFIG.
  //
  // This spec used to insert an LLM node and expect it to be missing config.
  // It isn't any more: `defaultNodeData` ships a fully-populated LLM node
  // (provider/model/systemPrompt/userPromptTemplate all set,
  // PipelineEditorContext.tsx:97-107), so a fresh LLM node is VALID and
  // Publish stayed enabled. The condition node is the one that still lands
  // empty (`expression: ''`, PipelineEditorContext.tsx:111) and checkCondition
  // (validatePipeline.ts:283) turns that into MISSING_CONFIG.
  // --------------------------------------------------------------------------
  test('validation gate: publish disabled until MISSING_CONFIG errors are resolved', async ({ page }) => {
    await createPipeline(page, 'E2E Validation Gate');

    const conditionId = await insertNodeViaBridge(page, 'condition');
    const triggerId = await findNodeIdByType(page, 'trigger');
    if (!triggerId) throw new Error('Trigger node missing after pipeline create');
    await connectViaBridge(page, triggerId, conditionId);
    await expect(page.locator('.react-flow__node')).toHaveCount(2);

    // Validation indicator surfaces the missing-config error.
    await expect(page.getByTestId('validation-indicator')).toBeVisible();

    const publishBtn = page.getByTestId('publish-button');
    await expect(publishBtn).toBeVisible();
    await expect(publishBtn).toBeDisabled();

    // Fill the required expression — clears MISSING_CONFIG, enables Publish.
    await updateNodeDataViaBridge(page, conditionId, {
      type: 'condition',
      expression: "context.branch === 'yes'",
    });

    await expect(publishBtn).toBeEnabled();

    // Grammar gate (2026-08 screenshot bug): `1 === 1` used to publish fine
    // and then FAIL at run time with the executor's "Condition expression is
    // not supported" step error. The editor now mirrors the executor grammar,
    // so an out-of-grammar expression must block Publish at AUTHOR time and
    // the validation popover must TEACH the grammar.
    await updateNodeDataViaBridge(page, conditionId, {
      type: 'condition',
      expression: '1 === 1',
    });
    await expect(publishBtn).toBeDisabled();
    await page.getByTestId('validation-indicator').click();
    await expect(page.getByText('UNSUPPORTED_CONDITION_EXPRESSION')).toBeVisible();
    await expect(page.getByText(/Supported grammar/)).toBeVisible();
    await page.getByTestId('validation-indicator').click(); // close popover

    // Back to a grammar-conforming expression — the gate must release.
    await updateNodeDataViaBridge(page, conditionId, {
      type: 'condition',
      expression: "context.branch === 'yes'",
    });
    await expect(publishBtn).toBeEnabled();

    // And the converse, so this spec fails if the gate stops responding to
    // errors at all: emptying the expression must disable Publish again.
    await updateNodeDataViaBridge(page, conditionId, { type: 'condition', expression: '' });
    await expect(publishBtn).toBeDisabled();
  });

  // --------------------------------------------------------------------------
  // Validation gate — LLM empty prompt (2026-08 audit).
  //
  // The agent node has always treated an empty prompt as MISSING_CONFIG;
  // this pins the llm node to the same contract: empty systemPrompt /
  // userPromptTemplate are ERRORS (checkLLM, validatePipeline.ts) and the
  // Publish button must respond to them in both directions.
  // --------------------------------------------------------------------------
  test('validation gate: llm with empty prompts blocks publish (and recovers)', async ({ page }) => {
    await createPipeline(page, 'E2E LLM Empty Prompt');

    const llmId = await insertNodeViaBridge(page, 'llm');
    const triggerId = await findNodeIdByType(page, 'trigger');
    if (!triggerId) throw new Error('Trigger node missing after pipeline create');
    await connectViaBridge(page, triggerId, llmId);

    // Fresh llm nodes ship fully-populated defaults, so Publish starts enabled.
    const publishBtn = page.getByTestId('publish-button');
    await expect(publishBtn).toBeEnabled();

    // Empty the prompts — MISSING_CONFIG errors must disable Publish.
    await updateNodeDataViaBridge(page, llmId, {
      type: 'llm',
      provider: 'bedrock',
      model: 'claude-sonnet-4-6',
      systemPrompt: '',
      userPromptTemplate: '',
    });
    await expect(page.getByTestId('validation-indicator')).toContainText(/error/i);
    await expect(publishBtn).toBeDisabled();

    // Restore the prompts — the gate must release.
    await updateNodeDataViaBridge(page, llmId, {
      type: 'llm',
      provider: 'bedrock',
      model: 'claude-sonnet-4-6',
      systemPrompt: 'You are a helpful assistant.',
      userPromptTemplate: '{{context.input}}',
    });
    await expect(publishBtn).toBeEnabled();
  });

  // --------------------------------------------------------------------------
  // Bulk publish consumes validation errors (2026-08 audit).
  //
  // The editor's Publish button always gated on validatePipeline, but the
  // list page's bulk-publish called the API directly — an empty-prompt
  // pipeline could go live without ever passing validation. The storage
  // layer now enforces the same gate (PublishBlockedError,
  // pipelineStorageRemote.ts), and bulk publish reports blocked pipelines.
  // --------------------------------------------------------------------------
  test('bulk publish: pipeline with validation errors is blocked, stays draft', async ({ page, request }) => {
    // Seed an INVALID pipeline via the API: trigger → llm with empty prompts.
    const name = uniquePipelineName('E2E Bulk Blocked');
    const seeded = await seedPipelineViaApi(request, identity, name, {
      status: 'draft', // the helper defaults to 'published'
      nodes: [
        {
          id: 'trg',
          type: 'trigger',
          position: { x: 40, y: 120 },
          data: { type: 'trigger', triggerType: 'manual' },
        },
        {
          id: 'llm1',
          type: 'llm',
          position: { x: 340, y: 120 },
          data: {
            type: 'llm',
            provider: 'bedrock',
            model: 'claude-sonnet-4-6',
            systemPrompt: '',
            userPromptTemplate: '',
          },
        },
      ],
      edges: [{ id: 'e1', source: 'trg', sourceHandle: 'out', target: 'llm1', targetHandle: 'in' }],
    });

    await page.goto('/pipelines');
    await expect(page.getByTestId(`pipeline-card-${seeded.id}`)).toBeVisible();

    // Select it and bulk-publish.
    await page.getByTestId(`pipeline-card-${seeded.id}`).hover();
    await page.getByTestId(`pipeline-select-${seeded.id}`).click();
    await expect(page.getByTestId('bulk-action-bar')).toBeVisible();
    await page.getByTestId('bulk-publish').click();

    // The toast reports the block, and the SERVER still holds a draft.
    await expect(page.getByText(/blocked 1 with validation errors/i)).toBeVisible({ timeout: 10_000 });
    const stored = await fetchStoredDefinition(
      { get: (url: string) => request.get(url, { headers: authHeaders(identity) }) },
      seeded.id,
    );
    expect((stored.body as { status?: string } | null)?.status).not.toBe('published');
  });

  // --------------------------------------------------------------------------
  // Approval flow
  //
  // A pipeline with Trigger → Approval pauses at the approval node
  // (data-state="awaiting", MockExecutor.ts:804) and emits a row on
  // /pipelines/approvals. Clicking Approve resolves the pending promise and
  // the run resumes. Empty approvers list is treated as "(anyone)" per
  // PendingApprovalsPage.tsx:160-162.
  // --------------------------------------------------------------------------
  test('approval flow: run blocks at approval node, /pipelines/approvals resolves it', async ({ page }) => {
    test.setTimeout(60_000);

    await createPipeline(page, 'E2E Approval Flow');

    const approvalId = await insertNodeViaBridge(page, 'approval');
    // Approval requires at least one approver to pass validation
    // (validatePipeline.ts:250 — APPROVAL_NO_APPROVERS).
    await updateNodeDataViaBridge(page, approvalId, {
      type: 'approval',
      approvers: [{ type: 'user', value: 'e2e-tester' }],
      requiredCount: 1,
    });
    const triggerId = await findNodeIdByType(page, 'trigger');
    if (!triggerId) throw new Error('Trigger node missing');
    await connectViaBridge(page, triggerId, approvalId);

    // Publish.
    await publishPipeline(page);

    // Run. Approval node should enter `awaiting` state.
    await waitForRealtime(page);
    await page.getByTestId('run-button').click();
    await expect(
      page.locator(`.react-flow__node[data-id="${approvalId}"] [data-state="awaiting"]`),
    ).toBeVisible({ timeout: 10_000 });

    // Navigate to the approvals queue and resolve.
    await page.goto('/pipelines/approvals');
    await expect(page.getByTestId('pending-approvals-page')).toBeVisible();

    // Approval card uses `approval-card-{runId}` — runId is dynamic, so locate
    // by the approve button selector that wraps the same prefix.
    const approveBtn = page.locator('[data-testid^="approve-"]').first();
    await expect(approveBtn).toBeVisible({ timeout: 10_000 });
    await approveBtn.click();

    // After approval, the run resumes and the card disappears (optimistically
    // first, then for real after `pipeline.approval.recorded` fires).
    await expect(page.locator('[data-testid^="approval-card-"]')).toHaveCount(0, {
      timeout: 10_000,
    });
  });

  // --------------------------------------------------------------------------
  // Run detail (formerly "run replay")
  //
  // Two pieces of rot here, both about asserting things that no longer exist.
  //
  // The spec seeded history with `window.__pipelineDemo.seed()`, which writes
  // localStorage only (seedDemoData.ts:29-34), while the page fetches the run
  // from the API (PipelineRunReplayPage.tsx:160-168) — so the page rendered
  // its `pipeline-replay-missing` fallback. It now runs a real pipeline.
  //
  // And the transport scrubber it asserted is GONE: commit 9361a18e rewrote
  // this page around a tab bar (Steps / Executor Log) and dropped
  // `<Scrubber replay={replay} />`. `replay/Scrubber.tsx` still exists but
  // nothing imports it. So the spec now asserts the run-detail UI that is
  // actually shipped.
  // --------------------------------------------------------------------------
  test('run detail: a real recorded run renders its steps and executor log', async ({ page, request }) => {
    test.setTimeout(60_000);

    const { id: pipelineId } = await createPipeline(page, 'E2E Replay');
    const actionId = await insertNodeViaBridge(page, 'action');
    const triggerId = await findNodeIdByType(page, 'trigger');
    if (!triggerId) throw new Error('Trigger node not present');
    await connectViaBridge(page, triggerId, actionId);
    // `notify` is simulated server-side but always completes — this spec is
    // about the replay UI, not about what the action did.
    await updateNodeDataViaBridge(page, actionId, {
      type: 'action',
      actionType: 'notify',
      config: { channel: 'general', message: 'e2e' },
    });

    await publishPipeline(page);
    await waitForRealtime(page);
    await page.getByTestId('run-button').click();

    // The server owns the run's outcome; wait on it, not on the canvas.
    const runs = await waitForRuns(request, identity, pipelineId);
    const runId = runs[0].id;
    await waitForRunStatus(request, identity, pipelineId, runId, ['completed', 'failed']);

    // Deep-link straight to the run — nothing from this page's state may be
    // needed to resolve it.
    await page.goto(`/pipelines/${pipelineId}/runs/${runId}`);
    // Give the page room: it resolves the run through `/api/v2/…/runs/:runId`,
    // whose live-then-stored fallback can lag a freshly finished run by a
    // beat. Same assertion, more patience — `pipeline-replay-missing` is the
    // failure mode this must not accept.
    await expect(page.getByTestId('pipeline-replay')).toBeVisible({ timeout: 20_000 });
    await expect(page.getByTestId('pipeline-replay-missing')).toHaveCount(0);
    await expect(page.getByTestId('replay-subtitle')).toContainText(/Run from/i);
    await expect(page.getByTestId('replay-cost')).toBeVisible();

    // Steps tab is the default view and lists the executed action step.
    await expect(page.getByTestId('run-replay-tabs')).toBeVisible();
    await expect(page.getByTestId('run-replay-tab-steps')).toHaveAttribute('aria-selected', 'true');
    await expect(page.getByTestId('pipeline-replay')).toContainText(/Action/i);

    // Executor Log tab swaps in the audit trail.
    await page.getByTestId('run-replay-tab-log').click();
    await expect(page.getByTestId('executor-log')).toBeVisible();
  });

  // --------------------------------------------------------------------------
  // Bulk actions
  //
  // Selecting two cards and clicking bulk-archive flips their status to
  // 'archived' through platform-api (PipelinesPage.tsx:860-878). Archived
  // pipelines are hidden from the default list view, so the visible card count
  // drops.
  //
  // The seeding here used to be `window.__pipelineDemo.seed()`, which writes
  // localStorage only and is invisible to the server-backed list — the spec
  // counted zero cards. Seed through the API as this spec's own user instead:
  // the list then holds exactly these three pipelines and nothing else, in any
  // run order.
  // --------------------------------------------------------------------------
  test('bulk actions: select two cards and archive removes them from default view', async ({ page, request }) => {
    const seeded = [];
    for (const n of ['Alpha', 'Bravo', 'Charlie']) {
      seeded.push(await seedPipelineViaApi(request, identity, uniquePipelineName(`E2E Bulk ${n}`)));
    }

    await page.goto('/pipelines');
    await expect(page.getByTestId('pipelines-page')).toBeVisible();
    const cards = page.locator('[data-testid^="pipeline-card-"]');
    await expect(cards).toHaveCount(3);

    // Select the first two pipelines via their checkboxes. The checkbox is
    // only rendered when the card is hovered, selected, or any other card is
    // selected (PipelinesPage.tsx:251 — checkboxVisible). Hover first.
    const [a, b] = seeded;
    await page.getByTestId(`pipeline-card-${a.id}`).hover();
    await page.getByTestId(`pipeline-select-${a.id}`).click();
    await page.getByTestId(`pipeline-card-${b.id}`).hover();
    await page.getByTestId(`pipeline-select-${b.id}`).click();

    // Bulk action bar appears with count = 2.
    await expect(page.getByTestId('bulk-action-bar')).toBeVisible();
    await expect(page.getByTestId('bulk-count')).toContainText('2');

    // Archive selected. Archived pipelines are hidden by default → only the
    // untouched third pipeline remains visible.
    await page.getByTestId('bulk-archive').click();
    await expect(cards).toHaveCount(1);
    await expect(page.getByTestId(`pipeline-card-${seeded[2].id}`)).toBeVisible();

    // And the archive landed on the SERVER, not just in the browser.
    const stored = await fetchStoredDefinition(
      { get: (url: string) => request.get(url, { headers: authHeaders(identity) }) },
      a.id,
    );
    expect((stored.body as { status?: string } | null)?.status).toBe('archived');
  });

  // --------------------------------------------------------------------------
  // Run history display
  //
  // Create a pipeline, run it to completion, then navigate to
  // /pipelines/:id/runs and verify the completed run appears in the list with
  // status and a timestamp.
  //
  // NOTE ON SCOPE: this asserts the SAME-SESSION path. `PipelineRunsPage`
  // reads localStorage only (PipelineRunsPage.tsx:18-19), and it is
  // `PipelineRunsContext` — mounted by the editor — that writes terminal runs
  // there (PipelineRunsContext.tsx:248-265). Opening the runs page in a fresh
  // browser shows nothing even though platform-api has the run; that gap is
  // written up as a product bug, not silently absorbed here.
  // --------------------------------------------------------------------------
  test('completed run appears on /pipelines/:id/runs page with status and metadata', async ({ page, request }) => {
    test.setTimeout(60_000);

    const { id: pipelineId } = await createPipeline(page, 'E2E Runs Page Test');

    // An `action`/`notify` step: fast and deterministic. The subject here is
    // the runs page, so this deliberately does NOT depend on a model call —
    // LLM execution has its own spec. (The old config, `provider: 'mock'` +
    // `model: 'mock-model'`, is dead: the in-browser MockExecutor is gone and
    // the server shells out to the `claude` CLI, which fails with "claude
    // exited 1" on a mock model name.)
    const actionId = await insertNodeViaBridge(page, 'action');
    const triggerId = await findNodeIdByType(page, 'trigger');
    if (!triggerId) throw new Error('Trigger node not present');
    await connectViaBridge(page, triggerId, actionId);
    await updateNodeDataViaBridge(page, actionId, {
      type: 'action',
      actionType: 'notify',
      config: { channel: 'general', message: 'e2e' },
    });

    await publishPipeline(page);
    await waitForRealtime(page);
    await page.getByTestId('run-button').click();

    // Wait for the run to reach a terminal state ON THE SERVER, then let the
    // page settle so PipelineRunsContext has persisted it.
    const runs = await waitForRuns(request, identity, pipelineId);
    await waitForRunStatus(request, identity, pipelineId, runs[0].id, ['completed']);
    await expect(
      page.locator(`.react-flow__node[data-id="${actionId}"] [data-state="completed"]`),
    ).toBeVisible({ timeout: 20_000 });

    await page.goto(`/pipelines/${pipelineId}/runs`);
    await expect(page.getByTestId('pipeline-runs-page')).toBeVisible();

    const runCards = page.locator('[data-testid^="run-card-"]');
    await expect(runCards).toHaveCount(1);
    const firstRun = runCards.first();
    await expect(firstRun).toContainText(/completed/i);

    // Timestamp present (ISO-like date or relative time).
    const runText = (await firstRun.textContent()) ?? '';
    expect(runText, `run card text: ${runText}`).toMatch(/\d{4}-\d{2}-\d{2}|ago|just now|\d{2}:\d{2}/i);
  });

  // --------------------------------------------------------------------------
  // Live execution indicators
  //
  // The canvas must mirror the server's step lifecycle: the node leaves `idle`
  // while the run is in flight and lands on `completed` when the step
  // succeeds. The states a node can carry are idle | running | completed |
  // failed | awaiting (nodeComponents.test.tsx:124-129) — there is no
  // 'pending', which is why the old selector list included a value the app
  // never renders.
  // --------------------------------------------------------------------------
  test('live running indicators: data-state transitions and visual feedback', async ({ page, request }) => {
    test.setTimeout(60_000);

    const { id: pipelineId } = await createPipeline(page, 'E2E State Transitions Test');

    // `action`/`notify` is a fast, deterministic server-side step, so the
    // running→completed transition is observable without waiting on a model.
    const actionId = await insertNodeViaBridge(page, 'action');
    const triggerId = await findNodeIdByType(page, 'trigger');
    if (!triggerId) throw new Error('Trigger node not present');
    await connectViaBridge(page, triggerId, actionId);
    await updateNodeDataViaBridge(page, actionId, {
      type: 'action',
      actionType: 'notify',
      config: { channel: 'general', message: 'e2e' },
    });

    await publishPipeline(page);
    await waitForRealtime(page);
    await page.getByTestId('run-button').click();

    const actionNode = page.locator(`.react-flow__node[data-id="${actionId}"]`);

    // Out of idle, then all the way to completed.
    await expect(
      actionNode.locator('[data-state="running"], [data-state="completed"]'),
    ).toBeVisible({ timeout: 15_000 });
    await expect(actionNode.locator('[data-state="completed"]')).toBeVisible({ timeout: 20_000 });

    // The toolbar chip reports the finished run too.
    await expect(page.getByTestId('run-status-indicator')).toContainText(/Completed/i);

    // …and the server agrees, so a green canvas cannot come from stale UI.
    const runs = await waitForRuns(request, identity, pipelineId);
    const run = await waitForRunStatus(request, identity, pipelineId, runs[0].id, ['completed']);
    expect(run.status).toBe('completed');
  });

  // --------------------------------------------------------------------------
  // Run cancellation
  //
  // Park a run on an approval node, stop it, and check the run is actually
  // cancelled.
  //
  // Two pieces of the old spec were stale. The stop control is the run button
  // itself, which reads "⏹ Stop" while a run is active and "↻ Re-run"
  // afterwards (PipelineEditorPage.tsx:1305-1309) — there is no button
  // labelled "Cancel", so the old text match fell into a branch that annotated
  // and returned without asserting anything. And a cancelled run leaves no
  // `data-state` on the node: the canvas renders only idle | running |
  // completed | failed | awaiting, so the old post-cancel selector could never
  // match. The run's status on the server is the honest signal.
  // --------------------------------------------------------------------------
  test('pipeline run cancellation stops execution and the run is cancelled', async ({ page, request }) => {
    test.setTimeout(60_000);

    const { id: pipelineId } = await createPipeline(page, 'E2E Cancellation Test');

    const approvalId = await insertNodeViaBridge(page, 'approval');
    const triggerId = await findNodeIdByType(page, 'trigger');
    if (!triggerId) throw new Error('Trigger node not present');
    await connectViaBridge(page, triggerId, approvalId);

    await updateNodeDataViaBridge(page, approvalId, {
      type: 'approval',
      approvers: [{ type: 'user', value: 'e2e-tester' }],
      requiredCount: 1,
    });

    await publishPipeline(page);
    await waitForRealtime(page);
    await page.getByTestId('run-button').click();

    // Run parks on the approval node.
    const approvalNode = page.locator(`.react-flow__node[data-id="${approvalId}"]`);
    await expect(approvalNode.locator('[data-state="awaiting"]')).toBeVisible({ timeout: 20_000 });

    const runs = await waitForRuns(request, identity, pipelineId);
    const runId = runs[0].id;

    // Stop it: the run button doubles as the stop control while a run is live.
    const runBtn = page.getByTestId('run-button');
    await expect(runBtn).toContainText(/Stop/i);
    await runBtn.click();

    // The button falls back to its idle affordance…
    await expect(runBtn).toContainText(/Run/i, { timeout: 15_000 });
    // …and the run really is cancelled server-side.
    const run = await waitForRunStatus(request, identity, pipelineId, runId, ['cancelled']);
    expect(run.status).toBe('cancelled');
  });

  // --------------------------------------------------------------------------
  // Run failure
  //
  // Create a pipeline with a node that fails during execution, verify the
  // failed node shows data-state="failed", and check that the run status
  // reflects failure.
  //
  // The old spec asked MockExecutor for a scripted failure via a magic
  // `fail-model` name and, when nothing failed, annotated a TODO and passed —
  // green with no assertion. There is a real deterministic failure now: the
  // executor refuses a condition expression outside its supported grammar
  // (`context.<path> === <literal>`) instead of guessing a branch
  // (PipelineExecutor.ts:2016-2023).
  // --------------------------------------------------------------------------
  test('pipeline run failure shows error state on failed node', async ({ page, request }) => {
    test.setTimeout(60_000);

    const { id: pipelineId } = await createPipeline(page, 'E2E Failure Test');

    const conditionId = await insertNodeViaBridge(page, 'condition');
    const triggerId = await findNodeIdByType(page, 'trigger');
    if (!triggerId) throw new Error('Trigger node not present');
    await connectViaBridge(page, triggerId, conditionId);

    // Passes client-side validation (non-empty), rejected by the executor.
    await updateNodeDataViaBridge(page, conditionId, {
      type: 'condition',
      expression: 'someUnsupported() && true',
    });

    await publishPipeline(page);
    await waitForRealtime(page);
    await page.getByTestId('run-button').click();

    // The node paints failed…
    const conditionNode = page.locator(`.react-flow__node[data-id="${conditionId}"]`);
    await expect(conditionNode.locator('[data-state="failed"]')).toBeVisible({ timeout: 20_000 });

    // …the server records a failed run with the reason…
    const runs = await waitForRuns(request, identity, pipelineId);
    const run = await waitForRunStatus(request, identity, pipelineId, runs[0].id, ['failed']);
    expect(JSON.stringify(run)).toContain('not supported');

    // …and the runs page reflects it.
    await page.goto(`/pipelines/${pipelineId}/runs`);
    await expect(page.getByTestId('pipeline-runs-page')).toBeVisible();
    const runCards = page.locator('[data-testid^="run-card-"]');
    await expect(runCards).toHaveCount(1);
    await expect(runCards.first()).toContainText(/failed/i);
  });

  // --------------------------------------------------------------------------
  // Condition node branching
  //
  // Trigger → Condition, with an action on each of the condition's `true` and
  // `false` source handles. Exactly one branch must execute.
  //
  // The expression matters. `true` — what this spec used to assert a branch
  // from — is OUTSIDE the executor's grammar, and an unsupported expression
  // now fails the step outright rather than being resolved by `Math.random()`
  // (PipelineExecutor.ts:2016-2023, covered by the failure spec above). The
  // supported form is `context.<path> === <string|number|boolean literal>`.
  //
  // Run context is the trigger payload plus a `steps` slot
  // (PipelineExecutor.ts:506-509), and a manual run from the toolbar sends no
  // payload, so `context.branch` is undefined and the comparison is
  // deterministically FALSE. That makes the false branch the taken one — a
  // real branch decision, evaluated, not guessed.
  // --------------------------------------------------------------------------
  test('condition node branching: the taken branch executes, the other stays idle', async ({ page, request }) => {
    test.setTimeout(60_000);

    const { id: pipelineId } = await createPipeline(page, 'E2E Condition Branch Test');

    const triggerId = await findNodeIdByType(page, 'trigger');
    if (!triggerId) throw new Error('Trigger node not present');

    const conditionId = await insertNodeViaBridge(page, 'condition');
    const trueBranchId = await insertNodeViaBridge(page, 'action');
    const falseBranchId = await insertNodeViaBridge(page, 'action');

    await connectViaBridge(page, triggerId, conditionId);
    // Condition nodes expose 'true'/'false' source handles, not 'out'.
    await connectNodes(page, conditionId, trueBranchId, { sourceHandle: 'true' });
    await connectNodes(page, conditionId, falseBranchId, { sourceHandle: 'false' });

    await updateNodeDataViaBridge(page, conditionId, {
      type: 'condition',
      expression: "context.branch === 'yes'",
    });
    for (const id of [trueBranchId, falseBranchId]) {
      await updateNodeDataViaBridge(page, id, {
        type: 'action',
        actionType: 'notify',
        config: { channel: 'general', message: 'e2e' },
      });
    }

    await publishPipeline(page);
    await waitForRealtime(page);
    await page.getByTestId('run-button').click();

    // False branch runs to completion…
    await expect(
      page.locator(`.react-flow__node[data-id="${falseBranchId}"] [data-state="completed"]`),
    ).toBeVisible({ timeout: 20_000 });

    // …the condition itself completed…
    await expect(
      page.locator(`.react-flow__node[data-id="${conditionId}"] [data-state="completed"]`),
    ).toBeVisible();

    // …and the true branch was never entered.
    await expect(
      page.locator(`.react-flow__node[data-id="${trueBranchId}"] [data-state="idle"]`),
    ).toBeVisible();

    // The server's own record: only the taken branch has a step.
    const runs = await waitForRuns(request, identity, pipelineId);
    const run = await waitForRunStatus(request, identity, pipelineId, runs[0].id, ['completed']);
    const steps = run.steps as Record<string, unknown>;
    expect(Object.keys(steps)).toContain(falseBranchId);
    expect(Object.keys(steps)).not.toContain(trueBranchId);
  });
});
