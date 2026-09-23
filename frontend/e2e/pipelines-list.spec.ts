// The pipelines directory (`/pipelines`, WS-D of docs/design/pipelines-page/PLAN.md).
//
// Against the running Tilt stack (frontend :15174, platform-api :13001):
//   - the groups and counts on the page are the API's (`?include=rollup`)
//   - a pipeline whose last run failed reads "Failed · <rel>" from the rollup
//   - a `pipeline:run:failed` frame injected on the socket flips a pill
//     with no network request
//   - 1640×960 screenshots, light and dark, of the page, one row hovered,
//     one "⋯" menu open — written beside the mockup for a reviewer
//
// Screenshots land in `e2e/__screenshots__/pipelines-list/` (gitignored
// unless the reviewer keeps them).

import { test, expect, type Page } from '@playwright/test';
import {
  authHeaders,
  clickRowMenuItem,
  pipelineRow,
  seedPipelineViaApi,
  tolerateBackendErrors,
  uniquePipelineName,
  useIsolatedIdentity,
} from './helpers/pipelines';

const PLATFORM_API = process.env.PLATFORM_API_URL ?? 'http://localhost:13001';
const SHOT_DIR = process.env.PIPELINES_LIST_SHOTS ?? 'e2e/__screenshots__/pipelines-list';
const VIEWPORT = { width: 1640, height: 960 };

interface ApiEntry {
  id: string;
  name: string;
  status: string;
  workType?: string;
  kind?: string;
  rollup?: { lastRunId: string; lastRunStatus: string | null; lastRunAt: string; failedOfRecent: number; recent: unknown[] } | null;
}

async function listFromApi(request: Parameters<typeof seedPipelineViaApi>[0] & { get: (url: string, o?: object) => Promise<{ json(): Promise<unknown> }> }, sub: string): Promise<ApiEntry[]> {
  const res = await request.get(`${PLATFORM_API}/api/pipelines/defs?include=rollup`, { headers: authHeaders(sub) });
  const body = (await res.json()) as { pipelines?: ApiEntry[] };
  return body.pipelines ?? [];
}

const WORK_TYPE_LABEL: Record<string, string> = {
  documents: 'Documents & presentations',
  agents: 'Agents & experiments',
  conversations: 'Conversations & media',
  other: 'Other',
};

async function setTheme(page: Page, theme: 'light' | 'dark') {
  // The app's toggle stores the choice and sets `data-theme` on <html>
  // (ThemeContext.tsx); doing both here is what a reload would do.
  await page.evaluate((t) => {
    localStorage.setItem('theme', t);
    document.documentElement.setAttribute('data-theme', t);
  }, theme);
  await page.emulateMedia({ colorScheme: theme });
}

test.describe('pipelines list', () => {
  test.use({ viewport: VIEWPORT });

  let identity: string;

  test.beforeEach(async ({ page }) => {
    identity = await useIsolatedIdentity(page, 'pipelines-list');
    tolerateBackendErrors(page, 'pipelines-list');
  });

  test('groups and counts match the API; one rollup read, no run probes', async ({ page, request }) => {
    const draft = await seedPipelineViaApi(request, identity, uniquePipelineName('E2E List Draft'), {
      status: 'draft',
      kind: 'experiment',
      description: 'Test live output',
    });

    // The page's own read is ONE `?include=rollup` list call. (The app shell's
    // sidebar reads `/defs/` for its own "Pipelines" panel — that request is
    // not this page's and is not counted.) What must be gone is the old
    // per-pipeline `/runs` probe fan-out.
    const rollupReads: string[] = [];
    const runProbes: string[] = [];
    page.on('request', (req) => {
      const url = req.url();
      if (/\/api\/pipelines\/defs\?include=rollup/.test(url)) rollupReads.push(url);
      if (/\/api\/pipelines\/[^/]+\/runs(\?|$)/.test(url)) runProbes.push(url);
    });

    await page.goto('/pipelines');
    await expect(page.getByTestId('pipelines-page')).toBeVisible();
    await expect(pipelineRow(page, draft.id)).toBeVisible();

    // Exactly one rollup list read, and no run-list probes.
    await page.waitForTimeout(500);
    expect(rollupReads).toHaveLength(1);
    expect(runProbes).toEqual([]);

    // Counts: the header chip is the rows listed — the page's default filter
    // is drafts + published, so an archived or status-less definition is
    // neither shown nor counted — and each work-type group sums to it.
    const api = await listFromApi(request as never, identity);
    const visible = api.filter((e) => e.status === 'draft' || e.status === 'published');
    await expect(page.getByTestId('pipelines-list-count')).toHaveText(String(visible.length));
    const byWorkType = new Map<string, number>();
    for (const e of visible) byWorkType.set(e.workType ?? 'other', (byWorkType.get(e.workType ?? 'other') ?? 0) + 1);
    for (const [wt, n] of byWorkType) {
      const header = page.getByTestId(`pipelines-list-groups-group-toggle-${wt}`);
      await expect(header).toContainText(WORK_TYPE_LABEL[wt] ?? wt);
      await expect(page.getByTestId(`pipelines-list-groups-group-count-${wt}`)).toHaveText(String(n));
    }

    // The user's draft reads "Draft" (no rollup meta — it never ran).
    await expect(page.getByTestId(`pipelines-list-pill-${draft.id}`)).toHaveText(/Draft/);
    await expect(page.getByTestId(`pipelines-list-pill-${draft.id}`)).not.toHaveText(/ago/);
  });

  test('a pipeline with a failed last run reads "Failed · <rel>" from the rollup', async ({ page, request }) => {
    const api = await listFromApi(request as never, identity);
    const failed = api.find((e) => e.rollup?.lastRunStatus === 'failed' && e.status !== 'archived');
    test.skip(!failed, 'no pipeline with a failed last run in this stack (seed one with scripts/seed-pipelines-scenario.mjs)');

    await page.goto('/pipelines');
    const pill = page.getByTestId(`pipelines-list-pill-${failed!.id}`);
    await expect(pill).toHaveText(/Failed\s*·\s*(just now|\d+[mhd] ago|\w{3} \d+)/);
    // The failed row offers "View run" → the run page.
    await pipelineRow(page, failed!.id).hover();
    await page.getByTestId(`pipelines-list-view-run-${failed!.id}`).click();
    await expect(page).toHaveURL(new RegExp(`/pipelines/${failed!.id}/runs/${failed!.rollup!.lastRunId}`));
  });

  test('an injected pipeline:run:failed frame flips a pill without a network request', async ({ page, request }) => {
    const target = await seedPipelineViaApi(request, identity, uniquePipelineName('E2E List Live'), {
      status: 'published',
      kind: 'workflow',
    });

    // Sit between the page and the gateway: frames pass through both ways,
    // and `route.send` injects a server→page frame the app cannot tell from
    // a real one. This is the gateway's `pipeline:all` fan-out shape
    // (`pipeline-bridge.ts`): `{ type: 'pipeline:event', eventType, payload }`.
    let inject: ((frame: unknown) => void) | null = null;
    await page.routeWebSocket(/\/ws\b|\/gateway|:18080/, (route) => {
      const server = route.connectToServer();
      route.onMessage((m) => server.send(m));
      server.onMessage((m) => route.send(m));
      inject = (frame) => route.send(JSON.stringify(frame));
    });

    await page.goto('/pipelines');
    const pill = page.getByTestId(`pipelines-list-pill-${target.id}`);
    await expect(pill).toHaveText(/Published/);
    await expect.poll(() => inject !== null, { timeout: 15_000 }).toBe(true);

    const requests: string[] = [];
    page.on('request', (req) => {
      if (req.url().includes('/api/pipelines')) requests.push(req.url());
    });

    const runId = `injected-${Date.now().toString(36)}`;
    const startedAt = new Date().toISOString();
    inject!({ type: 'pipeline:event', eventType: 'pipeline:run:started', payload: { pipelineId: target.id, runId, startedAt }, emittedAt: startedAt });
    await expect(pill).toHaveText(/Running/);
    const failedAt = new Date().toISOString();
    inject!({ type: 'pipeline:event', eventType: 'pipeline:run:failed', payload: { pipelineId: target.id, runId, startedAt, failedAt, error: 'injected' }, emittedAt: failedAt });
    await expect(pill).toHaveText(/Failed/);
    await pipelineRow(page, target.id).hover();
    await expect(page.getByTestId(`pipelines-list-view-run-${target.id}`)).toBeVisible();

    expect(requests).toEqual([]);
  });

  test('screenshots at 1640×960, light and dark, against the mockup', async ({ page, request }) => {
    await seedPipelineViaApi(request, identity, 'ZZ scratch live output test', {
      status: 'draft',
      kind: 'experiment',
      description: 'Test live output',
    });
    await page.goto('/pipelines');
    await expect(page.getByTestId('pipelines-list-groups')).toBeVisible();

    const rows = page.locator('[data-testid^="pipelines-list-groups-row-"]');
    const firstId = (await rows.first().getAttribute('data-testid'))!.replace('pipelines-list-groups-row-', '');

    for (const theme of ['light', 'dark'] as const) {
      await setTheme(page, theme);
      await page.waitForTimeout(300);
      await page.mouse.move(0, 0);
      await page.screenshot({ path: `${SHOT_DIR}/page.${theme}.png`, fullPage: false });

      // One row hovered: "▶ Open" visible.
      await pipelineRow(page, firstId).hover();
      await expect(page.getByTestId(`pipelines-list-open-${firstId}`)).toBeVisible();
      await page.screenshot({ path: `${SHOT_DIR}/row-hover.${theme}.png`, fullPage: false });

      // One "⋯" menu open.
      await pipelineRow(page, firstId).locator('[data-grouped-list-menu] button[aria-haspopup="menu"]').click();
      await expect(page.getByRole('menuitem', { name: /^Open$/ })).toBeVisible();
      await page.screenshot({ path: `${SHOT_DIR}/row-menu.${theme}.png`, fullPage: false });
      await page.keyboard.press('Escape');
    }

    // No horizontal scroll at this width.
    const overflow = await page.evaluate(() => document.documentElement.scrollWidth > document.documentElement.clientWidth);
    expect(overflow).toBe(false);
  });

  test('Group select and Filter popover write the URL', async ({ page }) => {
    await page.goto('/pipelines');
    await page.getByTestId('pipelines-list-group-by').selectOption('status');
    await expect(page).toHaveURL(/[?&]group=status/);
    await expect(page.getByTestId('pipelines-list-groups-group-toggle-published')).toBeVisible();

    await page.getByTestId('pipelines-list-filter-trigger').click();
    await page.getByTestId('pipelines-filter-failures').click();
    await expect(page).toHaveURL(/[?&]health=failed/);
    await page.keyboard.press('Escape');
  });

  test('row menu: Rename and Delete reach the server', async ({ page, request }) => {
    const seeded = await seedPipelineViaApi(request, identity, uniquePipelineName('E2E List Rename'), { status: 'draft' });
    await page.goto('/pipelines');
    await expect(pipelineRow(page, seeded.id)).toBeVisible();

    await clickRowMenuItem(page, seeded.id, /^Rename/);
    await page.getByTestId('rename-pipeline-name').fill(`${seeded.name} renamed`);
    await page.getByTestId('rename-pipeline-confirm').click();
    await expect(pipelineRow(page, seeded.id)).toContainText('renamed', { timeout: 10_000 });

    await clickRowMenuItem(page, seeded.id, /^Delete$/);
    await page.getByTestId('delete-pipeline-confirm').click();
    await expect(pipelineRow(page, seeded.id)).toHaveCount(0, { timeout: 10_000 });
    const gone = await request.get(`${PLATFORM_API}/api/pipelines/defs/${seeded.id}`, { headers: authHeaders(identity) });
    expect(gone.status()).toBe(404);
  });
});
