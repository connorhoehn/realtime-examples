import { chromium } from '@playwright/test';
const b = await chromium.launch({ channel: 'chromium', headless: true });
const p = await (await b.newContext({ viewport: { width: 1600, height: 1000 } })).newPage();
p.on('pageerror', e => console.log('PAGEERROR', String(e).slice(0,160)));
const made = [];
for (const slug of ['photo-auto-tag', 'receipt-ocr', 'content-moderation']) {
  await p.goto('http://localhost:15174/pipelines?as=eve', { waitUntil: 'domcontentloaded' });
  await p.waitForTimeout(4500);
  await p.locator('[data-testid="templates-btn"]').click();
  await p.waitForTimeout(1000);
  const use = p.locator(`[data-testid="template-use-${slug}"]`);
  if (!(await use.count())) { console.log('no template', slug); continue; }
  await use.click();
  await p.waitForTimeout(4500);
  const id = p.url().split('/').pop();
  made.push(id);
  console.log(slug, '→', id);
}
console.log('MADE', JSON.stringify(made));
await b.close();
