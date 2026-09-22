// Round-2 panel captures — compute pane, sources rows, Computer Lab,
// presentation view. Sends NO chat message: it only reads what is already
// there, so it can be re-run freely.
//
//   node scripts/.round2-panel.tmp.mjs <output directory>

import { chromium } from '@playwright/test';

const OUT = process.argv[2] ?? '/tmp';
const BASE = 'http://localhost:15174';
const tz = 'America/New_York';
const day = new Date().toLocaleDateString('en-CA', { timeZone: tz });
const PANEL = `${BASE}/social/chat/c/general?as=frank&panel=work-graph:dev-frank&panel.day=${day}&panel.timezone=${encodeURIComponent(tz)}`;

const browser = await chromium.launch();
const page = await browser.newPage({ viewport: { width: 1800, height: 1000 } });
const problems = [];
page.on('pageerror', (e) => problems.push(`pageerror: ${e.message}`));

const settle = (ms = 1200) => page.waitForTimeout(ms);
const shot = (name) => page.screenshot({ path: `${OUT}/${name}.png`, fullPage: false });
const text = async (sel) => page.locator(sel).first().innerText().catch(() => '(absent)');
const count = (sel) => page.locator(sel).count();
const log = (k, v) => console.log(k, typeof v === 'string' ? v.replace(/\n/g, ' ⏎ ').slice(0, 400) : JSON.stringify(v));

await page.goto(PANEL, { waitUntil: 'domcontentloaded' });
await page.locator('[data-testid="work-activity-header"]').waitFor({ timeout: 30000 }).catch(() => {});
await settle(10000);

log('PANEL TEXT', await text('[data-testid="active-work-graph-panel"]'));
log('NODES', await count('.react-flow__node[data-id*=\'"node"\']'));
log('EFFORTS', await count('[data-testid="work-effort"]'));

// Expand the panel so the canvas has room, then let it settle again.
const expand = page.locator('[data-testid="work-activity-header-expand"]').first();
if (await expand.count()) { await expand.click(); await settle(5000); }
log('NODES (expanded)', await count('.react-flow__node[data-id*=\'"node"\']'));

// An effort frame draws its own cards only once it is focused; the overview
// shows the frames themselves. Focus the agent-loop effort first.
const focus = page.getByRole('button', { name: /^Focus/ }).first();
if (await focus.count()) { await focus.click().catch(() => {}); await settle(5000); }
log('NODES (focused)', await count('.react-flow__node[data-id*=\'"node"\']'));
log('PANEL TEXT (focused)', await text('[data-testid="active-work-graph-panel"]'));

// The activity canvas renders each card as a React Flow node whose data-id
// carries the entity id; the card's own testid is not on the flow wrapper.
const cards = page.locator('.react-flow__node[data-id*=\'"node"\']');
const n = await cards.count();
log('TITLES', await page.locator('[data-testid="work-node-title"]').allInnerTexts().catch(() => []));

let computeOn = null;
let sourcesOn = null;
for (let i = 0; i < n; i += 1) {
  const label = (await cards.nth(i).innerText().catch(() => '')).replace(/\n/g, ' · ').slice(0, 70);
  await cards.nth(i).click({ timeout: 3000 }).catch(() => {});
  await settle(3500);
  if (!computeOn && await count('[data-testid="work-compute-pane"]')) {
    computeOn = label;
    await settle(4000);
    log('COMPUTE FOR', label);
    log('COMPUTE STATUS', await text('[data-testid="work-compute-pane-status"]'));
    log('COMPUTE OWNER', await text('[data-testid="work-compute-pane-owner"]'));
    log('COMPUTE METRICS', await text('[data-testid="work-compute-pane-metrics"]'));
    log('COMPUTE TERMINAL', await text('[data-testid="work-compute-pane-terminal"]'));
    log('COMPUTE PROGRESS', await text('[data-testid="work-compute-pane-progress"]'));
    log('COMPUTE ARTIFACTS', await text('[data-testid="work-compute-pane-artifacts"]'));
    log('COMPUTE NOTICE', await text('[data-testid="work-compute-pane-notice"]'));
    log('COMPUTE PARTICLES', await count('[data-testid="work-compute-pane-particles"]'));
    await shot('live-compute-pane');
  }
  if (!sourcesOn) {
    const rows = await page.locator('[data-testid="activity-inspector"]').innerText().catch(() => '');
    if (/sources/i.test(rows)) {
      sourcesOn = label;
      log('SOURCES FOR', label);
      log('INSPECTOR', rows);
      await shot('live-sources-explorer');
    }
  }
  if (computeOn && sourcesOn) break;
}
if (!computeOn) log('COMPUTE', '(no node opened a compute pane)');
if (!sourcesOn) log('SOURCES', '(no pane listed sources)');

// Computer Lab
const labSwitch = page.locator('[data-testid="work-activity-header-views"] button', { hasText: /computer lab/i }).first();
if (await labSwitch.count()) {
  await labSwitch.click();
  await settle(8000);
  log('LAB URL', page.url().includes('panel.view=lab') ? 'panel.view=lab' : page.url());
  log('LAB NOTE', await text('[data-testid="work-activity-header-view-note"]'));
  log('LAB QUEUE', await page.locator('[data-testid^="computer-lab-queue-card"]').allInnerTexts().catch(() => []));
  log('LAB RAIL', await text('[data-testid="lab-rail"], [data-testid="computer-lab"]'));
  await shot('live-computer-lab');
}

// Presentation view
await page.goto(`${BASE}/documents?as=frank`, { waitUntil: 'domcontentloaded' });
await settle(7000);
const docIds = await page.evaluate(() => Array.from(document.querySelectorAll('[data-testid^="document-card-"]'))
  .map((el) => el.getAttribute('data-testid').replace('document-card-', '')));
log('DOC IDS', docIds.slice(0, 5));
const docId = process.env.PRESENTATION_DOC_ID ?? docIds[0];
if (docId) {
  await page.goto(`${BASE}/documents/${docId}?as=frank&type=presentation`, { waitUntil: 'domcontentloaded' });
  await settle(7000);
  log('PRESENTATION', await text('[data-testid="presentation-document"]'));
  log('PRESENTATION POSITION', await text('[data-testid="presentation-document-position"]'));
  log('PRESENTATION EMPTY', await text('[data-testid="presentation-document-empty"]'));
  log('PRESENTATION ERROR', await text('[data-testid="presentation-document-error"]'));
  await shot('live-presentation-view');
}

console.log('PROBLEMS', JSON.stringify(problems.slice(0, 8), null, 1));
await browser.close();
