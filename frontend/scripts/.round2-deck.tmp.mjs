import { chromium } from '@playwright/test';
const OUT = process.argv[2];
const BASE = 'http://localhost:15174';
const b = await chromium.launch();
const p = await b.newPage({ viewport: { width: 1500, height: 950 } });
const settle = (ms) => p.waitForTimeout(ms);
await p.goto(`${BASE}/documents?as=frank`, { waitUntil: 'domcontentloaded' });
await settle(9000);
const ids = await p.evaluate(() => Array.from(document.querySelectorAll('[data-testid^="document-card-"]'))
  .map((el) => el.getAttribute('data-testid').replace('document-card-', '')));
console.log('IDS', JSON.stringify(ids));
for (const id of ids) {
  await p.goto(`${BASE}/documents/${id}?as=frank&type=presentation`, { waitUntil: 'domcontentloaded' });
  await settle(7000);
  const t = await p.locator('[data-testid="presentation-document"]').first().innerText().catch(() => '');
  const pos = await p.locator('[data-testid="presentation-document-position"]').first().innerText().catch(() => '');
  console.log(id, '→', JSON.stringify((t || '(absent)').replace(/\n/g, ' ⏎ ').slice(0, 220)), 'POS', JSON.stringify(pos));
  if (pos) {
    await p.locator('[data-testid="presentation-document"]').first().screenshot({ path: `${OUT}/live-presentation-view.png` });
    console.log('CAPTURED', id);
    break;
  }
}
await b.close();
