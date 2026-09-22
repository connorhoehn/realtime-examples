// Element-scoped captures, so the pane and the lab are legible rather than a
// screenshot of the whole app with them at the edge.
import { chromium } from '@playwright/test';
const OUT = process.argv[2];
const BASE = 'http://localhost:15174';
const tz = 'America/New_York';
const day = new Date().toLocaleDateString('en-CA', { timeZone: tz });
const PANEL = `${BASE}/social/chat/c/general?as=frank&panel=work-graph:dev-frank&panel.day=${day}&panel.timezone=${encodeURIComponent(tz)}`;
const b = await chromium.launch();
const p = await b.newPage({ viewport: { width: 1800, height: 1050 } });
const settle = (ms) => p.waitForTimeout(ms);
const log = (k, v) => console.log(k, typeof v === 'string' ? v.replace(/\n/g, ' ⏎ ').slice(0, 400) : JSON.stringify(v));

await p.goto(PANEL, { waitUntil: 'domcontentloaded' });
await p.locator('[data-testid="work-activity-header"]').waitFor({ timeout: 30000 }).catch(() => {});
await settle(9000);
const ex = p.locator('[data-testid="work-activity-header-expand"]').first();
if (await ex.count()) { await ex.click(); await settle(5000); }

const cards = p.locator('.react-flow__node[data-id*=\'"node"\']');
const n = await cards.count();
for (let i = 0; i < n; i += 1) {
  await cards.nth(i).click({ timeout: 3000 }).catch(() => {});
  await settle(3500);
  if (await p.locator('[data-testid="work-compute-pane"]').count()) {
    await settle(5000);
    log('COMPUTE', await p.locator('[data-testid="work-compute-pane"]').first().innerText().catch(() => ''));
    await p.locator('[data-testid="work-node-pane"]').first()
      .screenshot({ path: `${OUT}/live-compute-pane.png` })
      .catch(async () => { await p.locator('[data-testid="work-compute-pane"]').first().screenshot({ path: `${OUT}/live-compute-pane.png` }); });
    // The tabs: Activity carries the tail, and the particles ride it.
    const activityTab = p.locator('[data-testid="work-compute-pane"] button', { hasText: /^Activity$/ }).first();
    if (await activityTab.count()) { await activityTab.click(); await settle(2500); }
    log('PARTICLES', await p.locator('[data-testid="work-compute-pane-particles"], [data-testid="work-compute-pane-shell-particles"]').count());
    await p.locator('[data-testid="work-node-pane"]').first().screenshot({ path: `${OUT}/live-particles-pane.png` }).catch(() => {});
    break;
  }
}

const lab = p.locator('[data-testid="work-activity-header-views"] button', { hasText: /computer lab/i }).first();
if (await lab.count()) {
  await lab.click();
  await settle(9000);
  await p.locator('[data-testid="active-work-graph-panel"]').first().screenshot({ path: `${OUT}/live-computer-lab.png` }).catch(() => {});
  log('LAB', await p.locator('[data-testid="computer-lab-view"]').first().innerText().catch(() => '(absent)'));
}

const docId = process.env.PRESENTATION_DOC_ID ?? '22e8d126-2b17-4311-ba4a-435bb2c5477b';
await p.goto(`${BASE}/documents/${docId}?as=frank&type=presentation`, { waitUntil: 'domcontentloaded' });
await settle(8000);
log('PRESENTATION', await p.locator('[data-testid="presentation-document"]').first().innerText().catch(() => '(absent)'));
await p.locator('[data-testid="presentation-document"]').first().screenshot({ path: `${OUT}/live-presentation-view.png` }).catch(() => {});
await b.close();
