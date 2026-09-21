// frontend/scripts/active-now-live-check.mjs
//
// Acceptance check for the Active Now split view against the seeded scenario.
// Headless, read-only, and it never sends a message: it loads the panel, reads
// what the reader would read, clicks one node, and reports geometry.
//
//   node scripts/active-now-live-check.mjs [screenshot path]
//
// Requires the dev server on :15174 and `node scripts/seed-active-now-scenario.mjs`
// to have been run from the repository root.

import { chromium } from '@playwright/test';

const URL = 'http://localhost:15174/social/chat/dm/dev-connor?as=frank&panel=work-graph%3Adev-connor&panel.day=2026-09-21&panel.timezone=America%2FNew_York';
const OUT = process.argv[2] ?? '/tmp/live-split.png';

const browser = await chromium.launch();
const page = await browser.newPage({ viewport: { width: 1506, height: 900 } });
const problems = [];
page.on('console', (m) => { if (m.type() === 'error' || m.type() === 'warning') problems.push(`${m.type()}: ${m.text().slice(0, 200)}`); });
page.on('pageerror', (e) => problems.push(`pageerror: ${e.message}`));

await page.goto(URL, { waitUntil: 'networkidle' });
await page.waitForTimeout(1200);
// The shell's workspace sidebar is not part of this feature and is collapsed
// in the approved prototypes; collapse it so the four panes are measured
// against the same width the design was drawn at.
await page.getByRole('button', { name: /collapse|hide workspace|«/i }).first().click({ timeout: 2000 }).catch(() => {});
await page.waitForTimeout(1200);

const header = await page.locator('[data-testid="work-activity-header"]').first().innerText().catch(() => '(no header)');
console.log('HEADER', JSON.stringify(header));

const nodes = await page.locator('[data-work-node]').count().catch(() => 0);
const rfNodes = await page.locator('.react-flow__node').count();
console.log('nodes', nodes, 'react-flow nodes', rfNodes);

// Geometry of the first few React Flow nodes, to see the layout the canvas got.
const boxes = await page.locator('.react-flow__node').evaluateAll((els) => els.slice(0, 12).map((el) => {
  const r = el.getBoundingClientRect();
  return { t: (el.textContent ?? '').slice(0, 24).replace(/\s+/g, ' '), x: Math.round(r.x), y: Math.round(r.y), w: Math.round(r.width), h: Math.round(r.height) };
}));
console.log('BOXES', JSON.stringify(boxes, null, 1));

// Click the node the way a person would.
const DECK = 'wg_node_df316cc13154c9abc9a598aee96c3e4b3afc972401f7e61066ec3ff3f70fc755';
const target = page.locator(`.react-flow__node-activity[data-id*="${DECK}"]`).first();
if (await target.count()) {
  await target.click({ timeout: 5000 }).catch((e) => console.log('click failed', e.message.slice(0, 300)));
  await page.waitForTimeout(800);
  console.log('URL after click', page.url().slice(page.url().indexOf('?')));
  console.log('pane present', await page.locator('[data-testid="work-node-pane"]').count());
} else {
  console.log('no Sprint review node found');
}

const paneWidth = await page.locator('[data-testid="work-node-pane"]').evaluate((el) => Math.round(el.getBoundingClientRect().width)).catch(() => 0);
const placement = await page.locator('[data-testid="work-node-pane"]').getAttribute('data-placement').catch(() => null);
console.log('pane width', paneWidth, 'placement', placement);
const activityWidth = await page.locator('[data-testid="active-work-graph-panel"]').evaluate((el) => Math.round(el.getBoundingClientRect().width)).catch(() => 0);
const canvasWidth = await page.locator('.react-flow').evaluate((el) => Math.round(el.getBoundingClientRect().width)).catch(() => 0);
console.log('activity pane', activityWidth, 'react-flow', canvasWidth);
console.log('effort frames', await page.locator('.react-flow__node-effort').count());
console.log('pane sections', JSON.stringify(await page.locator('[data-testid="work-node-pane"]').innerText().catch(() => '')).slice(0, 400));

// Does an explicit fit rescue the layout? If it does, the initial fit is the bug.
const before = await page.locator('.react-flow__node-effort').evaluateAll((els) => els.map((el) => Math.round(el.getBoundingClientRect().width)));
await page.getByRole('button', { name: 'Fit graph' }).click().catch(() => {});
await page.waitForTimeout(600);
const after = await page.locator('.react-flow__node-effort').evaluateAll((els) => els.map((el) => Math.round(el.getBoundingClientRect().width)));
console.log('effort frame widths before/after Fit graph', JSON.stringify(before), JSON.stringify(after));

await page.screenshot({ path: OUT, fullPage: false });
console.log('PROBLEMS', JSON.stringify(problems.slice(0, 12), null, 1));
await browser.close();
