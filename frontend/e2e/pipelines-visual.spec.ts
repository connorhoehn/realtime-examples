// Pipelines directory — visual verification against the mockup
// (docs/design/pipelines-page, WS-F).
//
// Not a pass/fail on pixels: it screenshots the states a reviewer compares to
// the mockup, and asserts the DATA the mockup shows — group counts, the pill
// that reads the last-run rollup, the route line on hover, and "View run"
// landing on the failed run. Seed first:
//
//   node scripts/seed-pipelines-scenario.mjs
//   cd frontend && npx playwright test e2e/pipelines-visual.spec.ts --project=chromium
//
// Screenshots land in frontend/e2e/test-results/pipelines-visual/ (gitignored;
// PIPELINES_SHOTS overrides) as <theme>-<w>x<h>-<state>.png for the states:
// all, group-collapsed, row-hover, menu-open, filter-open, composer-focused.
//
// Two viewports (1640×960, the mockup's; 1280×720, the small laptop) × two
// themes. The theme is stamped on <html> before the app boots, the way
// app-chrome-contrast.spec.ts does it, and asserted after load so a dark run
// can never silently be a second light run.

import { test, expect, type APIRequestContext, type Page } from '@playwright/test';
import { mkdir } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { authHeaders, PLATFORM_API } from './helpers/pipelines';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const SHOTS = process.env.PIPELINES_SHOTS ?? path.join(HERE, 'test-results', 'pipelines-visual');
const AS = 'connor';
const SUB = 'dev-connor';
const T = 'pipelines-list';
const VIEWPORTS = [
  { width: 1640, height: 960 },
  { width: 1280, height: 720 },
];
const THEMES = ['light', 'dark'] as const;
const MOCKUP_SENTENCE = 'Create a pipeline that reviews a document, asks me to approve the plan, then suggests edits.';
/** Console noise that is not the page's fault (a dropped socket, a 4xx probe). */
const NOISE = /net::ERR_|Failed to load resource|WebSocket|ERR_CONNECTION|401|403|404/;

interface CatalogEntry {
  id: string;
  name: string;
  status?: string;
  workType?: string;
  readOnly?: boolean;
  route?: string[];
  rollup?: { lastRunId?: string; lastRunStatus?: string | null; failedOfRecent?: number; recent?: unknown[] } | null;
}

async function catalog(request: APIRequestContext): Promise<CatalogEntry[]> {
  const res = await request.get(`${PLATFORM_API}/api/pipelines/defs?include=rollup`, { headers: authHeaders(SUB) });
  expect(res.status(), 'GET /api/pipelines/defs?include=rollup').toBe(200);
  const body = (await res.json()) as { pipelines: CatalogEntry[] };
  return body.pipelines;
}

/** The rows the page can show: a definition status the list knows. */
const SHOWN_STATUSES = new Set(['draft', 'published', 'archived']);

function expectedGroups(entries: CatalogEntry[]): Map<string, string[]> {
  const groups = new Map<string, string[]>();
  for (const e of entries) {
    if (!SHOWN_STATUSES.has(e.status ?? '')) continue;
    const wt = e.workType ?? 'other';
    groups.set(wt, [...(groups.get(wt) ?? []), e.id]);
  }
  return groups;
}

async function applyTheme(page: Page, theme: string) {
  await page.addInitScript((t) => {
    try {
      localStorage.setItem('wsg-theme', t as string);
    } catch {
      /* the attribute below is what matters */
    }
    const apply = () => {
      if (!document.documentElement) return false;
      document.documentElement.setAttribute('data-theme', t as string);
      return true;
    };
    if (!apply()) {
      const obs = new MutationObserver(() => {
        if (apply()) obs.disconnect();
      });
      obs.observe(document, { childList: true, subtree: true });
    }
  }, theme);
}

function watchConsole(page: Page): string[] {
  const errors: string[] = [];
  page.on('console', (m) => {
    if (m.type() === 'error') errors.push(m.text().slice(0, 200));
  });
  page.on('pageerror', (e) => errors.push(`pageerror: ${String(e.message).slice(0, 200)}`));
  return errors;
}

async function openDirectory(page: Page, theme: string) {
  await page.goto(`/pipelines?as=${AS}`);
  await expect(page.getByTestId(`${T}-groups`)).toBeVisible({ timeout: 30_000 });
  await expect(page.locator('html')).toHaveAttribute('data-theme', theme);
  // The rollups arrive with the one list call; the pill for the seeded row is
  // the proof the call landed.
  await expect(page.getByTestId(`${T}-pill-deck-revise`)).toBeVisible({ timeout: 15_000 });
}

/** Every running CSS transition/animation finished — a popover fading in or a
 *  hover control at half opacity is not the state a reviewer compares. */
async function settled(page: Page) {
  await page.evaluate(() => Promise.all(document.getAnimations().map((a) => a.finished.catch(() => undefined))));
  await page.evaluate(() => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r))));
}

async function shot(page: Page, label: string, state: string) {
  await settled(page);
  const file = path.join(SHOTS, `${label}-${state}.png`);
  await page.screenshot({ path: file, fullPage: false });
  return file;
}

test.beforeAll(async () => {
  await mkdir(SHOTS, { recursive: true });
});

for (const theme of THEMES) {
  for (const vp of VIEWPORTS) {
    const label = `${theme}-${vp.width}x${vp.height}`;

    test.describe(`${label}`, () => {
      test.use({ viewport: vp });

      test(`states: all, group collapsed, row hover, menu open, filter open, composer focused`, async ({ page }) => {
        test.setTimeout(120_000);
        const errors = watchConsole(page);
        await applyTheme(page, theme);
        await openDirectory(page, theme);
        const files: string[] = [];

        // 1. All pipelines.
        files.push(await shot(page, label, 'all'));
        const overflow = await page.evaluate(() => {
          const pg = document.querySelector('[data-testid="pipelines-page"]')!;
          const wide = [...document.querySelectorAll('body *')]
            .filter((e) => { const r = e.getBoundingClientRect(); return r.width > 0 && r.right > window.innerWidth + 0.5; })
            .slice(0, 3)
            .map((e) => `${e.tagName.toLowerCase()}${(e as HTMLElement).dataset.testid ? `[${(e as HTMLElement).dataset.testid}]` : ''} right=${Math.round(e.getBoundingClientRect().right)}`);
          return { pageScrollWidth: pg.scrollWidth, pageClientWidth: pg.clientWidth, scrollWidth: document.documentElement.scrollWidth, clientWidth: document.documentElement.clientWidth, scrollHeight: document.documentElement.scrollHeight, innerHeight: window.innerHeight, wide };
        });
        // This page must not scroll sideways. The document is reported, not
        // asserted: the app header's right-hand cluster is the shell's, and it
        // has run past 1280 on its own (README, "Against the mockup").
        expect(overflow.pageScrollWidth, 'no horizontal scroll inside the page').toBeLessThanOrEqual(overflow.pageClientWidth);
        test.info().annotations.push({ type: 'document-overflow-x', description: overflow.scrollWidth > overflow.clientWidth ? `${overflow.scrollWidth} vs ${overflow.clientWidth}: ${overflow.wide.join(', ')}` : 'none' });
        test.info().annotations.push({ type: 'page-scroll', description: `${overflow.scrollHeight} vs ${overflow.innerHeight} (the mockup docks the composer; the list, not the page, scrolls)` });

        // 2. A group collapsed (Conversations & media), then restored so the
        //    persisted toggle does not leak into the next state.
        const toggle = page.getByTestId(`${T}-groups-group-toggle-conversations`);
        await toggle.click();
        await expect(page.getByTestId(`${T}-groups-row-recording-finalize`)).toBeHidden();
        files.push(await shot(page, label, 'group-collapsed'));
        await toggle.click();
        await expect(page.getByTestId(`${T}-groups-row-recording-finalize`)).toBeVisible();

        // 3. A row hovered: Open appears and the second line becomes the route.
        const row = page.getByTestId(`${T}-groups-row-document-agent-edit`);
        await row.scrollIntoViewIfNeeded();
        await row.hover();
        await expect(page.getByTestId(`${T}-open-document-agent-edit`)).toBeVisible();
        await expect(page.getByTestId(`${T}-groups-row-hover-subline-document-agent-edit`)).toHaveText('/doc → Read → Plan → Approval → Suggestions');
        files.push(await shot(page, label, 'row-hover'));

        // 4. The row's "⋯" menu open.
        await page.getByTestId(`${T}-groups-row-menu-trigger-document-agent-edit`).click();
        await expect(page.locator('[role="menu"], [role="listbox"]').first()).toBeVisible();
        files.push(await shot(page, label, 'menu-open'));
        await page.keyboard.press('Escape');
        await expect(page.locator('[role="menu"]')).toHaveCount(0);

        // 5. Filter open.
        await page.getByTestId(`${T}-filter-trigger`).click();
        await expect(page.getByTestId('pipelines-filters')).toBeVisible();
        // `toBeVisible` is layout, not paint: the popover is absolutely
        // positioned inside a toolbar row with `overflow: auto`, which clips it
        // (ui-components PipelinesListView, see README "Against the mockup").
        // Record whether a hit-test at its centre lands inside it, so the shot
        // is read for what it is.
        const painted = await page.getByTestId('pipelines-filters').evaluate((el) => {
          const r = el.getBoundingClientRect();
          const hit = document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2);
          return { inside: !!hit && el.contains(hit), rect: `${Math.round(r.left)},${Math.round(r.top)} ${Math.round(r.width)}x${Math.round(r.height)}`, hit: hit?.tagName ?? null };
        });
        test.info().annotations.push({ type: 'filter-popover-painted', description: `${painted.inside ? 'yes' : 'NO (clipped)'} — rect ${painted.rect}, centre hits ${painted.hit}` });
        files.push(await shot(page, label, 'filter-open'));
        await page.keyboard.press('Escape');
        await expect(page.getByTestId('pipelines-filters')).toBeHidden();

        // 6. The composer focused with the mockup's sentence typed, never sent.
        const input = page.getByTestId('pipelines-composer-input');
        await input.scrollIntoViewIfNeeded();
        await input.click();
        await page.keyboard.type(MOCKUP_SENTENCE, { delay: 2 });
        await expect(input).toContainText('reviews a document');
        files.push(await shot(page, label, 'composer-focused'));

        const real = errors.filter((e) => !NOISE.test(e));
        expect(real, `console errors: ${real.join(' | ')}`).toEqual([]);
        test.info().annotations.push({ type: 'screenshots', description: files.join('\n') });
      });
    });
  }
}

test.describe('data: what the mockup shows is what the platform holds', () => {
  test.use({ viewport: VIEWPORTS[0] });

  test('group counts equal the catalog, the pills read the rollups, View run opens the failed run', async ({ page, request }) => {
    test.setTimeout(90_000);
    const entries = await catalog(request);
    const groups = expectedGroups(entries);
    await applyTheme(page, 'light');
    await openDirectory(page, 'light');

    // Group counts: every work type the catalog has is a group with that
    // many rows, and the badge says so.
    for (const [wt, ids] of groups) {
      await expect(page.getByTestId(`${T}-groups-group-count-${wt}`), `group ${wt}`).toHaveText(String(ids.length));
      for (const id of ids) await expect(page.getByTestId(`${T}-groups-row-${id}`), `row ${id} in ${wt}`).toBeAttached();
    }
    // Rows the catalog returns but the page cannot place are a finding, not a pass.
    const hidden = entries.filter((e) => !SHOWN_STATUSES.has(e.status ?? '')).map((e) => `${e.id} (status ${JSON.stringify(e.status ?? null)})`);
    test.info().annotations.push({ type: 'hidden-rows', description: hidden.length ? hidden.join(', ') : 'none' });

    // The seeded rollups (scripts/seed-pipelines-scenario.mjs).
    const deck = entries.find((e) => e.id === 'deck-revise');
    expect(deck?.rollup?.failedOfRecent, 'deck-revise rollup failedOfRecent').toBeGreaterThanOrEqual(1);
    expect(deck?.rollup?.lastRunStatus, 'deck-revise newest run').not.toBe('failed');
    await expect(page.getByTestId(`${T}-pill-deck-revise`)).toContainText(`${deck!.rollup!.failedOfRecent} of ${deck!.rollup!.recent!.length} failed`);
    await expect(page.getByTestId(`${T}-pill-deck-revise`)).toContainText(/\d+[mh] ago|just now/);

    const loop = entries.find((e) => e.id === 'chat-agent-loop');
    expect(loop?.rollup?.lastRunStatus, 'chat-agent-loop last run').toBe('failed');
    await expect(page.getByTestId(`${T}-pill-chat-agent-loop`)).toContainText('Failed');
    await expect(page.getByTestId(`${T}-pill-chat-agent-loop`)).toContainText(/\d+h ago/);

    await expect(page.getByTestId(`${T}-pill-zz-scratch-live-output-test`)).toHaveText('Draft');
    await expect(page.getByTestId(`${T}-pill-document-agent-edit`)).toHaveText('Published');

    // The route line is the platform's `route`, verbatim.
    const doc = entries.find((e) => e.id === 'document-agent-edit');
    await page.getByTestId(`${T}-groups-row-document-agent-edit`).hover();
    await expect(page.getByTestId(`${T}-groups-row-hover-subline-document-agent-edit`)).toHaveText(doc!.route!.join(' → '));

    // "View run" on the failed Agent loop lands on that run.
    await page.getByTestId(`${T}-view-run-chat-agent-loop`).click();
    await expect(page).toHaveURL(new RegExp(`/pipelines/chat-agent-loop/runs/${loop!.rollup!.lastRunId}`));
  });
});
