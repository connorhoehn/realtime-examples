#!/usr/bin/env node
// Type & control audit of the live frontend.
//
//   node scripts/dev/type-audit.mjs [--paths /a,/b] [--out docs/design/type-audit]
//        [--base http://localhost:15174] [--as alice] [--viewports 1280x720,1640x960]
//        [--themes light,dark] [--no-discover]
//
// For every path × viewport × theme it reads (through Playwright's Chromium,
// i.e. CDP) the computed type of every visible text element and the box of
// every control, finds the page title, and judges:
//
//   V1  a control (button, tab, link-button, input) whose font-size is larger
//       than the page title's — or any chrome text larger than the title
//   V2  buttons of the same variant+size with different padding / height
//       (grouped by the library Button's data-variant/data-size, else by an
//       inferred visual kind + font-size for boxed text buttons)
//   V3  a text size that is not a step of the library's type scale
//   V4  the same heading role (page title, section label, tab row) at
//       different sizes across pages
//   V5  two rails side by side whose items are on different type scales
//
// Writes <out>/REPORT.md and <out>/report.json. `<out>/accepted.json` may list
// violations that are known and owned elsewhere ({rule, path?, match, reason});
// they are reported with the reason and do not fail the run. Exit 1 when any
// violation is not accepted.
//
// Playwright is resolved from e2e/ (run `npm ci` there once). Frames on the
// gateway socket are counted as the render gate's second witness: a page that
// rendered but exchanged zero gateway frames is reported, not trusted.

import { createRequire } from 'node:module';
import { mkdir, writeFile, readFile } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const repo = path.resolve(here, '..', '..');

function loadChromium() {
  for (const dir of [path.join(repo, 'e2e'), path.join(repo, 'frontend')]) {
    const pkg = path.join(dir, 'package.json');
    if (!existsSync(pkg)) continue;
    const req = createRequire(pkg);
    for (const mod of ['@playwright/test', 'playwright']) {
      try { return req(mod).chromium; } catch { /* next */ }
    }
  }
  console.error('type-audit: Playwright not found — run `npm ci` in e2e/ first.');
  process.exit(2);
}
const chromium = loadChromium();

// ── args ────────────────────────────────────────────────────────────────────
function parseArgs(argv) {
  const out = {};
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (!a.startsWith('--')) continue;
    const key = a.slice(2);
    const next = argv[i + 1];
    if (next && !next.startsWith('--')) { out[key] = next; i++; } else out[key] = 'true';
  }
  return out;
}
const args = parseArgs(process.argv.slice(2));
const BASE = args.base ?? process.env.PLAYWRIGHT_BASE_URL ?? 'http://localhost:15174';
const AS = args.as ?? 'alice';
const OUT = path.resolve(repo, args.out ?? 'docs/design/type-audit');
const THEMES = (args.themes ?? 'light,dark').split(',').filter(Boolean);
const VIEWPORTS = (args.viewports ?? '1280x720,1640x960').split(',').map((v) => {
  const [width, height] = v.split('x').map(Number);
  return { width, height, label: v };
});
const DISCOVER = args['no-discover'] !== 'true' && !args.paths;

// The "Composer verify page" (created as alice through Documents → New → Page)
// and the seeded deck the visual audit uses. Override with --page / --deck.
const PAGE_ID = args.page ?? '910e232e-0a60-4c69-ad41-bee1181fccac';
const DECK_ID = args.deck ?? 'beeca980-0155-4fdf-99ec-618dbf26c337';

const SEED_PATHS = [
  '/',
  '/social/chat/c/general',
  '/social/chat/dm/dev-hank',
  '/social/calls',
  '/social/contacts',
  '/social/recordings',
  '/documents',
  '/documents/inbox',
  `/documents/${PAGE_ID}?type=page`,
  `/documents/${DECK_ID}?as=frank`, // alice has no access to the seeded deck; frank edits it
  '/pipelines',
  '/media',
];

// ── the library's type scale ────────────────────────────────────────────────
// Read from ui-components: Tailwind v4's default text steps (styles.css adds no
// --text-* overrides), the rail scale in src/components/shared/railType.tsx,
// Badge's count pill and the PageHeader / ScopeHeader title steps. Document
// prose (the page canvas, slides, markdown bodies) has its own scale in
// styles.css (.doc-page .ProseMirror h1/h2/h3/p) and is judged against that.
const CHROME_SCALE = {
  10: 'micro — Badge / tab count pill (text-[10px])',
  11: 'caps label — RAIL_GROUP_LABEL, section labels',
  12: 'text-xs — RAIL_ITEM_COUNT, RAIL_CAPTION, Button sm, Tabs sm',
  13: 'RAIL_ITEM_TEXT — rail items, crumbs, dense UI text',
  14: 'text-sm — body UI, Button md/lg, Tabs md',
  16: 'text-base',
  18: 'text-lg — ScopeHeader md title',
  20: 'text-xl — PageHeader md title, ScopeHeader lg title',
  24: 'text-2xl',
  28: 'PageHeader lg (directory) title',
  30: 'text-3xl',
  36: 'text-4xl',
  48: 'text-5xl',
};
const CONTENT_SCALE = {
  12: 'caption', 13: 'dense content', 14: 'small content', 15: 'slide/body small', 16: 'content body (.doc-page 16px)',
  17: 'paper body (17px)', 18: 'h3 (18px)', 20: 'text-xl', 22: 'h2 (22px)', 24: 'text-2xl', 28: 'display', 30: 'text-3xl',
  32: 'slide heading', 36: 'text-4xl', 40: 'h1 (40px)', 48: 'text-5xl',
};
// Regions whose text is the user's content, not the app's chrome.
const CONTENT_SELECTOR = [
  '.ProseMirror', '[contenteditable="true"]', '.doc-page', '[data-testid*="slide-canvas"]', '[data-slide]',
  '[data-testid*="slide-thumb"]', '[data-testid*="slide-stage"]', '.markdown-body', '[data-content-region]',
].join(',');

// ── in-page measurement ─────────────────────────────────────────────────────
function measureInPage(opts) {
  const { contentSelector } = opts;
  const round = (n) => Math.round(n * 10) / 10;
  const vw = window.innerWidth, vh = window.innerHeight;
  const visible = (el) => {
    const r = el.getBoundingClientRect();
    if (r.width < 1 || r.height < 1) return false;
    if (r.bottom <= 0 || r.right <= 0 || r.top >= vh || r.left >= vw) return false;
    if (el.checkVisibility && !el.checkVisibility({ opacityProperty: true, visibilityProperty: true })) return false;
    // Screen-reader-only text (1px clip) is not visible type.
    const cs = getComputedStyle(el);
    if (cs.clip === 'rect(0px, 0px, 0px, 0px)' || (cs.position === 'absolute' && r.width <= 1 && r.height <= 1)) return false;
    return true;
  };
  const sel = (el) => {
    const parts = [];
    let n = el;
    for (let depth = 0; n && n !== document.body && depth < 4; depth++, n = n.parentElement) {
      const tid = n.getAttribute('data-testid');
      let s = n.tagName.toLowerCase();
      if (tid) { parts.unshift(`${s}[data-testid="${tid}"]`); break; }
      const role = n.getAttribute('role');
      if (role) s += `[role=${role}]`;
      if (depth === 0) {
        const cls = (typeof n.className === 'string' ? n.className : '').split(/\s+/).filter((c) => c && !c.includes(':') && !c.startsWith('[')).slice(0, 2);
        if (cls.length) s += '.' + cls.join('.');
      }
      parts.unshift(s);
    }
    return parts.join(' > ');
  };
  const ownText = (el) => [...el.childNodes].filter((c) => c.nodeType === 3).map((c) => c.textContent).join('').replace(/\s+/g, ' ').trim();
  const isContent = (el) => !!el.closest(contentSelector);
  // Avatar initials scale with the avatar's diameter (Avatar: size × 0.38) —
  // iconography, not type: a round, square box holding 1–3 characters.
  const isAvatar = (el, t) => {
    if (t.length > 3) return false;
    const r = el.getBoundingClientRect();
    const cs = getComputedStyle(el);
    const round = parseFloat(cs.borderTopLeftRadius) >= r.width / 2 - 1 || cs.borderTopLeftRadius.endsWith('%');
    return round && Math.abs(r.width - r.height) <= 2 && r.width <= 128;
  };
  // What the eye reads as a control's size: the largest text it shows.
  const displayedSize = (el) => {
    let s = 0;
    for (const d of [el, ...el.querySelectorAll('*')]) {
      if (d.closest('svg')) continue;
      const t = ownText(d);
      if (!t || !/[\p{L}\p{N}]/u.test(t) || !visible(d) || isAvatar(d, t)) continue;
      s = Math.max(s, parseFloat(getComputedStyle(d).fontSize));
    }
    return s || null;
  };
  const inRail = (el) => !!el.closest('nav, aside, [role="navigation"], [role="tree"], [role="listbox"], [role="menu"], [role="tablist"], [data-testid*="rail"]');
  const typeOf = (cs) => ({
    size: round(parseFloat(cs.fontSize)),
    weight: cs.fontWeight,
    lineHeight: cs.lineHeight,
    transform: cs.textTransform,
    tracking: cs.letterSpacing,
  });
  const main = document.querySelector('main') || document.body;

  // Text elements.
  const texts = [];
  for (const el of document.body.querySelectorAll('*')) {
    if (['SCRIPT', 'STYLE', 'NOSCRIPT', 'svg', 'SVG', 'TEMPLATE'].includes(el.tagName)) continue;
    if (el.closest('svg')) continue;
    const t = ownText(el);
    if (!t) continue;
    if (!visible(el)) continue;
    const cs = getComputedStyle(el);
    // Pure emoji / symbol glyphs (reactions, avatar emoji) are iconography.
    const glyphOnly = !/[\p{L}\p{N}]/u.test(t) || isAvatar(el, t);
    texts.push({
      text: t.slice(0, 60), sel: sel(el), ...typeOf(cs),
      content: isContent(el), rail: inRail(el), glyphOnly,
      inMain: main.contains(el),
      top: round(el.getBoundingClientRect().top), left: round(el.getBoundingClientRect().left),
      tag: el.tagName.toLowerCase(), role: el.getAttribute('role'),
    });
  }
  // Inputs render text without text nodes.
  for (const el of document.body.querySelectorAll('input:not([type=checkbox]):not([type=radio]):not([type=range]):not([type=hidden]):not([type=file]), textarea, select')) {
    if (!visible(el)) continue;
    const cs = getComputedStyle(el);
    texts.push({ text: (el.value || el.placeholder || el.getAttribute('aria-label') || '').slice(0, 60), sel: sel(el), ...typeOf(cs), content: isContent(el), rail: inRail(el), glyphOnly: false, inMain: main.contains(el), top: 0, left: 0, tag: el.tagName.toLowerCase(), role: el.getAttribute('role'), input: true });
  }

  // Title: a visible h1 (main first), else the largest heading in main, else
  // the largest `*-title` element in main — never a rail's own heading.
  const outsideRails = (h) => !h.closest('nav, aside, [role="navigation"], [data-testid*="rail"]');
  const headings = (root) => [...root.querySelectorAll('h1, h2, h3, h4, h5, h6, [role="heading"]')].filter((h) => visible(h) && (h.textContent || '').trim() && !isContent(h) && outsideRails(h));
  const bySize = (a, b) => parseFloat(getComputedStyle(b).fontSize) - parseFloat(getComputedStyle(a).fontSize);
  let titleEl = headings(main).find((h) => h.tagName === 'H1' || h.getAttribute('aria-level') === '1')
    || headings(document.body).find((h) => h.tagName === 'H1' || h.getAttribute('aria-level') === '1');
  let titleHow = 'h1';
  if (!titleEl) { titleEl = headings(main).sort(bySize)[0] || null; titleHow = 'largest heading'; }
  if (!titleEl) {
    titleEl = [...main.querySelectorAll('[data-testid$="-title"], [data-testid*="-title-"]')].filter((h) => visible(h) && (h.textContent || '').trim() && !isContent(h) && outsideRails(h)).sort(bySize)[0] || null;
    titleHow = 'largest *-title (no heading role)';
  }
  const title = titleEl ? { text: (titleEl.textContent || '').trim().slice(0, 60), sel: sel(titleEl), ...typeOf(getComputedStyle(titleEl)), tag: titleEl.tagName.toLowerCase(), how: titleHow } : null;

  // Controls.
  const controls = [];
  const CONTROL = 'button, [role="button"], [role="tab"], a[class*="btn"], a[data-variant], input[type="button"], input[type="submit"]';
  for (const el of document.body.querySelectorAll(CONTROL)) {
    if (!visible(el)) continue;
    if (el.closest('svg')) continue;
    const cs = getComputedStyle(el);
    const r = el.getBoundingClientRect();
    const label = (el.innerText || el.value || '').replace(/\s+/g, ' ').trim();
    const shownSize = displayedSize(el);
    // Text clipped out of the viewport is not shown text.
    const hasText = /[\p{L}\p{N}]/u.test(label) && shownSize != null;
    const maxInner = shownSize ?? parseFloat(cs.fontSize);
    const bg = cs.backgroundColor;
    const filled = bg && !/rgba?\(0, 0, 0, 0\)|transparent/.test(bg);
    const bordered = parseFloat(cs.borderTopWidth) > 0 && !/rgba?\(0, 0, 0, 0\)|transparent/.test(cs.borderTopColor);
    controls.push({
      text: label.slice(0, 40), sel: sel(el), tag: el.tagName.toLowerCase(), role: el.getAttribute('role'),
      variant: el.getAttribute('data-variant'), size: el.getAttribute('data-size'), menu: el.getAttribute('aria-haspopup') === 'menu',
      fontSize: round(parseFloat(cs.fontSize)), maxInnerSize: round(maxInner), weight: cs.fontWeight,
      padding: [cs.paddingTop, cs.paddingRight, cs.paddingBottom, cs.paddingLeft].map((p) => round(parseFloat(p))),
      height: round(r.height), width: round(r.width),
      radius: cs.borderTopLeftRadius,
      shape: parseFloat(cs.borderTopLeftRadius) >= r.height / 2 - 1 ? 'pill' : 'box',
      kind: filled && bordered ? 'filled+bordered' : filled ? 'filled' : bordered ? 'bordered' : 'bare',
      hasText, content: isContent(el), rail: inRail(el),
      // A composer's mode switch is a control inside the composer, not a page's tab row.
      composerTab: el.getAttribute('role') === 'tab' && !!el.closest('[data-testid$="-modes"], [data-mode-control]'),
      wraps: r.height > parseFloat(cs.lineHeight || '0') * 1.8 + parseFloat(cs.paddingTop) + parseFloat(cs.paddingBottom),
    });
  }

  // Rails: tall, narrow navigation columns with several items.
  const railCands = [...document.querySelectorAll('nav, aside, [role="navigation"], [data-testid*="rail"], [data-testid*="sidebar"]')]
    .filter((el) => visible(el))
    .map((el) => ({ el, r: el.getBoundingClientRect() }))
    .filter(({ r }) => r.height >= vh * 0.4 && r.width >= 120 && r.width <= 440);
  // Keep the outermost candidate of any nested chain that shares the same box column.
  const rails = railCands.filter(({ el, r }) => !railCands.some((o) => o.el !== el && o.el.contains(el) && Math.abs(o.r.left - r.left) < 4 && Math.abs(o.r.width - r.width) < 8));
  const railInfo = rails.map(({ el, r }) => {
    const items = [...el.querySelectorAll('a, button, [role="treeitem"], [role="option"], [role="link"], [role="menuitem"]')]
      .filter((i) => visible(i) && /[\p{L}]/u.test(i.innerText || '') && i.getBoundingClientRect().height >= 20 && i.getBoundingClientRect().height <= 56);
    const sizes = {};
    for (const i of items) {
      // The item's label: its biggest own-text descendant (or itself).
      let s = 0;
      for (const d of [i, ...i.querySelectorAll('*')]) { if (ownText(d) && /[\p{L}]/u.test(ownText(d))) { s = Math.max(s, parseFloat(getComputedStyle(d).fontSize)); } }
      if (s) sizes[s] = (sizes[s] || 0) + 1;
    }
    const mode = Object.entries(sizes).sort((a, b) => b[1] - a[1])[0];
    return { sel: sel(el), left: round(r.left), right: round(r.right), top: round(r.top), bottom: round(r.bottom), itemCount: items.length, itemSizes: sizes, itemScale: mode ? Number(mode[0]) : null };
  }).filter((x) => x.itemCount >= 3);

  const bodyText = (document.body.innerText || '').trim();
  return {
    url: location.pathname + location.search,
    theme: document.documentElement.getAttribute('data-theme'),
    rendered: bodyText.length > 40 && !/Something went wrong|Unexpected Application Error/i.test(bodyText.slice(0, 400)),
    connected: !!document.querySelector('[data-testid="connected-indicator"]'),
    title, texts, controls, rails: railInfo,
  };
}

// ── judging ─────────────────────────────────────────────────────────────────
const TOL = 1; // px

function judge(page, m, combo) {
  const v = [];
  const add = (rule, key, detail, extra = {}) => v.push({ rule, key, detail, combo, ...extra });
  const titleSize = m.title?.size ?? null;

  // V1 — controls (and chrome text) larger than the title. A page with no
  // title at all cannot pass: nothing on it says what it is.
  if (titleSize == null) add('V1', 'no title', 'no page title (no h1, heading or *-title in the main column)');
  if (titleSize != null) {
    for (const c of m.controls) {
      if (c.content) continue;
      if (!c.hasText) continue; // icon-only: glyph size is iconography
      const s = c.maxInnerSize;
      if (s > titleSize + 0.05) add('V1', `control ${c.sel}`, `control "${c.text}" ${s}px > title ${titleSize}px`, { sel: c.sel, text: c.text });
    }
    for (const t of m.texts) {
      if (t.content || t.glyphOnly || t.input) continue;
      if (t.size > titleSize + 0.05) add('V1', `text ${t.sel}`, `text "${t.text}" ${t.size}px > title ${titleSize}px`, { sel: t.sel, text: t.text });
    }
  }

  // V2 — same variant+size, different padding/height.
  for (const [key, list] of Object.entries(groupButtons(m.controls))) {
    const hs = list.map((b) => b.height), px = list.map((b) => b.padding[1] + b.padding[3]), py = list.map((b) => b.padding[0] + b.padding[2]), fs = list.map((b) => b.fontSize);
    const spread = (a) => Math.max(...a) - Math.min(...a);
    const bad = [];
    if (spread(hs) > TOL) bad.push(`height ${uniq(hs).join('/')}px`);
    if (spread(px) > TOL) bad.push(`x-padding ${uniq(px).join('/')}px`);
    if (spread(py) > TOL) bad.push(`y-padding ${uniq(py).join('/')}px`);
    if (spread(fs) > 0.05) bad.push(`font-size ${uniq(fs).join('/')}px`);
    if (bad.length) {
      const members = list.map((b) => `"${b.text}" ${b.height}h p${b.padding.join('/')} ${b.fontSize}px ${b.sel}`);
      add('V2', `group ${key}`, `${key}: ${bad.join(', ')}`, { members });
    }
  }

  // V3 — off-scale sizes, one row per (size, region) with samples.
  const off = new Map();
  for (const t of m.texts) {
    if (t.glyphOnly) continue;
    const scale = t.content ? CONTENT_SCALE : CHROME_SCALE;
    if (scale[Math.round(t.size)] && Math.abs(t.size - Math.round(t.size)) <= 0.05) continue;
    const k = `${t.size}|${t.content ? 'content' : 'chrome'}`;
    if (!off.has(k)) off.set(k, []);
    off.get(k).push(t);
  }
  for (const [k, list] of off) {
    const [size, region] = k.split('|');
    const sels = uniqStr(list.map((t) => t.sel));
    add('V3', `size ${size} ${region}`, `${size}px ${region} ×${list.length}: ${list.slice(0, 4).map((t) => `"${t.text.slice(0, 24)}"`).join(', ')}`, { members: sels.slice(0, 6), size: Number(size) });
  }

  // V5 — rails side by side on different item scales.
  const rails = [...m.rails].sort((a, b) => a.left - b.left);
  for (let i = 0; i < rails.length; i++) {
    for (let j = i + 1; j < rails.length; j++) {
      const a = rails[i], b = rails[j];
      const adjacent = b.left - a.right < 32 && b.left >= a.right - 4;
      const overlapV = Math.min(a.bottom, b.bottom) - Math.max(a.top, b.top) > 100;
      if (adjacent && overlapV && a.itemScale && b.itemScale && a.itemScale !== b.itemScale) {
        add('V5', `rails ${a.sel} | ${b.sel}`, `${a.sel} items ${a.itemScale}px vs ${b.sel} items ${b.itemScale}px`);
      }
    }
  }
  return v;
}

function uniqStr(a) { return [...new Set(a)]; }
function uniq(a) { return [...new Set(a)].sort((x, y) => x - y); }

/** Buttons keyed by library variant/size, else by inferred kind for boxed text buttons outside rails. */
function groupButtons(controls) {
  const groups = {};
  for (const c of controls) {
    if (c.content || c.role === 'tab' || !c.hasText || c.wraps) continue;
    let key;
    if (c.size) {
      // The library Button: data-variant + data-size.
      if (c.variant === 'link') continue; // inline text by design
      key = `${c.variant ?? '?'}/${c.size}`;
    } else if (c.variant && c.menu) {
      // A DropdownMenu trigger: its variant, as drawn.
      key = `menu:${c.variant}/${c.kind}/${c.shape}`;
    } else {
      if (c.rail || c.kind === 'bare') continue; // rail rows and bare text buttons are not boxed buttons
      key = `~${c.kind}/${c.shape}/${c.maxInnerSize}px/${c.weight}`;
    }
    (groups[key] ??= []).push(c);
  }
  return groups;
}

// ── running ────────────────────────────────────────────────────────────────
function withAs(p, as = AS) {
  if (/[?&]as=/.test(p)) return p;
  return p + (p.includes('?') ? '&' : '?') + 'as=' + as;
}

async function gotoReady(page, url) {
  await page.goto(BASE + url, { waitUntil: 'domcontentloaded', timeout: 30000 });
  await page.waitForLoadState('networkidle', { timeout: 12000 }).catch(() => {});
  await page.waitForSelector('[data-testid="connected-indicator"]', { timeout: 15000 }).catch(() => {});
  // Render gate: real text on the page, not a spinner or an error boundary.
  await page.waitForFunction(() => (document.body.innerText || '').trim().length > 40 && !document.querySelector('[aria-busy="true"] main'), null, { timeout: 15000 }).catch(() => {});
  await page.waitForTimeout(1500);
}

async function setTheme(page, theme) {
  await page.evaluate((t) => {
    try { localStorage.setItem('wsg-theme', t); } catch { /* fine */ }
    document.documentElement.setAttribute('data-theme', t);
  }, theme);
  await page.waitForTimeout(250);
}

async function discover(browser) {
  const page = await browser.newPage({ viewport: { width: 1640, height: 960 } });
  const found = new Set();
  const collect = async (url) => {
    await gotoReady(page, withAs(url));
    const hrefs = await page.evaluate(() => [...document.querySelectorAll('a[data-testid^="topnav-link-"], nav a[href], [role="navigation"] a[href], [data-testid*="surface-nav"] a[href], [data-testid*="section-band"] a[href]')]
      .filter((a) => a.getBoundingClientRect().width > 0)
      .map((a) => a.getAttribute('href')));
    return hrefs.filter((h) => h && h.startsWith('/')).map((h) => {
      const u = new URL(h, 'http://x');
      u.searchParams.delete('as');
      return u.pathname + (u.search && u.search !== '?' ? u.search : '');
    }).filter((p) => !/[0-9a-f]{8}-[0-9a-f]{4}-/.test(p)); // item links, not routes
  };
  const roots = await collect('/');
  roots.forEach((r) => found.add(r));
  for (const r of [...found]) (await collect(r)).forEach((x) => found.add(x));
  await page.close();
  return [...found];
}

async function auditPath(browser, p) {
  const context = await browser.newContext({ viewport: VIEWPORTS[0] });
  const page = await context.newPage();
  // CDP: count gateway frames — zero frames on a live page is itself a finding.
  const cdp = await context.newCDPSession(page);
  await cdp.send('Network.enable');
  const socks = new Map();
  let gatewayFrames = 0;
  cdp.on('Network.webSocketCreated', (e) => socks.set(e.requestId, e.url));
  cdp.on('Network.webSocketFrameReceived', (e) => { if (/:18080/.test(socks.get(e.requestId) || '')) gatewayFrames++; });
  const errors = [];
  page.on('pageerror', (e) => errors.push(String(e.message).slice(0, 200)));
  const out = { path: p, url: withAs(p), combos: [], errors };
  try {
    await gotoReady(page, out.url);
    for (const theme of THEMES) {
      await setTheme(page, theme);
      for (const vp of VIEWPORTS) {
        await page.setViewportSize({ width: vp.width, height: vp.height });
        await page.waitForTimeout(400);
        const m = await page.evaluate(measureInPage, { contentSelector: CONTENT_SELECTOR });
        const combo = `${theme} ${vp.label}`;
        out.combos.push({ combo, theme, viewport: vp.label, m, violations: m.rendered ? judge(p, m, combo) : [] });
      }
    }
    out.finalUrl = page.url().replace(BASE, '');
  } catch (err) {
    out.failed = String(err?.message || err).slice(0, 300);
  }
  out.gatewayFrames = gatewayFrames;
  await context.close();
  return out;
}

// V4 is judged across pages.
function crossPage(results) {
  const v = [];
  for (const vp of VIEWPORTS.map((x) => x.label)) {
    const roles = { 'page title': new Map(), 'section label': new Map(), 'tab row': new Map(), h2: new Map() };
    const note = (role, size, p, sample) => {
      const m = roles[role];
      if (!m.has(size)) m.set(size, []);
      if (!m.get(size).some((x) => x.path === p)) m.get(size).push({ path: p, sample });
    };
    for (const r of results) {
      const c = r.combos.find((x) => x.viewport === vp && x.theme === THEMES[0]);
      if (!c || !c.m.rendered) continue;
      if (c.m.title) note('page title', c.m.title.size, r.path, c.m.title.text);
      for (const t of c.m.texts) {
        if (t.content || t.rail || !t.inMain) continue;
        if (t.transform === 'uppercase' && t.tracking !== 'normal' && t.size <= 13) note('section label', t.size, r.path, t.text);
        // The title is judged as the title; h2 here means a section heading.
        if (t.tag === 'h2' && !(c.m.title && t.sel === c.m.title.sel)) note('h2', t.size, r.path, t.text);
      }
      for (const b of c.m.controls) if (b.role === 'tab' && !b.content && !b.composerTab) note('tab row', b.maxInnerSize, r.path, b.text);
    }
    for (const [role, m] of Object.entries(roles)) {
      if (m.size > 1) {
        const parts = [...m.entries()].sort((a, b) => a[0] - b[0]).map(([s, ps]) => `${s}px on ${ps.map((x) => `${x.path} ("${x.sample}")`).join(', ')}`);
        v.push({ rule: 'V4', key: `${role} @${vp}`, detail: `${role} at ${m.size} sizes (${vp}): ${parts.join(' · ')}`, combo: `* ${vp}`, role, sizes: [...m.keys()] });
      }
    }
  }
  return v;
}

function applyAccepted(violations, accepted, p) {
  for (const v of violations) {
    const hit = accepted.find((a) => a.rule === v.rule && (!a.path || a.path === p || (a.pathPrefix && p?.startsWith(a.pathPrefix))) && new RegExp(a.match).test(`${v.key} ${v.detail}`));
    if (hit) v.accepted = hit.reason;
  }
}

function dedupe(combos) {
  const byKey = new Map();
  for (const c of combos) for (const v of c.violations) {
    const k = `${v.rule}|${v.key}`;
    if (!byKey.has(k)) byKey.set(k, { ...v, combos: [] });
    byKey.get(k).combos.push(c.combo);
  }
  return [...byKey.values()];
}

function sizeTable(combos) {
  const sizes = new Map();
  for (const c of combos) for (const t of c.m.texts) {
    if (t.glyphOnly) continue;
    const k = `${t.size}${t.content ? ' (content)' : ''}`;
    if (!sizes.has(k)) sizes.set(k, { size: t.size, content: t.content, count: 0, samples: [], weights: new Set() });
    const s = sizes.get(k);
    s.count++;
    s.weights.add(t.weight);
    if (s.samples.length < 3 && !s.samples.some((x) => x.text === t.text)) s.samples.push({ text: t.text, sel: t.sel });
  }
  return [...sizes.values()].sort((a, b) => a.size - b.size).map((s) => ({ ...s, weights: [...s.weights] }));
}

function md(report) {
  const L = [];
  L.push('# Type & control audit', '');
  L.push(`Generated ${report.generatedAt} against ${report.base} as \`${report.as}\` — ${report.viewports.join(', ')} × ${report.themes.join(', ')}.`);
  L.push(`Re-run: \`node scripts/dev/type-audit.mjs\` (from the repo root; Playwright from e2e/).`, '');
  L.push('## Summary', '');
  L.push('| rule | open | accepted |', '|---|---|---|');
  for (const r of ['V1', 'V2', 'V3', 'V4', 'V5']) L.push(`| ${r} | ${report.summary[r]?.open ?? 0} | ${report.summary[r]?.accepted ?? 0} |`);
  L.push('', 'V1 control/chrome text larger than the page title · V2 same variant+size, different padding/height · V3 off the type scale · V4 same heading role at different sizes across pages · V5 adjacent rails on different item scales.', '');
  L.push('## The type scale', '', 'Chrome (app UI):', '');
  for (const [s, why] of Object.entries(CHROME_SCALE)) L.push(`- **${s}px** — ${why}`);
  L.push('', 'Content (document canvas, slides, markdown — `' + CONTENT_SELECTOR + '`):', '');
  L.push(Object.entries(CONTENT_SCALE).map(([s, why]) => `${s}px ${why}`).join(' · '), '');
  L.push('Sources: ui-components `src/components/shared/railType.tsx`, `src/styles.css` (no `--text-*` overrides, so Tailwind v4 default steps; `.doc-page .ProseMirror` prose sizes), `Badge.tsx`, `PageHeader.tsx`, `ScopeHeader.tsx`, `Button.tsx`, `Tabs.tsx`.', '');
  if (report.crossPage.length) {
    L.push('## Across pages (V4)', '');
    for (const v of report.crossPage) L.push(`- ${v.accepted ? '(accepted) ' : ''}${v.detail}${v.accepted ? ` — _${v.accepted}_` : ''}`);
    L.push('');
  }
  for (const p of report.pages) {
    L.push(`## \`${p.path}\``, '');
    if (p.failed) { L.push(`**Failed:** ${p.failed}`, ''); continue; }
    const c0 = p.combos[0]?.m;
    L.push(`Landed on \`${p.finalUrl}\` · rendered: ${c0?.rendered} · connected: ${c0?.connected} · gateway frames: ${p.gatewayFrames}${p.errors.length ? ` · page errors: ${p.errors.length}` : ''}`, '');
    const titles = uniq(p.combos.map((c) => c.m.title?.size).filter((x) => x != null));
    if (!c0?.title && c0?.rendered) L.push('**No page title found** — V1 cannot be judged on this page.', '');
    L.push(`**Title:** ${c0?.title ? `"${c0.title.text}" — ${titles.join('/')}px/${c0.title.weight} (\`${c0.title.sel}\`, by ${c0.title.how})` : '_none found_'}`, '');
    L.push('**Font sizes in use** (all combos):', '');
    L.push('| size | where | count | weights | samples |', '|---|---|---|---|---|');
    for (const s of p.sizes) L.push(`| ${s.size}px | ${s.content ? 'content' : 'chrome'} | ${s.count} | ${s.weights.join(',')} | ${s.samples.map((x) => `"${x.text.replace(/\|/g, '\\|').slice(0, 30)}" \`${x.sel.replace(/\|/g, '\\|')}\``).join('<br>')} |`);
    L.push('');
    L.push('**Button groups** (1640x960 light):', '');
    const cBig = p.combos.find((c) => c.viewport === VIEWPORTS[VIEWPORTS.length - 1].label && c.theme === THEMES[0]) ?? p.combos[0];
    const groups = groupButtons(cBig?.m.controls ?? []);
    if (!Object.keys(groups).length) L.push('_none_');
    for (const [k, list] of Object.entries(groups).sort()) {
      const hs = uniq(list.map((b) => b.height)), pads = uniq(list.map((b) => b.padding.join('/')));
      L.push(`- \`${k}\` ×${list.length}: height ${hs.join('/')}px, padding ${pads.join(' | ')}, font ${uniq(list.map((b) => b.fontSize)).join('/')}px — ${list.slice(0, 5).map((b) => `"${b.text}"`).join(', ')}`);
    }
    L.push('');
    const open = p.violations.filter((v) => !v.accepted), acc = p.violations.filter((v) => v.accepted);
    L.push(`**Violations:** ${open.length} open, ${acc.length} accepted`, '');
    for (const v of [...open, ...acc]) {
      L.push(`- **${v.rule}**${v.accepted ? ' (accepted)' : ''} ${v.detail} — ${v.combos.length === 4 ? 'all combos' : v.combos.join(', ')}${v.accepted ? ` — _${v.accepted}_` : ''}`);
      if (v.members) for (const mm of v.members.slice(0, 8)) L.push(`  - ${mm}`);
    }
    L.push('');
  }
  return L.join('\n');
}

async function main() {
  await mkdir(OUT, { recursive: true });
  const acceptedFile = path.join(OUT, 'accepted.json');
  const accepted = existsSync(acceptedFile) ? JSON.parse(await readFile(acceptedFile, 'utf8')) : [];
  const browser = await chromium.launch();
  let paths = args.paths ? args.paths.split(',') : [...SEED_PATHS];
  if (DISCOVER) {
    const d = await discover(browser);
    for (const x of d) if (!paths.includes(x)) paths.push(x);
  }
  console.log(`type-audit: ${paths.length} paths × ${VIEWPORTS.length} viewports × ${THEMES.length} themes`);
  const pages = [];
  for (const p of paths) {
    const r = await auditPath(browser, p);
    r.violations = dedupe(r.combos);
    applyAccepted(r.violations, accepted, p);
    r.sizes = sizeTable(r.combos);
    const open = r.violations.filter((v) => !v.accepted);
    const by = (rule) => open.filter((v) => v.rule === rule).length;
    console.log(`  ${p.padEnd(58)} title ${r.combos[0]?.m.title?.size ?? '—'}px  V1 ${by('V1')} V2 ${by('V2')} V3 ${by('V3')} V5 ${by('V5')}${r.failed ? '  FAILED ' + r.failed : ''}${r.combos[0] && !r.combos[0].m.rendered ? '  NOT RENDERED' : ''}`);
    pages.push(r);
  }
  await browser.close();
  const cross = crossPage(pages);
  applyAccepted(cross, accepted, null);
  const summary = {};
  for (const v of [...pages.flatMap((p) => p.violations), ...cross]) {
    summary[v.rule] ??= { open: 0, accepted: 0 };
    summary[v.rule][v.accepted ? 'accepted' : 'open']++;
  }
  const report = {
    generatedAt: new Date().toISOString(), base: BASE, as: AS, viewports: VIEWPORTS.map((v) => v.label), themes: THEMES,
    scale: { chrome: CHROME_SCALE, content: CONTENT_SCALE, contentSelector: CONTENT_SELECTOR },
    summary, crossPage: cross,
    // Raw per-combo measurements are large; keep titles, rails and controls, drop per-text rows (the size table carries them).
    pages: pages.map((p) => ({ ...p, combos: p.combos.map((c) => ({ combo: c.combo, title: c.m.title, rendered: c.m.rendered, connected: c.m.connected, rails: c.m.rails, controls: c.m.controls.filter((x) => !x.content) })) })),
  };
  await writeFile(path.join(OUT, 'report.json'), JSON.stringify(report, null, 1));
  await writeFile(path.join(OUT, 'REPORT.md'), md({ ...report, pages: pages.map((p) => ({ ...p })) }));
  const openTotal = Object.values(summary).reduce((a, s) => a + s.open, 0);
  console.log(`type-audit: ${Object.entries(summary).map(([k, s]) => `${k} ${s.open}/${s.accepted}acc`).join('  ')} → ${path.relative(repo, OUT)}/REPORT.md`);
  process.exit(openTotal ? 1 : 0);
}

main().catch((e) => { console.error(e); process.exit(2); });
