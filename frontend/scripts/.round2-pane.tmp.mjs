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
  const pane = p.locator('[data-testid="work-compute-pane"]').first();
  if (await pane.count()) {
    await settle(6000);
    await pane.scrollIntoViewIfNeeded().catch(() => {});
    await settle(1500);
    console.log('BOX', JSON.stringify(await pane.boundingBox()));
    await pane.screenshot({ path: `${OUT}/live-compute-pane.png` });
    const tabs = await p.locator('[data-testid="work-compute-pane"] button').allInnerTexts();
    console.log('TABS', JSON.stringify(tabs.slice(0, 12)));
    const activity = p.locator('[data-testid="work-compute-pane"] button', { hasText: /^Activity$/ }).first();
    if (await activity.count()) { await activity.click(); await settle(3000); }
    console.log('PARTICLES', await p.locator('[data-testid^="work-compute-pane"][data-testid$="particles"]').count());
    await pane.screenshot({ path: `${OUT}/live-particles-pane.png` });
    break;
  }
}
await b.close();
