import { chromium } from '@playwright/test';
const OUT = process.argv[2];
const BASE = 'http://localhost:15174';
const tz = 'America/New_York';
const day = new Date().toLocaleDateString('en-CA', { timeZone: tz });
const b = await chromium.launch();
const p = await b.newPage({ viewport: { width: 1920, height: 1200 } });
const settle = (ms) => p.waitForTimeout(ms);
await p.goto(`${BASE}/social/chat/c/general?as=frank&panel=work-graph:dev-frank&panel.day=${day}&panel.timezone=${encodeURIComponent(tz)}`, { waitUntil: 'domcontentloaded' });
await p.locator('[data-testid="work-activity-header"]').waitFor({ timeout: 30000 }).catch(() => {});
await settle(9000);
const ex = p.locator('[data-testid="work-activity-header-expand"]').first();
if (await ex.count()) { await ex.click(); await settle(5000); }
const cards = p.locator('.react-flow__node[data-id*=\'"node"\']');
for (let i = 0, n = await cards.count(); i < n; i += 1) {
  await cards.nth(i).click({ timeout: 3000 }).catch(() => {});
  await settle(3500);
  if (await p.locator('[data-testid="work-compute-pane"]').count()) { await settle(6000); break; }
}
console.log('PANE PLACEMENT', await p.locator('[data-testid="work-node-pane"]').first().getAttribute('data-placement'));
console.log('PANE BOX', JSON.stringify(await p.locator('[data-testid="work-node-pane"]').first().boundingBox()));
console.log('COMPUTE BOX', JSON.stringify(await p.locator('[data-testid="work-compute-pane"]').first().boundingBox()));
console.log('PANEL WIDTH', await p.locator('[data-testid="active-work-graph-panel"]').first().evaluate((e) => Math.round(e.getBoundingClientRect().width)));
await p.screenshot({ path: `${OUT}/probe-pane-full.png` });
await b.close();
