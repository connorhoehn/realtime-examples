#!/usr/bin/env node
// Screenshot one live page and compare it with a mockup PNG.
//
//   node scripts/dev/mockup-compare.mjs --mockup <png> [--url /documents/...]
//        [--viewport 1672x941] [--theme light] [--out <dir>] [--name folders]
//        [--base http://localhost:15174] [--click <selector>] [--actions <module.mjs>]
//
// Writes into --out (default: next to the mockup):
//   <name>-<theme>-<WxH>.png          the live page
//   <name>-<theme>-<WxH>-compare.png  mockup | live, side by side (scaled to the live height)
//   <name>-<theme>-<WxH>-overlay.png  50 % blend of the two, plus a difference layer below
//
// Composition runs in the same headless chromium (canvas), so it needs no image
// library. Uses frontend/'s Playwright — never the user's Chrome. Read the
// compare image yourself; this script does not score anything.
import { createRequire } from 'node:module';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const repo = path.resolve(here, '..', '..');
const require = createRequire(path.join(repo, 'frontend', 'package.json'));
const { chromium } = require('playwright');

const args = {};
for (let i = 2; i < process.argv.length; i++) {
  const a = process.argv[i];
  if (!a.startsWith('--')) continue;
  const next = process.argv[i + 1];
  if (next && !next.startsWith('--')) { args[a.slice(2)] = next; i++; } else args[a.slice(2)] = 'true';
}
if (!args.mockup) { console.error('--mockup <png> is required'); process.exit(2); }
const BASE = args.base ?? 'http://localhost:15174';
const today = new Date().toISOString().slice(0, 10);
const URL_PATH = args.url ?? `/documents/active-now-${today}-release-plan?as=connor`;
const [W, H] = (args.viewport ?? '1672x941').split('x').map(Number);
const THEME = args.theme ?? 'light';
const OUT = args.out ?? path.dirname(args.mockup);
const NAME = args.name ?? 'folders';
const READY = args.ready ?? '[data-testid="explorer-folders"]';
const label = `${NAME}-${THEME}-${W}x${H}`;
// --group-by status (the Work view) and --click <selector> (clicked once the
// page is ready, e.g. the Run draft tab) let the Work mockup be compared too.
const GROUP_BY = args['group-by'] ?? 'folders';
const CLICK = args.click ?? null;

await mkdir(OUT, { recursive: true });
const browser = await chromium.launch();
try {
  const page = await browser.newPage({ viewport: { width: W, height: H } });
  await page.addInitScript(([t, g]) => {
    try { localStorage.setItem('wsg-theme', t); localStorage.setItem('documents:rail:groupBy', g); } catch { /* defaults */ }
  }, [THEME, GROUP_BY]);
  await page.goto(BASE + URL_PATH, { waitUntil: 'domcontentloaded', timeout: 30000 });
  await page.waitForLoadState('networkidle', { timeout: 15000 }).catch(() => {});
  await page.waitForSelector('[data-testid="connected-indicator"]', { timeout: 20000 }).catch(() => {});
  await page.waitForSelector(READY, { timeout: 20000 });
  await page.evaluate((t) => document.documentElement.setAttribute('data-theme', t), THEME);
  if (CLICK) await page.locator(CLICK).first().click({ timeout: 8000 }).catch((e) => console.error(`--click: ${e.message}`));
  // --actions <module.mjs>: `export default async (page) => {…}` — drive the UI
  // into the mockup's state (add chips, type a draft) before the shot.
  if (args.actions) {
    const mod = await import(path.resolve(args.actions));
    await mod.default(page).catch((e) => console.error(`--actions: ${e.message}`));
  }
  await page.waitForTimeout(Number(args.settle ?? 2500));
  // Park the pointer off the page so no hover state is captured.
  await page.mouse.move(W - 2, H - 2);
  const livePath = path.join(OUT, `${label}.png`);
  await page.screenshot({ path: livePath });
  const overflow = await page.evaluate(() => ({
    x: document.documentElement.scrollWidth > window.innerWidth,
    y: document.documentElement.scrollHeight > window.innerHeight,
  }));

  const b64 = async (p) => `data:image/png;base64,${(await readFile(p)).toString('base64')}`;
  const [mock, live] = [await b64(args.mockup), await b64(livePath)];
  const comp = await browser.newPage({ viewport: { width: 400, height: 300 } });
  const out = await comp.evaluate(async ({ mock, live }) => {
    const load = (src) => new Promise((ok, no) => { const i = new Image(); i.onload = () => ok(i); i.onerror = no; i.src = src; });
    const [m, l] = [await load(mock), await load(live)];
    const w = l.width, h = l.height;
    // Side by side: mockup scaled to the live size, a 12 px gutter.
    const sbs = document.createElement('canvas');
    sbs.width = w * 2 + 12; sbs.height = h;
    const s = sbs.getContext('2d');
    s.fillStyle = '#ff00ff'; s.fillRect(0, 0, sbs.width, h);
    s.drawImage(m, 0, 0, w, h); s.drawImage(l, w + 12, 0, w, h);
    // Overlay: 50 % blend on top, absolute difference below.
    const ov = document.createElement('canvas');
    ov.width = w; ov.height = h * 2;
    const o = ov.getContext('2d');
    o.drawImage(m, 0, 0, w, h); o.globalAlpha = 0.5; o.drawImage(l, 0, 0, w, h); o.globalAlpha = 1;
    o.drawImage(m, 0, h, w, h); o.globalCompositeOperation = 'difference'; o.drawImage(l, 0, h, w, h);
    return { sbs: sbs.toDataURL('image/png'), ov: ov.toDataURL('image/png') };
  }, { mock, live });
  const save = (p, d) => writeFile(p, Buffer.from(d.split(',')[1], 'base64'));
  await save(path.join(OUT, `${label}-compare.png`), out.sbs);
  await save(path.join(OUT, `${label}-overlay.png`), out.ov);
  console.log(JSON.stringify({ live: livePath, compare: path.join(OUT, `${label}-compare.png`), overlay: path.join(OUT, `${label}-overlay.png`), overflow }, null, 2));
} finally {
  await browser.close();
}
