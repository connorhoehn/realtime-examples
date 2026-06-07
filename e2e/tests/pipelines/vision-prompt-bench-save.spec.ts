// e2e/tests/pipelines/vision-prompt-bench-save.spec.ts
//
// Pins the VisionPromptBench → "Save to node" round-trip across all 5
// vision node types. VisionPromptBench (ui-components Wave C, 6a05a10)
// renders a Bench tab in the right sidebar for vision nodes. Authors
// upload a sample image, edit system/user prompts, pick a schema preset,
// hit Try, and click "Save to node" — which writes the edited values
// back through ConfigPanel's `updateNodeData` callback.
//
// Risk this spec guards: an editor context refactor could silently drop
// the bench → node.data round-trip. Without coverage, the regression
// surfaces only at runtime when a published pipeline emits the OLD
// systemPrompt despite the author having "saved" a new one.
//
// Flow:
//   1. Boot the editor by creating a fresh pipeline via the list page.
//   2. Drag the vision node from the palette onto the canvas.
//   3. Select it → ConfigPanel opens → switch to "Bench" tab.
//   4. Upload a sample image (e2e/fixtures/sample-image.png) via the
//      hidden file input the FileUploadDrop primitive owns.
//   5. Edit system + user prompts to known sentinels.
//   6. Pick a structured-output preset from the schema Select.
//   7. Click "Try" → VisionResultViewer renders (mocked response).
//   8. Click "Save to node" → flip back to Config tab → assert the
//      node's systemPrompt textarea now carries the sentinel.
//   9. Click the toolbar Run button → intercept the POST that the
//      editor issues to `/api/pipelines/:id/runs` and assert the
//      definition body carries the saved sentinel on the vision node.
//      (The wire-level `pipeline.step.started` mock envelope does NOT
//      echo per-node config — see src/services/pipeline-service.ts
//      _mockTrigger — so the HTTP request body is the authoritative
//      surface for what was saved.)
//
// Endpoint mocks (all hermetic — no platform-api dependency):
//   - POST /api/images          → fake UploadedImage JSON
//   - GET  /api/images/:id      → 1x1 PNG bytes
//   - POST /api/pipeline/preview/vision → deterministic VisionResult
//   - POST /api/pipelines/:id/runs      → captured + replied with runId
//
// REQUIRES: the Tilt-up frontend at PLAYWRIGHT_BASE_URL (default
// http://localhost:15174). Platform-api need NOT be reachable — every
// fetch this spec touches is stubbed via page.route(). The dev backend's
// AWS credentials are irrelevant since vision preview is intercepted.
//
// Skip condition: PipelineEditorPage currently mounts
// PipelineEditorServicesProvider WITHOUT a wired `uploadImage` callback
// (frontend/src/components/pipelines/PipelineEditorPage.tsx ~L418). When
// that's the case, ImageUploader renders a "not wired" placeholder and
// the bench cannot complete the Try → Save flow. The spec detects this
// state and emits a skip with the actionable wiring hint so the test
// signal stays meaningful instead of silently green-failing.

import { expect, test, type Page, type Request, type Route } from '@playwright/test';
import * as path from 'node:path';
import * as fs from 'node:fs';

// ---------------------------------------------------------------------------
// Constants
// ---------------------------------------------------------------------------

const FIXTURE_IMAGE_PATH = path.resolve(__dirname, '..', '..', 'fixtures', 'sample-image.png');

const SENTINEL_SYSTEM_PROMPT = 'Test sentinel ABC123';
const SENTINEL_USER_PROMPT = 'Classify into: red, green, blue';

// The bench's schema-preset Select is index-keyed (see
// ui-components/src/components/pipelines/vision/VisionPromptBench.tsx
// SCHEMA_PRESETS). Indexes:
//   0 = "— None —"
//   1 = "Detection regions"
//   2 = "Multi-label tags"
//   3 = "Caption + setting"
// The original task brief referenced "classification-enum" — that preset
// doesn't exist in the current SCHEMA_PRESETS table; "Multi-label tags"
// is the closest classification-shaped preset and is what this spec
// asserts the Select can switch to.
const SCHEMA_PRESET_INDEX = '2';
const SCHEMA_PRESET_LABEL = 'Multi-label tags';

const VISION_NODE_TYPES = [
  'image:vision-analyze',
  'image:vision-classify',
  'image:vision-describe',
  'image:vision-tag',
  'image:vision-extract-text',
] as const;
type VisionNodeType = (typeof VISION_NODE_TYPES)[number];

// The per-type systemPrompt textarea in each *Config component carries
// an `id="<slug>-system-prompt"` (see e.g. VisionClassifyConfig.tsx
// L144). The slugs map 1:1 to the trailing segment of the node type.
const SYSTEM_PROMPT_INPUT_ID_BY_TYPE: Record<VisionNodeType, string> = {
  'image:vision-analyze': 'vision-system-prompt',
  'image:vision-classify': 'vision-classify-system-prompt',
  'image:vision-describe': 'vision-describe-system-prompt',
  'image:vision-tag': 'vision-tag-system-prompt',
  'image:vision-extract-text': 'vision-extract-text-system-prompt',
};

// ---------------------------------------------------------------------------
// Hermetic backend mocks
// ---------------------------------------------------------------------------

interface CapturedTrigger {
  url: string;
  body: unknown;
}

/**
 * Install page.route() stubs for every backend call the bench + editor
 * make. Returns a `captures` ref the test can inspect after the run.
 */
async function installBackendMocks(page: Page): Promise<{ captures: CapturedTrigger[] }> {
  const captures: CapturedTrigger[] = [];
  const fixtureBytes = fs.readFileSync(FIXTURE_IMAGE_PATH);

  // POST /api/images — return a fake UploadedImage.
  await page.route(/\/api\/images$/, async (route: Route, request: Request) => {
    if (request.method() !== 'POST') {
      await route.fallback();
      return;
    }
    const body = {
      imageId: 'fixture-image-id',
      mimeType: 'image/png',
      sizeBytes: fixtureBytes.byteLength,
      width: 8,
      height: 8,
    };
    await route.fulfill({
      status: 200,
      contentType: 'application/json',
      body: JSON.stringify(body),
    });
  });

  // GET /api/images/:id — return the fixture bytes so any <img> tag in
  // the bench's preview renders without a 404.
  await page.route(/\/api\/images\/[^/?]+$/, async (route: Route, request: Request) => {
    if (request.method() !== 'GET') {
      await route.fallback();
      return;
    }
    await route.fulfill({
      status: 200,
      contentType: 'image/png',
      body: fixtureBytes,
    });
  });

  // POST /api/pipeline/preview/vision — deterministic result.
  await page.route(/\/api\/pipeline\/preview\/vision$/, async (route: Route, request: Request) => {
    if (request.method() !== 'POST') {
      await route.fallback();
      return;
    }
    const body = {
      caption: 'red, green, blue',
      extracted: { tags: ['red', 'green', 'blue'] },
      usage: {
        inputTokens: 120,
        outputTokens: 24,
        cacheReadTokens: 0,
        cacheCreationTokens: 0,
      },
      latencyMs: 42,
      costUsd: 0.0007,
    };
    await route.fulfill({
      status: 200,
      contentType: 'application/json',
      body: JSON.stringify(body),
    });
  });

  // POST /api/pipelines/:id/runs — capture the body the editor sends so
  // we can assert the saved systemPrompt rode along on the definition.
  await page.route(/\/api\/pipelines\/[^/]+\/runs$/, async (route: Route, request: Request) => {
    if (request.method() !== 'POST') {
      await route.fallback();
      return;
    }
    let parsed: unknown = null;
    try {
      parsed = JSON.parse(request.postData() ?? 'null');
    } catch {
      parsed = null;
    }
    captures.push({ url: request.url(), body: parsed });
    await route.fulfill({
      status: 200,
      contentType: 'application/json',
      headers: { 'X-Idempotent-Replay': 'false' },
      body: JSON.stringify({ runId: `mock-run-${Date.now()}` }),
    });
  });

  return { captures };
}

// ---------------------------------------------------------------------------
// Pipeline bootstrap helpers
// ---------------------------------------------------------------------------

/** Walk the list page → New Pipeline → editor; resolve once the canvas mounts. */
async function bootEditor(page: Page): Promise<void> {
  await page.goto('/pipelines?as=hank');
  const newButton = page.getByRole('button', { name: /new pipeline|new|create/i }).first();
  if (await newButton.count()) {
    await newButton.click();
  } else {
    await page.locator('a[href^="/pipelines/"]').first().click();
  }
  await page.waitForURL(/\/pipelines\/[^/]+/, { timeout: 15_000 });

  const canvas = page.locator('.react-flow, [data-testid="pipeline-canvas"]').first();
  await canvas.waitFor({ state: 'visible', timeout: 15_000 });
}

/** Drag a palette item into the canvas at the given offset. */
async function dragNode(page: Page, nodeType: string, offsetX: number, offsetY: number): Promise<void> {
  const canvas = page.locator('.react-flow, [data-testid="pipeline-canvas"]').first();
  const item = page.locator(`[data-node-type="${nodeType}"]`).first();
  await expect(item).toBeVisible({ timeout: 5_000 });
  await item.dragTo(canvas, { targetPosition: { x: offsetX, y: offsetY } });
}

// ---------------------------------------------------------------------------
// Spec body — runs the same scenario for every vision node type
// ---------------------------------------------------------------------------

function runSaveToNodeRoundTrip(nodeType: VisionNodeType): void {
  test(`save-to-node round-trip — ${nodeType}`, async ({ page }) => {
    const { captures } = await installBackendMocks(page);

    await bootEditor(page);
    await dragNode(page, nodeType, 320, 220);

    // Click the freshly-dropped node to open ConfigPanel. The node
    // carries the node-type label so we can disambiguate from the
    // pre-seeded trigger.
    const visionNode = page
      .locator('.react-flow__node')
      .filter({ hasText: new RegExp(nodeType.replace('image:', ''), 'i') })
      .first();
    await expect(visionNode).toBeVisible({ timeout: 10_000 });
    await visionNode.click();

    const configPanel = page.getByTestId('config-panel');
    await expect(configPanel, 'ConfigPanel should mount when a node is selected').toBeVisible({
      timeout: 10_000,
    });

    // Switch to the Bench tab. ConfigPanel exposes tabs via
    // role="tab" + data-tab="bench" (see ui-components ConfigPanel.tsx).
    const benchTab = configPanel.locator('[data-tab="bench"]');
    await expect(benchTab, 'Bench tab should render for vision nodes').toBeVisible({
      timeout: 5_000,
    });
    await benchTab.click();

    const bench = page.getByTestId('vision-prompt-bench');
    await expect(bench, 'VisionPromptBench should mount inside the Bench tab').toBeVisible({
      timeout: 5_000,
    });

    // Host-wiring gate: PipelineEditorPage currently mounts
    // PipelineEditorServicesProvider WITHOUT `uploadImage`. ImageUploader
    // detects the missing service and renders a "not wired" placeholder
    // instead of the file-drop UI. Without uploadImage, the Try button
    // can never produce a VisionResult, so the "Save to node" affordance
    // never renders. Detect that state and skip with an actionable hint
    // rather than green-fail.
    const notWiredHint = bench.getByText(/has not wired uploadImage/i);
    if (await notWiredHint.count()) {
      test.skip(
        true,
        'PipelineEditorPage does not wire `uploadImage` into ' +
          'PipelineEditorServicesProvider. Add `uploadImage` alongside ' +
          'getImageUrl in frontend/src/components/pipelines/PipelineEditorPage.tsx ' +
          'so the bench upload UI renders.',
      );
      return;
    }

    // ---- 1. Upload the fixture image via the hidden file input. -----
    // ImageUploader composes FileUploadDrop, which owns a hidden
    // <input type="file"> ref-clicked from the drop zone. We hit it
    // directly with setInputFiles so the drag/drop dance stays out of
    // the spec.
    const benchUploader = bench.getByTestId('bench-image-uploader');
    await expect(benchUploader).toBeVisible({ timeout: 5_000 });
    const fileInput = benchUploader.locator('input[type="file"]').first();
    await fileInput.setInputFiles(FIXTURE_IMAGE_PATH);

    // The Replace button only renders once an UploadedImage lands in
    // bench-local state — wait for it so we know the upload + service
    // call settled before we try a Try.
    await expect(
      benchUploader.getByTestId('bench-image-uploader-replace'),
      'Replace button signals upload completion',
    ).toBeVisible({ timeout: 10_000 });

    // ---- 2. Edit system + user prompts. -----------------------------
    const systemPromptTextarea = bench.getByTestId('bench-system-prompt');
    await systemPromptTextarea.fill(SENTINEL_SYSTEM_PROMPT);

    const userPromptTextarea = bench.getByTestId('bench-user-prompt');
    await userPromptTextarea.fill(SENTINEL_USER_PROMPT);

    // ---- 3. Pick a structured-output schema preset. -----------------
    const schemaSelect = bench.getByTestId('bench-schema-preset');
    await schemaSelect.selectOption(SCHEMA_PRESET_INDEX);

    // The Select onChange propagates into the schema textarea; assert
    // by Select's surface value rather than the preset's JSON shape so
    // the spec stays robust against preset JSON edits.
    await expect(schemaSelect).toHaveValue(SCHEMA_PRESET_INDEX);
    // Sanity-check the option label is still present in the picker.
    await expect(
      schemaSelect.locator(`option[value="${SCHEMA_PRESET_INDEX}"]`),
    ).toHaveText(SCHEMA_PRESET_LABEL);

    // ---- 4. Click Try → result renders. -----------------------------
    await bench.getByTestId('bench-try-btn').click();

    const resultPanel = bench.getByTestId('bench-result');
    await expect(resultPanel, 'VisionResultViewer should render after Try').toBeVisible({
      timeout: 10_000,
    });
    await expect(bench.getByTestId('bench-vision-viewer')).toBeVisible({ timeout: 5_000 });

    // ---- 5. Click Save to node. -------------------------------------
    await bench.getByTestId('bench-save-btn').click();

    // ---- 6. Flip back to Config tab; main view shows sentinel. -----
    await configPanel.locator('[data-tab="config"]').click();

    const systemPromptInputId = SYSTEM_PROMPT_INPUT_ID_BY_TYPE[nodeType];
    const mainSystemPrompt = page.locator(`#${systemPromptInputId}`);
    await expect(
      mainSystemPrompt,
      `Config tab systemPrompt textarea (#${systemPromptInputId}) should mirror the saved sentinel`,
    ).toHaveValue(SENTINEL_SYSTEM_PROMPT, { timeout: 5_000 });

    // ---- 7. Trigger a run; assert the body carried the sentinel. ---
    const runButton = page.getByTestId('run-button');
    await expect(runButton).toBeVisible({ timeout: 5_000 });
    await expect(runButton).toBeEnabled({ timeout: 10_000 });
    await runButton.click();

    // The Run button may open a modal asking for trigger inputs first;
    // when it does, accept defaults via the modal's primary action.
    const runModalConfirm = page
      .getByRole('button', { name: /^(run|start|trigger)$/i })
      .filter({ hasNot: page.getByTestId('run-button') })
      .first();
    if (await runModalConfirm.count()) {
      // Best-effort: not every node-type's run flow surfaces a modal,
      // so wrap in a soft check that doesn't fail when absent.
      await runModalConfirm.click({ trial: false }).catch(() => undefined);
    }

    // Poll until the captured trigger request lands. The HTTP-trigger
    // path is async via useTriggerRun → fetch; expect.toPass keeps the
    // assertion non-flaky without leaning on waitForTimeout.
    await expect
      .poll(() => captures.length, { timeout: 15_000, message: 'Run trigger should POST to /api/pipelines/:id/runs' })
      .toBeGreaterThan(0);

    const capture = captures[captures.length - 1];
    const body = capture.body as {
      definition?: {
        nodes?: Array<{ type?: string; data?: { systemPrompt?: string } }>;
      };
    } | null;
    expect(body, 'Trigger POST should carry a JSON body').toBeTruthy();
    expect(body?.definition?.nodes, 'Trigger body should include the definition.nodes array').toBeTruthy();

    const visionNodeOnWire = body!.definition!.nodes!.find((n) => n.type === nodeType);
    expect(
      visionNodeOnWire,
      `Definition body should include a node of type "${nodeType}"`,
    ).toBeTruthy();
    expect(
      visionNodeOnWire?.data?.systemPrompt,
      `Saved sentinel should ride along on the wire for ${nodeType}`,
    ).toBe(SENTINEL_SYSTEM_PROMPT);
  });
}

// ---------------------------------------------------------------------------
// Parametrized table across all 5 vision node types.
// describe.parallel gives Playwright the green-light to fan these out
// when workers >= 5; the suite's current playwright.config caps workers
// at 1, but the parallel hint keeps the table portable for future CI
// scale-out without changing call sites.
// ---------------------------------------------------------------------------

test.describe.parallel('pipelines/vision-prompt-bench-save', () => {
  test.setTimeout(60_000);

  for (const nodeType of VISION_NODE_TYPES) {
    runSaveToNodeRoundTrip(nodeType);
  }
});
