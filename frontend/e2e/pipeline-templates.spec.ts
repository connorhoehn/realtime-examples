import { test, expect } from '@playwright/test';
import {
  fetchStoredDefinition,
  tolerateBackendErrors,
  useIsolatedIdentity,
} from './helpers/pipelines';

// ----------------------------------------------------------------------------
// E2E: Pipeline templates
//
// Spawning a pipeline from a template and landing in the editor with the
// template's nodes and edges in place — verified against platform-api, not
// against the browser's local cache.
//
// SPEC ROT REPAIRED (2026-08-23): this spec was written against a template
// gallery that no longer exists. It looked for `template-gallery` containing
// generic `template-card` elements, clicked a card, then clicked a separate
// "Create" confirm button. The modal is now `templates-grid` holding
// per-template `template-card-<id>` cards, each with its own
// `template-use-<id>` button that spawns immediately — no confirm step
// (TemplatesModal.tsx:117/165/285). Every assertion below is the same
// assertion the old spec made; only the selectors and the click path moved.
//
// Stable selectors (data-testid):
//   pipelines-list-templates, templates-grid, template-card-<id>, template-meta-<id>,
//   template-use-<id>, pipeline-editor, config-panel
//
// REQUIRES the Tilt stack: frontend at PLAYWRIGHT_BASE_URL, platform-api at
// PLATFORM_API_URL. Templates are client-side definitions but the spawn is a
// server write.
// ----------------------------------------------------------------------------

// "Content Moderation" — trigger → llm → condition → action ×2 → approval.
// Chosen because it is the multi-node, multi-type shape the original spec was
// reaching for with its `/LLM.*condition.*action/i` text filter.
const MULTI_NODE_TEMPLATE = 'content-moderation';

test.describe('Pipeline Templates', () => {
  // Per-spec server identity: a private, empty pipeline list and this spec's
  // own 200 GET/min read budget. Without it the whole family shares the single
  // fallback `dev-user` bucket and the tail of a full run dies on 429s.
  let sub: string;

  test.beforeEach(async ({ page }, testInfo) => {
    tolerateBackendErrors(page, 'pipeline-templates');
    sub = await useIsolatedIdentity(page, testInfo.title);
  });

  test('spawn a multi-node template and verify the canvas renders every node type', async ({
    page,
    request,
  }) => {
    test.setTimeout(60_000);

    // Console errors are collected from the very first navigation — the old
    // spec attached this listener at the END of the test, so it could only
    // ever observe an empty array. That was a silently-dead assertion.
    const consoleErrors: string[] = [];
    page.on('console', (msg) => {
      if (msg.type() === 'error') consoleErrors.push(msg.text());
    });

    await page.goto('/pipelines');
    await expect(page.getByTestId('pipelines-page')).toBeVisible();

    await page.getByTestId('pipelines-list-templates').click();
    await expect(page.getByTestId('templates-grid')).toBeVisible({ timeout: 10_000 });

    // The card advertises its node count; assert the canvas against what the
    // user was shown rather than a number baked into the spec.
    const metaText = await page.getByTestId(`template-meta-${MULTI_NODE_TEMPLATE}`).innerText();
    const advertisedNodes = Number(/(\d+)\s+node/.exec(metaText)?.[1]);
    expect(advertisedNodes, 'template card should advertise a node count').toBeGreaterThanOrEqual(4);

    await page.getByTestId(`template-use-${MULTI_NODE_TEMPLATE}`).click();

    // Lands in the editor on the new pipeline.
    await page.waitForURL(/\/pipelines\/[^/]+$/, { timeout: 15_000 });
    await expect(page.getByTestId('pipeline-editor')).toBeVisible();
    const pipelineId = /\/pipelines\/([^/?#]+)/.exec(page.url())?.[1] ?? '';
    expect(pipelineId).toBeTruthy();

    // Canvas renders exactly the advertised nodes.
    await expect(page.locator('.react-flow__node')).toHaveCount(advertisedNodes, {
      timeout: 10_000,
    });

    // …and the node types the template promises are all on screen.
    for (const nodeType of ['llm', 'condition', 'action', 'approval'] as const) {
      await expect(
        page.locator(`.react-flow__node-${nodeType}`).first(),
        `template should render at least one ${nodeType} node`,
      ).toBeVisible();
    }

    // Edges wire the nodes together.
    expect(await page.locator('.react-flow__edge').count()).toBeGreaterThanOrEqual(3);

    // The spawn is a server write — read it back out of band so the local
    // write-through cache cannot make a failed save look successful.
    const stored = await fetchStoredDefinition(request, pipelineId, sub);
    expect(stored.status, `template spawn must persist to platform-api`).toBe(200);
    const def = stored.body as { nodes: unknown[]; edges: unknown[] };
    expect(def.nodes).toHaveLength(advertisedNodes);

    const unexpectedErrors = consoleErrors.filter(
      (msg) => !/WebSocket|fetch|NetworkError|Failed to fetch|ERR_/i.test(msg),
    );
    expect(unexpectedErrors, `unexpected console errors: ${unexpectedErrors.join(' | ')}`).toHaveLength(0);
  });

  test('template LLM nodes arrive pre-configured', async ({ page }) => {
    test.setTimeout(45_000);

    await page.goto('/pipelines');
    await page.getByTestId('pipelines-list-templates').click();
    await expect(page.getByTestId('templates-grid')).toBeVisible({ timeout: 10_000 });
    await page.getByTestId(`template-use-${MULTI_NODE_TEMPLATE}`).click();

    await page.waitForURL(/\/pipelines\/[^/]+$/, { timeout: 15_000 });
    await expect(page.getByTestId('pipeline-editor')).toBeVisible();

    // Read the LLM node's config off the definition rather than scraping the
    // config panel's unlabelled inputs. The old spec did
    // `configPanel.locator('select, input').filter({ hasText: /model/i })`,
    // which matches nothing (inputs have no text content) and then swallowed
    // the failure with `.catch(() => '')` — an assertion that could not fail
    // for the right reason.
    const llm = await page.evaluate(() => {
      const bridge = (
        window as unknown as {
          __pipelineEditor?: {
            getDefinition: () => { nodes: Array<{ type: string; data: Record<string, unknown> }> } | null;
          };
        }
      ).__pipelineEditor;
      const def = bridge?.getDefinition();
      return def?.nodes.find((n) => n.type === 'llm')?.data ?? null;
    });

    expect(llm, 'template should contain an LLM node').toBeTruthy();
    expect(String(llm?.model ?? ''), 'LLM node should ship a model').not.toBe('');
    expect(
      String(llm?.systemPrompt ?? '').length + String(llm?.userPromptTemplate ?? '').length,
      'LLM node should ship a prompt',
    ).toBeGreaterThan(0);

    // The config panel still opens for the node, which is the UI half of this.
    const llmNode = page.locator('.react-flow__node-llm').first();
    await llmNode.click();
    await expect(page.getByTestId('config-panel')).toBeVisible();
  });
});
