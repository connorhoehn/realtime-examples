import { chromium } from '@playwright/test';

const OUT = process.argv[2] ?? '.';
const SLUGS = (process.argv[3] ?? 'document-agent-review').split(',');

const browser = await chromium.launch({ channel: 'chromium', headless: true });
const ctx = await browser.newContext({ viewport: { width: 1600, height: 1000 } });
const page = await ctx.newPage();
const report = {};

for (const slug of SLUGS) {
  const url = `http://localhost:15174/pipelines/${slug}?as=eve`;
  await page.goto(url, { waitUntil: 'domcontentloaded' });
  await page.waitForTimeout(3500);
  await page.screenshot({ path: `${OUT}/${slug}.png`, fullPage: false });

  const data = await page.evaluate(() => {
    const rect = (el) => { const r = el.getBoundingClientRect(); return { x: Math.round(r.x), y: Math.round(r.y), w: Math.round(r.width), h: Math.round(r.height) }; };
    const nodes = [...document.querySelectorAll('.react-flow__node')].map((n) => ({
      id: n.getAttribute('data-id'),
      type: n.getAttribute('data-testid') || '',
      ...rect(n),
      transform: n.style.transform,
    }));
    const edges = [...document.querySelectorAll('.react-flow__edge')].map((e) => ({
      id: e.getAttribute('data-id') || e.getAttribute('data-testid'),
    }));
    // panels
    const panels = [...document.querySelectorAll('aside, [class*="panel" i], [data-testid*="panel" i]')]
      .slice(0, 30)
      .map((p) => ({ tag: p.tagName, testid: p.getAttribute('data-testid'), cls: (p.className || '').toString().slice(0, 60), ...rect(p), text: (p.textContent || '').trim().slice(0, 120) }));
    const palette = [...document.querySelectorAll('[data-testid^="palette-"], [data-testid*="palette" i]')]
      .map((p) => ({ testid: p.getAttribute('data-testid'), text: (p.textContent||'').trim().slice(0,60) }));
    return { nodes, edgeCount: edges.length, panels, palette, title: document.title, bodyW: document.body.clientWidth };
  });

  // overlap detection
  const ov = [];
  for (let i = 0; i < data.nodes.length; i++) {
    for (let j = i + 1; j < data.nodes.length; j++) {
      const a = data.nodes[i], b = data.nodes[j];
      const ox = Math.min(a.x + a.w, b.x + b.w) - Math.max(a.x, b.x);
      const oy = Math.min(a.y + a.h, b.y + b.h) - Math.max(a.y, b.y);
      if (ox > 0 && oy > 0) ov.push({ a: a.id, b: b.id, ox, oy });
      else if (ox > -24 && oy > 0) ov.push({ a: a.id, b: b.id, gapX: ox, note: 'tight' });
    }
  }
  report[slug] = { ...data, overlaps: ov };
}

console.log(JSON.stringify(report, null, 2));
await browser.close();
