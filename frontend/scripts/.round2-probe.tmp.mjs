import { chromium } from '@playwright/test';
const OUT = process.argv[2];
const tz = 'America/New_York';
const day = new Date().toLocaleDateString('en-CA', { timeZone: tz });
const PANEL = `http://localhost:15174/social/chat/c/general?as=frank&panel=work-graph:dev-frank&panel.day=${day}&panel.timezone=${encodeURIComponent(tz)}`;
const b = await chromium.launch();
const p = await b.newPage({ viewport: { width: 1800, height: 1000 } });
await p.goto(PANEL, { waitUntil: 'domcontentloaded' });
await p.waitForTimeout(12000);
console.log('flow nodes', await p.locator('.react-flow__node').count());
console.log('flow node testids', JSON.stringify(await p.locator('.react-flow__node').evaluateAll((els) => els.map((e) => e.getAttribute('data-testid') || e.getAttribute('data-id') || e.className))));
const ex = p.locator('[data-testid="work-activity-header-expand"]').first();
if (await ex.count()) { await ex.click(); await p.waitForTimeout(6000); }
console.log('flow nodes (expanded)', await p.locator('.react-flow__node').count());
console.log('ids', JSON.stringify(await p.locator('.react-flow__node').evaluateAll((els) => els.map((e) => e.getAttribute('data-id')))));
await p.screenshot({ path: `${OUT}/probe-graph.png` });
await b.close();
