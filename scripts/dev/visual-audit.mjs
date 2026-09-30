#!/usr/bin/env node
// Visual audit of the live frontend: screenshots + layout measurements for the
// surfaces the documents/chat work touches, so a reviewer (human or agent) can
// SEE the UI instead of trusting a report.
//
//   node scripts/dev/visual-audit.mjs --out <dir> [--run <name>] [--surfaces a,b]
//        [--themes light,dark] [--viewports 1640x960,1280x720] [--base http://localhost:15174]
//        [--work-doc <documentId>]   (the tracked item documents-work opens)
//
// Writes  <out>/visual-audit/<run>/<surface>-<theme>-<w>x<h>[-focused].png,
//         contact-sheet.png (every shot tiled + labelled), report.json, report.md.
// Uses frontend/'s Playwright (chromium, headless) — never the user's Chrome.
// Never presses Send / Run / Save: the composer is focused and typed into
// nowhere; mode switches happen through the mode control only.
//
// See .claude/commands/visual-audit.md for how to read the output.

import { createRequire } from 'node:module';
import { mkdir, writeFile, readFile } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const repo = path.resolve(here, '..', '..');
const frontendDir = path.join(repo, 'frontend');
const require = createRequire(path.join(frontendDir, 'package.json'));
const { chromium } = require('playwright');

// ── args ────────────────────────────────────────────────────────────────────
const args = parseArgs(process.argv.slice(2));
const BASE = args.base ?? process.env.PLAYWRIGHT_BASE_URL ?? 'http://localhost:15174';
const PLATFORM = args.platform ?? 'http://localhost:13001';
const GATEWAY = args.gateway ?? 'http://localhost:18080';
const RUN = args.run ?? new Date().toISOString().replace(/[:.]/g, '-').slice(0, 19);
const OUT_ROOT = args.out ?? path.join(os.tmpdir(), 'visual-audit');
const OUT = path.join(OUT_ROOT, 'visual-audit', RUN);
const THEMES = (args.themes ?? 'light,dark').split(',').filter(Boolean);
const VIEWPORTS = (args.viewports ?? '1640x960,1280x720').split(',').map((v) => {
  const [w, h] = v.split('x').map(Number);
  return { width: w, height: h };
});
const ONLY = args.surfaces ? new Set(args.surfaces.split(',')) : null;
const TOTAL_BUDGET_MS = Number(args.budget ?? 170_000);
const startedAt = Date.now();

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

// ── health ───────────────────────────────────────────────────────────────────
async function health(url) {
  try {
    const res = await fetch(url, { signal: AbortSignal.timeout(4000) });
    return res.status;
  } catch (err) {
    return `down (${err?.cause?.code ?? err?.name ?? 'error'})`;
  }
}

/** Dev token platform-api's local auth accepts (as seed-pipelines-scenario.mjs mints it). */
function devToken(sub, org = process.env.WORK_GRAPH_ORG || 'dev-org') {
  const first = sub.replace(/^dev-/, '');
  const payload = Buffer.from(JSON.stringify({
    sub, email: `${first}.local@local.dev`, given_name: first.charAt(0).toUpperCase() + first.slice(1), family_name: 'Local',
    org_id: org, 'custom:orgId': org, exp: 9999999999,
  })).toString('base64url');
  return `eyJhbGciOiJub25lIn0.${payload}.dev`;
}

// The run page opens as connor, so ask for connor's newest run: since Loop 29c
// (NFR #173) the list only holds runs the caller owns or may read, and an
// unsigned request sees none of connor's.
async function latestRun(pipelineId, as = 'dev-connor') {
  try {
    const res = await fetch(`${PLATFORM}/api/pipelines/${pipelineId}/runs?limit=20`, {
      headers: { Authorization: `Bearer ${devToken(as)}` }, signal: AbortSignal.timeout(6000),
    });
    if (!res.ok) return null;
    const body = await res.json();
    return body?.runs?.[0]?.runId ?? null;
  } catch {
    return null;
  }
}

// ── in-page measurement ─────────────────────────────────────────────────────
// Runs inside the page. `hooks` names the surface's dock / composer / toolbar /
// status-bar selectors; everything missing is reported as absent, not thrown.
function measureInPage(hooks) {
  const q = (sel) => (sel ? document.querySelector(sel) : null);
  const rect = (el) => {
    if (!el) return null;
    const r = el.getBoundingClientRect();
    return { left: r.left, top: r.top, right: r.right, bottom: r.bottom, width: r.width, height: r.height };
  };
  const round = (n) => Math.round(n * 10) / 10;
  const parseRgb = (s) => {
    const m = /rgba?\(([^)]+)\)/.exec(s || '');
    if (!m) return null;
    const p = m[1].split(/[,/\s]+/).filter(Boolean).map(Number);
    return { r: p[0], g: p[1], b: p[2], a: p.length > 3 ? p[3] : 1 };
  };
  // Effective background: walk up compositing every non-transparent layer.
  const effectiveBg = (el) => {
    const layers = [];
    for (let n = el; n; n = n.parentElement) {
      const c = parseRgb(getComputedStyle(n).backgroundColor);
      if (c && c.a > 0) layers.push(c);
    }
    let out = { r: 255, g: 255, b: 255 };
    for (let i = layers.length - 1; i >= 0; i--) {
      const c = layers[i];
      out = { r: c.r * c.a + out.r * (1 - c.a), g: c.g * c.a + out.g * (1 - c.a), b: c.b * c.a + out.b * (1 - c.a) };
    }
    return out;
  };
  const lum = ({ r, g, b }) => {
    const f = (v) => { v /= 255; return v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4; };
    return 0.2126 * f(r) + 0.7152 * f(g) + 0.0722 * f(b);
  };
  const hex = ({ r, g, b }) => '#' + [r, g, b].map((v) => Math.round(v).toString(16).padStart(2, '0')).join('');
  const contrast = (el) => {
    if (!el) return null;
    const fgRaw = parseRgb(getComputedStyle(el).color);
    const bg = effectiveBg(el);
    if (!fgRaw) return null;
    const fg = { r: fgRaw.r * fgRaw.a + bg.r * (1 - fgRaw.a), g: fgRaw.g * fgRaw.a + bg.g * (1 - fgRaw.a), b: fgRaw.b * fgRaw.a + bg.b * (1 - fgRaw.a) };
    const [l1, l2] = [lum(fg), lum(bg)];
    return { ratio: round((Math.max(l1, l2) + 0.05) / (Math.min(l1, l2) + 0.05)), fg: hex(fg), bg: hex(bg) };
  };
  const font = (el, pseudo) => {
    if (!el) return null;
    const cs = getComputedStyle(el, pseudo ?? null);
    return { size: parseFloat(cs.fontSize), weight: cs.fontWeight, text: pseudo ? cs.content : (el.textContent || '').trim().slice(0, 40) };
  };
  // The ProseMirror placeholder is a ::before on the empty first paragraph.
  const placeholderEl = (input) => (input ? input.querySelector('p.is-editor-empty, [data-placeholder]') : null);

  const dock = q(hooks.dock);
  const composer = q(hooks.composer) ?? dock;
  const toolbar = q(hooks.toolbar);
  const status = q(hooks.status);
  const input = q(hooks.input);
  const modeLabel = q(hooks.modeLabel);
  const send = q(hooks.send);
  const select = toolbar ? toolbar.querySelector('select') : null;
  // The toolbar's control text: its first button (B, undo, "New slide"). The
  // dock's text is judged against THIS, not the status bar, which is meta.
  const toolbarButton = toolbar ? toolbar.querySelector('button') : null;
  // Rows of controls: the toolbar's visible buttons and selects grouped by
  // their vertical centre — a new row starts where a centre sits 16px+ below
  // the last. Height alone misjudges a padded one-row card, and fixed buckets
  // split controls whose tops differ by a pixel.
  const toolbarRows = toolbar
    ? [...toolbar.querySelectorAll('button, select')]
        .map((el) => el.getBoundingClientRect())
        .filter((r) => r.width > 0 && r.height > 0)
        .map((r) => r.top + r.height / 2)
        .sort((x, y) => x - y)
        .reduce((acc, c) => { if (acc.last === null || c - acc.last >= 16) acc.rows += 1; acc.last = c; return acc; }, { rows: 0, last: null }).rows
    : 0;
  const ph = placeholderEl(input);

  // Ancestors whose overflow would cut the dock: any overflow != visible whose
  // box does not contain the dock's box.
  const clippers = [];
  if (dock) {
    const d = dock.getBoundingClientRect();
    for (let n = dock.parentElement; n && n !== document.body; n = n.parentElement) {
      const cs = getComputedStyle(n);
      const ov = [cs.overflow, cs.overflowX, cs.overflowY].join(' ');
      if (!/hidden|clip|auto|scroll/.test(ov)) continue;
      const r = n.getBoundingClientRect();
      const cut = d.left < r.left - 0.5 || d.right > r.right + 0.5 || d.top < r.top - 0.5 || d.bottom > r.bottom + 0.5;
      if (cut) clippers.push({ tag: n.tagName.toLowerCase(), testid: n.getAttribute('data-testid'), cls: (n.className || '').toString().slice(0, 80), overflow: ov, rect: rect(n) });
    }
  }

  // Canvases smaller than the box they sit in.
  const canvases = [...document.querySelectorAll('canvas')].map((c) => {
    const box = c.closest('section, [role="region"], [data-testid*="canvas"], figure') ?? c.parentElement;
    const cr = c.getBoundingClientRect();
    const br = box ? box.getBoundingClientRect() : cr;
    return { testid: c.getAttribute('data-testid') ?? c.parentElement?.getAttribute('data-testid') ?? null, canvas: rect(c), box: rect(box), dw: round(br.width - cr.width), dh: round(br.height - cr.height) };
  });

  return {
    url: location.href,
    alignTo: hooks.alignTo ?? 'status',
    theme: document.documentElement.getAttribute('data-theme'),
    scrollWidth: document.documentElement.scrollWidth,
    clientWidth: document.documentElement.clientWidth,
    bodyScrollHeight: document.body.scrollHeight,
    docScrollHeight: document.documentElement.scrollHeight,
    innerHeight: window.innerHeight,
    innerWidth: window.innerWidth,
    connected: !!document.querySelector('[data-testid="connected-indicator"]'),
    rects: { dock: rect(dock), composer: rect(composer), toolbar: rect(toolbar), status: rect(status), input: rect(input) },
    fonts: {
      placeholder: ph ? font(ph, '::before') : (input ? { ...font(input), text: '(no placeholder element)' } : null),
      modeLabel: font(modeLabel),
      primaryButton: font(send),
      statusBar: font(status),
      toolbarSelect: font(select),
      toolbarControl: font(toolbarButton),
    },
    contrast: { modeLabel: contrast(modeLabel), placeholder: ph ? contrast(ph) : null, primaryButton: contrast(send), statusBar: contrast(status) },
    textRects: { modeLabel: rect(modeLabel), placeholder: rect(ph), primaryButton: rect(send) },
    toolbarRows,
    primaryButtonDisabled: !!(send && (send.disabled || send.getAttribute('aria-disabled') === 'true')),
    clippers,
    canvases,
    found: { dock: !!dock, composer: !!composer, toolbar: !!toolbar, status: !!status, input: !!input, modeLabel: !!modeLabel, send: !!send, select: !!select, placeholder: !!ph },
  };
}

// ── checks: turn a measurement into PASS/FAIL rows ──────────────────────────
function checks(m, isEditor, opts = {}) {
  const rows = [];
  const add = (name, status, value, detail) => rows.push({ name, status, value, detail });
  const r1 = (n) => (n == null ? null : Math.round(n * 10) / 10);

  add('horizontal-overflow', m.scrollWidth > m.clientWidth ? 'FAIL' : 'PASS', `${m.scrollWidth} vs ${m.clientWidth}`, 'documentElement.scrollWidth vs clientWidth');
  const scrolls = m.docScrollHeight > m.innerHeight + 1;
  add('page-scroll', scrolls ? (opts.allowPageScroll ? 'INFO' : 'FAIL') : 'PASS', `${m.docScrollHeight} vs ${m.innerHeight}`, opts.allowPageScroll ? 'documentElement.scrollHeight vs innerHeight (this page is allowed to scroll)' : 'documentElement.scrollHeight vs innerHeight (app shells should not scroll the page)');
  add('connected-pill', m.connected ? 'PASS' : 'FAIL', m.connected ? 'present' : 'absent', 'the "Connected" pill');

  const { dock, composer, toolbar, status } = m.rects;
  if (isEditor) {
    if (!dock) add('dock-present', 'FAIL', 'absent', 'composer dock not found');
    else {
      const preferToolbar = m.alignTo === 'toolbar';
      const ref = preferToolbar ? (toolbar ?? status) : (status ?? toolbar);
      const refName = ref === status ? 'status-bar' : (ref === toolbar ? 'toolbar' : null);
      if (ref) {
        const dl = r1(composer.left - ref.left);
        const dr = r1(composer.right - ref.right);
        add('dock-aligned-with-' + refName, Math.abs(dl) <= 2 && Math.abs(dr) <= 2 ? 'PASS' : 'FAIL', `left ${dl >= 0 ? '+' : ''}${dl}px, right ${dr >= 0 ? '+' : ''}${dr}px`, `composer edges vs ${refName} edges (|Δ| ≤ 2px)`);
      } else add('dock-aligned', 'SKIP', 'no toolbar/status-bar found', '');
      const bottomGap = r1(m.innerHeight - dock.bottom);
      add('dock-bottom', bottomGap >= 0 && dock.top >= 0 ? 'PASS' : 'FAIL', `${bottomGap}px above window bottom (dock ${r1(dock.top)}→${r1(dock.bottom)}, window ${m.innerHeight})`, 'dock fully inside the viewport');
      add('dock-clipped', m.clippers.length ? 'FAIL' : 'PASS', m.clippers.length ? m.clippers.map((c) => `${c.tag}${c.testid ? `[${c.testid}]` : ''} overflow:${c.overflow.split(' ')[0]}`).join('; ') : 'no clipping ancestor', 'ancestors with overflow that cut the dock box');
      if (status && dock && !preferToolbar) {
        const gap = r1(dock.top - status.bottom);
        add('dock-status-gap', gap >= -1 ? 'PASS' : 'FAIL', `${gap}px between status-bar bottom and dock top`, 'negative means they overlap');
      }
    }
    const f = m.fonts;
    const sizes = Object.entries(f).filter(([, v]) => v).map(([k, v]) => `${k} ${v.size}px/${v.weight}`);
    add('dock-fonts', 'INFO', sizes.join(', ') || 'none found', 'font-size/weight of dock placeholder, mode label, primary button, status-bar text, toolbar select');
    // The dock's text is UI text on the editor's chrome scale: the composer
    // input and its primary button are the library's default (14px), the
    // editor toolbars use compact `size="sm"` controls (12px). One step of
    // the type scale between them is the design; more is a mismatch. The
    // status bar is meta (12px by design) and is reported, not judged.
    const ctl = f.toolbarControl ?? f.toolbarSelect;
    if (ctl) {
      const dockSizes = ['placeholder', 'modeLabel', 'primaryButton'].filter((k) => f[k]).map((k) => `${k} ${f[k].size}px`);
      const off = ['placeholder', 'modeLabel', 'primaryButton'].filter((k) => f[k] && Math.abs(f[k].size - ctl.size) > 2).map((k) => `${k} ${f[k].size}px`);
      add('dock-text-matches-toolbar-size', off.length ? 'FAIL' : 'PASS', `${off.length ? off.join(', ') + ' vs' : dockSizes.join(', ') + ' vs'} toolbar control ${ctl.size}px`, 'dock text within one type-scale step (2px) of the toolbar control text');
    }
    const meta = [['statusBar', f.statusBar], ['toolbarSelect', f.toolbarSelect]].filter(([, v]) => v).map(([k, v]) => `${k} ${v.size}px/${v.weight}`);
    if (meta.length) add('meta-sizes', 'INFO', meta.join(', '), 'meta text — the status bar and toolbar selects are smaller by design');
    // One row of controls. The page editor's toolbar took three at 1280px.
    // Counted from the controls' tops, not the height: the Folders mockup's
    // toolbar is a padded 52px card holding a single row.
    if (toolbar) add('toolbar-single-row', m.toolbarRows <= 1 ? 'PASS' : 'FAIL', `${m.toolbarRows} row(s), ${r1(toolbar.height)}px tall (${r1(toolbar.width)}px wide)`, 'the editor toolbar holds one row of controls');
    // Contrast is judged on the PIXELS of the screenshot (the composer paints a
    // gradient backdrop in Agent mode that computed styles cannot see); the
    // computed-style ratio rides along for reference.
    for (const k of ['modeLabel', 'placeholder', 'primaryButton']) {
      const c = m.contrast[k];
      const px = m.pixelContrast?.[k];
      if (!c && !px) continue;
      // A flat sample (one colour) means nothing is painted at that rect —
      // the DM composer keeps its placeholder element but does not draw it
      // while idle — so the computed ratio stands in, as INFO.
      const flat = px && px.ratio <= 1.05;
      const disabled = k === 'primaryButton' && m.primaryButtonDisabled;
      // A disabled primary button is painted dimmed (WCAG exempts that
      // state), but its computed colours are the ENABLED paint — the fill
      // and ink it will have the moment there is a draft. Those are judged.
      // The pixels of the dimmed state ride along for the record.
      const ratio = disabled ? (c?.ratio ?? null) : (px && !flat ? px.ratio : c?.ratio ?? px.ratio);
      const status = ratio == null || (flat && !disabled) ? 'INFO' : (ratio >= 4.5 ? 'PASS' : 'FAIL');
      const detail = disabled ? 'button is disabled in the shot; judged on its computed ENABLED colours (WCAG AA ≥ 4.5:1) — the dimmed pixels are for the record'
        : flat ? 'nothing painted at the element rect (flat pixel sample); computed-style ratio shown'
          : 'WCAG AA normal text ≥ 4.5:1, from screenshot pixels';
      const value = disabled
        ? `${ratio ?? '?'}:1 computed ${c?.fg ?? '?'} on ${c?.bg ?? '?'}${px ? ` (dimmed pixels ${px.ratio}:1 ${px.fg} on ${px.bg})` : ''}`
        : `${ratio}:1 ${px && !flat ? `pixels ${px.fg} on ${px.bg}` : ''}${c ? ` (computed ${c.ratio}:1 ${c.fg} on ${c.bg})` : ''}`;
      add(`contrast-${k}`, status, value, detail);
    }
  }
  const small = m.canvases.filter((c) => c.dw > 4 || c.dh > 4);
  if (m.canvases.length) add('canvas-fills-section', small.length ? 'FAIL' : 'PASS', small.length ? small.map((c) => `${c.testid ?? 'canvas'} ${Math.round(c.canvas.width)}×${Math.round(c.canvas.height)} in ${Math.round(c.box.width)}×${Math.round(c.box.height)}`).join('; ') : `${m.canvases.length} canvas(es) fill their box`, 'canvas rect vs its section');
  return rows;
}

// ── surfaces ─────────────────────────────────────────────────────────────────
const PAGE_HOOKS = {
  dock: '[data-testid="page-composer-dock"]', composer: '[data-testid="page-composer"]', input: '[data-testid="page-composer-input"]',
  modeLabel: '[data-testid="page-composer-mode-label"]', send: '[data-testid="page-composer-send"]',
  toolbar: '[data-testid="document-toolbar"]', status: '[data-testid="canvas-document-status-bar"]',
};
// The presentation editor has no status bar: the dock lines up with the slide
// toolbar, and the save status ("Saved") is its status text.
const PRES_HOOKS = {
  dock: '[data-testid="presentation-composer-dock"]', composer: '[data-testid="presentation-composer"]', input: '[data-testid="presentation-composer-input"]',
  modeLabel: '[data-testid="presentation-composer-mode-label"]', send: '[data-testid="presentation-composer-send"]',
  toolbar: '[data-testid="presentation-editor-toolbar"]', status: '[data-testid="document-save-status"]', alignTo: 'toolbar',
};
// The DM composer is ContextComposer (conversation): idle it is one row with
// the mode pill; focused it is the `Agent ⌄` card, whose label is the menu's.
// The dock is the composite's region (`composer`), the composer inside it
// keeps the old `rich-chat-surface` ids.
const DM_HOOKS = {
  dock: '[data-testid="composer"]', composer: '[data-testid="rich-chat-surface"]', input: '[data-testid="rich-chat-surface-input"]',
  modeLabel: '[data-testid="rich-chat-surface-mode-label"], [data-testid="rich-chat-surface-mode-pill"]', send: '[data-testid="rich-chat-surface-send"]', toolbar: null, status: null,
};

const PIPELINES_HOOKS = {
  dock: '[data-testid="pipelines-composer-dock"]', composer: '[data-testid="pipelines-composer"]', input: '[data-testid="pipelines-composer-input"]',
  modeLabel: '[data-testid="pipelines-composer-modes"] [role="tab"][aria-selected="true"], [data-testid="pipelines-composer-mode-pill"]', send: '[data-testid="pipelines-composer-send"]', toolbar: null, status: null,
};
const EXPLORER_READY = '[data-testid="explorer-folders"], [data-testid="explorer-documents"], [data-testid="explorer-work-list"]';
// The tracked work item the documents-work surface opens: an id, or else the
// seeded item found by title in the Folders tree (seed-work-scope.mjs files
// it under "Observability"; the gateway mints document ids, so none is fixed).
const WORK_DOC = args['work-doc'] ?? process.env.VISUAL_AUDIT_WORK_DOC ?? null;
const WORK_DOC_TITLE = 'Decommission legacy StatsD bridge';
/** An init script pinning the explorer rail's group-by before the app reads it. */
function railGroupBy(view) {
  return { script: (v) => { try { localStorage.setItem('documents:rail:groupBy', v); } catch { /* the default then */ } }, arg: view };
}
function surfaces(ctx) {
  // The LOCAL day, as seed-active-now-scenario.mjs names it — after 8pm in
  // New York the UTC date is already tomorrow and no seeded doc matches.
  const today = new Intl.DateTimeFormat('en-CA').format(new Date());
  return [
    // The rail groups by Folders (the default), Types or Status
    // (`documents:rail:groupBy`); each view renders its own tree.
    { id: 'documents-list', url: '/documents?as=connor', ready: EXPLORER_READY, hooks: {}, editor: false },
    // The Folders mockup (docs/design/documents-folders): today's seeded
    // Release plan open in the page editor, the explorer on Folders.
    {
      id: 'documents-folders', editor: true, hooks: PAGE_HOOKS, focus: PAGE_HOOKS.input,
      // The Release plan filed under Sprint planning / Release assets
      // (seed-documents-folders.mjs); today's scenario id only when the tree
      // has none — a day's fresh scenario record has no page body yet.
      url: async (page) => {
        await gotoReady(page, '/documents?as=connor', '[data-testid="explorer-folders"]');
        await page.waitForTimeout(800);
        const id = await page.evaluate(() => {
          const hit = [...document.querySelectorAll('[data-testid^="explorer-folders-row-"][data-node-id]')]
            .find((el) => !el.getAttribute('data-testid').includes('folder:') && (el.textContent || '').trim().startsWith('Release plan'));
          return hit ? hit.getAttribute('data-testid').replace('explorer-folders-row-', '') : null;
        });
        return `/documents/${id ?? `active-now-${today}-release-plan`}?as=connor`;
      },
      ready: '[data-testid="explorer-folders"]',
      init: railGroupBy('folders'),
      // The page editor has no status bar since ui-components 2.385.10
      // (391b9fc4); the docked composer is what says the editor mounted.
      prepare: async (page) => { await page.waitForSelector(PAGE_HOOKS.dock, { timeout: 15000 }); },
    },
    // The Work mockup (docs/design/documents-detail): the explorer grouped by
    // Status with the scope header, a tracked item on its Brief tab, and the
    // Run draft pane open. `scripts/seed-work-scope.mjs` seeds the scope.
    {
      id: 'documents-work', editor: false, hooks: {},
      url: async (page) => {
        if (WORK_DOC) return `/documents/${WORK_DOC}?as=connor`;
        await gotoReady(page, '/documents?as=connor', '[data-testid="explorer-folders"]');
        await page.waitForTimeout(800);
        const id = await page.evaluate((title) => {
          const hit = [...document.querySelectorAll('[data-testid^="explorer-folders-row-"][data-node-id]')]
            .find((el) => (el.textContent || '').trim().startsWith(title));
          return hit ? hit.getAttribute('data-testid').replace('explorer-folders-row-', '') : null;
        }, WORK_DOC_TITLE);
        if (!id) throw new Error(`no "${WORK_DOC_TITLE}" in the Folders tree — run scripts/seed-work-scope.mjs`);
        return `/documents/${id}?as=connor`;
      },
      ready: '[data-testid="explorer-work-list"]',
      init: railGroupBy('status'),
      prepare: async (page) => {
        await page.locator('[data-testid="document-context-column-panel-run-draft"]').first().click({ timeout: 8000 });
        await page.waitForSelector('[data-testid="run-draft-status"]', { timeout: 10000 });
        return { runDraft: await page.locator('[data-testid="run-draft-status"]').first().textContent() };
      },
    },
    {
      id: 'page-editor', editor: true, hooks: PAGE_HOOKS, ready: PAGE_HOOKS.dock, focus: PAGE_HOOKS.input,
      url: async (page) => `/documents/${await ctx.findDoc(page, { title: 'Audit Renderers', kind: 'page' })}?as=connor`,
    },
    {
      // Opens as connor; when connor only gets the reading view (no edit
      // offer on this deck) it falls back to frank, and says so in `prepared`.
      id: 'presentation-editor', editor: true, hooks: PRES_HOOKS, ready: '[data-testid="presentation-composer-dock"]', focus: PRES_HOOKS.input,
      url: async (page, out) => {
        const deck = '/documents/beeca980-0155-4fdf-99ec-618dbf26c337';
        // Probe connor's access in a throwaway tab: reusing one tab across
        // identities left the editor unmounted often enough to matter.
        const probe = await page.context().browser().newPage({ viewport: VIEWPORTS[0] });
        let as = 'connor';
        try {
          // `^=`: a reader without access gets `presentation-document-no-access`.
          await gotoReady(probe, `${deck}?as=connor`, '[data-testid^="presentation-document"], [data-testid="presentation-composer-dock"]');
          const editable = await probe.locator('[data-testid="presentation-composer-dock"]').count();
          if (!editable) { as = 'frank'; out.prepared = { as, reason: 'connor has only the reading view of this deck' }; }
        } finally { await probe.close(); }
        return `${deck}?as=${as}`;
      },
    },
    {
      id: 'diagram-editor', editor: true, hooks: PAGE_HOOKS, ready: '[data-testid="page-composer-dock"], [data-testid="diagram-toggle-capture"]', focus: PAGE_HOOKS.input,
      url: async (page) => `/documents/${await ctx.findDoc(page, { kind: 'Diagram' })}?as=connor`,
    },
    { id: 'dm-chat', url: '/social/chat/dm/dev-frank?as=connor', ready: DM_HOOKS.input, hooks: DM_HOOKS, editor: true, focus: DM_HOOKS.input },
    {
      id: 'dm-agent', url: '/social/chat/dm/dev-frank?as=connor', ready: DM_HOOKS.input, hooks: DM_HOOKS, editor: true, focus: DM_HOOKS.input,
      prepare: async (page) => ctx.switchMode(page, 'rich-chat-surface', 'agent'),
    },
    {
      id: 'active-now-split', editor: false, hooks: {},
      url: `/social/chat/c/general?as=frank&panel=work-graph%3Adev-connor&panel.day=${today}&panel.timezone=America%2FNew_York`,
      ready: '[data-work-node]',
      prepare: async (page) => {
        await page.locator('[data-work-node]').first().click({ timeout: 8000 });
        await page.waitForSelector('[data-testid="work-node-pane"]', { timeout: 10000 }).catch(() => {});
      },
    },
    { id: 'social-activity', url: '/social/chat?as=connor', ready: '[aria-label="Activity"], [data-testid="work-activity-header"]', hooks: {}, editor: false },
    // The Pipelines directory (docs/design/pipelines-page): the grouped list
    // with the seeded rollups (scripts/seed-pipelines-scenario.mjs), and the
    // docked agent composer focused. The mockup docks the composer and scrolls
    // the list, so `page-scroll` is judged here.
    { id: 'pipelines-list', url: '/pipelines?as=connor', ready: '[data-testid="pipelines-list-groups"]', hooks: {}, editor: false },
    { id: 'pipelines-composer', url: '/pipelines?as=connor', ready: '[data-testid="pipelines-list-groups"]', hooks: PIPELINES_HOOKS, editor: true, focus: PIPELINES_HOOKS.input },
    {
      id: 'pipeline-run', editor: false, hooks: {}, ready: 'main', allowPageScroll: true,
      url: async () => {
        const runId = await latestRun('deck-revise');
        if (!runId) throw new Error('no deck-revise run from platform-api');
        return `/pipelines/deck-revise/runs/${runId}?as=connor`;
      },
    },
  ];
}

// ── driver ───────────────────────────────────────────────────────────────────
async function main() {
  await mkdir(OUT, { recursive: true });
  const report = {
    run: RUN, base: BASE, out: OUT, startedAt: new Date(startedAt).toISOString(),
    health: { gateway: await health(`${GATEWAY}/health`), platformApi: await health(`${PLATFORM}/health`), devServer: await health(BASE) },
    surfaces: [], shots: [],
  };
  console.log(`[visual-audit] run=${RUN} out=${OUT}`);
  console.log(`[visual-audit] health gateway=${report.health.gateway} platform-api=${report.health.platformApi} dev=${report.health.devServer}`);

  const browser = await chromium.launch();
  const docCache = new Map();
  const ctx = {
    // Documents are listed over the socket, so the id comes from the list page:
    // rows are `explorer-documents-row-<uuid>` (row controls carry data-node-id)
    // under an `explorer-documents-group-type:<kind>` group.
    async findDoc(page, want) {
      const key = JSON.stringify(want);
      if (docCache.has(key)) return docCache.get(key);
      // Kind groups live in the Types view; pin it for this lookup only.
      await gotoReady(page, '/documents?as=connor', EXPLORER_READY);
      await page.evaluate(() => { try { localStorage.setItem('documents:rail:groupBy', 'types'); } catch { /* fine */ } });
      await gotoReady(page, '/documents?as=connor', '[data-testid="explorer-documents"]');
      await page.evaluate(() => { try { localStorage.removeItem('documents:rail:groupBy'); } catch { /* fine */ } });
      await page.waitForTimeout(600);
      const id = await page.evaluate(({ title, kind }) => {
        const rows = () => [...document.querySelectorAll('[data-testid^="explorer-documents-row-"][data-node-id]')];
        const idOf = (el) => el.getAttribute('data-testid').replace('explorer-documents-row-', '');
        const docRows = () => rows().filter((el) => !idOf(el).startsWith('type:'));
        if (title) {
          const hit = docRows().find((el) => (el.textContent || '').trim().startsWith(title));
          if (hit) return idOf(hit);
        }
        return null;
      }, want);
      let found = id;
      if (!found && want.kind) {
        // Expand the kind's group and take its first document.
        const group = page.locator(`[data-testid="explorer-documents-group-type:${want.kind}-header"]`).first();
        if (await group.count()) {
          const before = await page.evaluate(() => [...document.querySelectorAll('[data-testid^="explorer-documents-row-"][data-node-id]')].map((e) => e.getAttribute('data-testid')));
          // The group heading is the disclosure; open it unless it already is.
          if ((await group.getAttribute('aria-expanded')) !== 'true') await group.click();
          await page.waitForTimeout(700);
          found = await page.evaluate((prev) => {
            const now = [...document.querySelectorAll('[data-testid^="explorer-documents-row-"][data-node-id]')].map((e) => e.getAttribute('data-testid'));
            const fresh = now.filter((t) => !prev.includes(t) && !t.includes('row-type:'));
            return (fresh[0] ?? now.find((t) => !t.includes('row-type:')) ?? '').replace('explorer-documents-row-', '') || null;
          }, before);
        }
      }
      if (!found) throw new Error(`no document matching ${key}`);
      docCache.set(key, found);
      return found;
    },
    // Switch the composer's mode without sending: the mode control's button,
    // else ⌥2 with focus inside the composer (bound on the composer root).
    async switchMode(page, testId, mode) {
      const idx = { chat: 1, agent: 2, terminal: 3 }[mode];
      const name = mode[0].toUpperCase() + mode.slice(1);
      await page.locator(`[data-testid="${testId}-input"]`).click();
      await page.waitForTimeout(250);
      let via = null;
      const compact = page.locator(`[data-testid="${testId}-mode-${mode}"]`).first();
      const tab = page.locator(`[data-testid="${testId}-modes"] [role="tab"], [data-testid="${testId}"] [aria-label="Composer mode"] button`, { hasText: name }).first();
      if (await compact.count()) { await compact.click(); via = 'compact button'; }
      else if (await tab.count()) { await tab.click(); via = 'mode tab'; }
      else { await page.keyboard.press(`Alt+${idx}`); via = `Alt+${idx}`; }
      await page.waitForTimeout(400);
      const placeholder = await page.evaluate((id) => document.querySelector(`[data-testid="${id}-input"] [data-placeholder]`)?.getAttribute('data-placeholder') ?? null, testId);
      return { mode, via, placeholder };
    },
  };

  const list = surfaces(ctx).filter((s) => !ONLY || ONLY.has(s.id));
  for (const s of list) {
    if (Date.now() - startedAt > TOTAL_BUDGET_MS) {
      report.surfaces.push({ id: s.id, error: 'skipped: time budget exhausted' });
      console.log(`[visual-audit] ${s.id}: skipped (budget)`);
      continue;
    }
    let result;
    for (let attempt = 0; attempt < 2; attempt++) {
      try {
        result = await auditSurface(browser, s, report);
        break;
      } catch (err) {
        result = { id: s.id, error: String(err?.message ?? err).split('\n')[0], attempt };
        console.log(`[visual-audit] ${s.id}: attempt ${attempt + 1} failed — ${result.error}`);
      }
    }
    report.surfaces.push(result);
  }
  await browser.close();

  report.durationMs = Date.now() - startedAt;
  // Contact sheet: every shot tiled, so one image tells the story.
  const sheet = path.join(OUT, 'contact-sheet.png');
  try {
    await contactSheet(report.shots, sheet);
    report.contactSheet = sheet;
  } catch (err) {
    report.contactSheetError = String(err?.message ?? err);
  }
  await writeFile(path.join(OUT, 'report.json'), JSON.stringify(report, null, 2));
  await writeFile(path.join(OUT, 'report.md'), renderMd(report));
  const fails = report.surfaces.flatMap((s) => (s.measurements ?? []).flatMap((m) => m.checks.filter((c) => c.status === 'FAIL').map((c) => `${s.id} ${m.theme} ${m.viewport}: ${c.name} ${c.value}`)));
  console.log(`[visual-audit] done in ${Math.round(report.durationMs / 1000)}s — ${fails.length} FAIL, ${report.surfaces.filter((s) => s.error).length} surface error(s)`);
  console.log(`[visual-audit] ${sheet}`);
  console.log(`[visual-audit] ${path.join(OUT, 'report.md')}`);
}

async function gotoReady(page, url, ready) {
  await page.goto(BASE + url, { waitUntil: 'domcontentloaded', timeout: 30000 });
  await page.waitForLoadState('networkidle', { timeout: 15000 }).catch(() => {});
  await page.waitForSelector('[data-testid="connected-indicator"]', { timeout: 20000 }).catch(() => {});
  if (ready) await page.waitForSelector(ready, { timeout: 20000 });
}

async function setTheme(page, theme) {
  await page.evaluate((t) => {
    try { localStorage.setItem('wsg-theme', t); } catch { /* fine */ }
    document.documentElement.setAttribute('data-theme', t);
  }, theme);
  await page.waitForTimeout(350);
  const got = await page.evaluate(() => document.documentElement.getAttribute('data-theme'));
  if (got !== theme) throw new Error(`theme did not land: wanted ${theme}, html has ${got}`);
}

async function auditSurface(browser, s, report) {
  const page = await browser.newPage({ viewport: VIEWPORTS[0] });
  const consoleErrors = [];
  page.on('console', (m) => { if (m.type() === 'error') consoleErrors.push(m.text().slice(0, 200)); });
  page.on('pageerror', (e) => consoleErrors.push(`pageerror: ${String(e.message).slice(0, 200)}`));
  const out = { id: s.id, url: null, measurements: [], shots: [], consoleErrors };
  try {
    const url = typeof s.url === 'function' ? await s.url(page, out) : s.url;
    out.url = url;
    if (s.init) await page.addInitScript(s.init.script, s.init.arg);
    await gotoReady(page, url, s.ready);
    await page.waitForTimeout(800);
    if (s.prepare) out.prepared = await s.prepare(page);
    for (const theme of THEMES) {
      await setTheme(page, theme);
      for (const vp of VIEWPORTS) {
        await page.setViewportSize(vp);
        await page.waitForTimeout(450);
        const label = `${s.id}-${theme}-${vp.width}x${vp.height}`;
        const file = path.join(OUT, `${label}.png`);
        await page.screenshot({ path: file, fullPage: false });
        const m = await page.evaluate(measureInPage, s.hooks);
        if (s.editor) m.pixelContrast = await pixelContrast(page, m.textRects);
        const rows = checks(m, s.editor, { allowPageScroll: !!s.allowPageScroll });
        const noise = /WebSocket|Failed to fetch|NetworkError|net::ERR|429|Cognito|UserPoolId/i;
        const real = consoleErrors.filter((e) => !noise.test(e));
        rows.push({ name: 'console-errors', status: real.length ? 'FAIL' : 'PASS', value: `${real.length} (+${consoleErrors.length - real.length} network noise)`, detail: real.slice(0, 3).join(' | ') });
        out.measurements.push({ theme, viewport: `${vp.width}x${vp.height}`, shot: file, checks: rows, raw: m });
        out.shots.push(file);
        report.shots.push({ label, file });
        if (s.focus) {
          const input = page.locator(s.focus).first();
          if (await input.count()) {
            await input.click({ timeout: 5000 }).catch(() => {});
            await page.waitForTimeout(300);
            const ffile = path.join(OUT, `${label}-focused.png`);
            await page.screenshot({ path: ffile, fullPage: false });
            out.shots.push(ffile);
            report.shots.push({ label: `${label}-focused`, file: ffile });
            await page.keyboard.press('Escape').catch(() => {});
          }
        }
      }
    }
    console.log(`[visual-audit] ${s.id}: ${out.measurements.length} measurement(s), ${out.shots.length} shot(s), ${out.measurements.flatMap((m) => m.checks).filter((c) => c.status === 'FAIL').length} FAIL`);
  } finally {
    await page.close();
  }
  return out;
}

// Contrast from what is painted: clip-screenshot each text element, decode it
// in the page's own canvas, take the dominant colour as background and the
// colour furthest from it (with ≥ 1% of the pixels) as the text.
async function pixelContrast(page, rects) {
  const out = {};
  for (const [k, r] of Object.entries(rects ?? {})) {
    if (!r || r.width < 2 || r.height < 2) continue;
    try {
      const buf = await page.screenshot({ clip: { x: Math.max(0, r.left), y: Math.max(0, r.top), width: Math.max(2, r.width), height: Math.max(2, r.height) }, fullPage: false });
      out[k] = await page.evaluate(async (b64) => {
        const img = new Image();
        img.src = 'data:image/png;base64,' + b64;
        await img.decode();
        const cv = document.createElement('canvas');
        cv.width = img.naturalWidth; cv.height = img.naturalHeight;
        const cx = cv.getContext('2d');
        cx.drawImage(img, 0, 0);
        const { data } = cx.getImageData(0, 0, cv.width, cv.height);
        const counts = new Map();
        for (let i = 0; i < data.length; i += 4) {
          const key = ((data[i] >> 3) << 10) | ((data[i + 1] >> 3) << 5) | (data[i + 2] >> 3);
          counts.set(key, (counts.get(key) ?? 0) + 1);
        }
        const total = data.length / 4;
        const toRgb = (key) => ({ r: ((key >> 10) & 31) * 8 + 4, g: ((key >> 5) & 31) * 8 + 4, b: (key & 31) * 8 + 4 });
        const lum = ({ r, g, b }) => { const f = (v) => { v /= 255; return v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4; }; return 0.2126 * f(r) + 0.7152 * f(g) + 0.0722 * f(b); };
        const hex = ({ r, g, b }) => '#' + [r, g, b].map((v) => v.toString(16).padStart(2, '0')).join('');
        const sorted = [...counts.entries()].sort((a, b) => b[1] - a[1]);
        const bg = toRgb(sorted[0][0]);
        const lb = lum(bg);
        let best = null;
        for (const [key, n] of sorted) {
          if (n / total < 0.01) break;
          const c = toRgb(key);
          const ratio = (Math.max(lum(c), lb) + 0.05) / (Math.min(lum(c), lb) + 0.05);
          if (!best || ratio > best.ratio) best = { ratio, c };
        }
        return { ratio: Math.round(best.ratio * 10) / 10, fg: hex(best.c), bg: hex(bg), sampled: total };
      }, buf.toString('base64'));
    } catch (err) {
      out[k] = null;
    }
  }
  return out;
}

// One PNG with every shot downscaled and labelled, rendered by the browser.
async function contactSheet(shots, file) {
  if (!shots.length) throw new Error('no shots');
  const browser = await chromium.launch();
  const page = await browser.newPage({ viewport: { width: 1700, height: 900 } });
  await page.route('http://sheet.local/**', async (route) => {
    const name = decodeURIComponent(new URL(route.request().url()).pathname.slice(1));
    const wanted = shots.find((s) => path.basename(s.file) === name);
    if (!wanted || !existsSync(wanted.file)) return route.fulfill({ status: 404 });
    return route.fulfill({ status: 200, contentType: 'image/png', body: await readFile(wanted.file) });
  });
  const cols = 4;
  const tiles = shots.map((s) => `<figure><img src="http://sheet.local/${encodeURIComponent(path.basename(s.file))}"><figcaption>${s.label}</figcaption></figure>`).join('');
  const html = `<!doctype html><html><head><style>
    body{margin:0;background:#111;color:#eee;font:12px/1.3 -apple-system,Helvetica,sans-serif}
    h1{font-size:14px;margin:10px 12px;font-weight:600}
    .grid{display:grid;grid-template-columns:repeat(${cols},1fr);gap:10px;padding:0 12px 12px}
    figure{margin:0;background:#222;border:1px solid #333;border-radius:4px;padding:6px}
    img{width:100%;height:auto;display:block;background:#000}
    figcaption{margin-top:4px;font-family:ui-monospace,Menlo,monospace;font-size:11px;color:#cfd8e3;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
  </style></head><body><h1>visual-audit ${RUN} · ${shots.length} shots · ${new Date().toISOString()}</h1><div class="grid">${tiles}</div></body></html>`;
  await page.setContent(html, { waitUntil: 'load' });
  await page.evaluate(() => Promise.all([...document.images].map((i) => (i.complete ? null : new Promise((r) => { i.onload = r; i.onerror = r; })))));
  await page.screenshot({ path: file, fullPage: true });
  await browser.close();
}

function renderMd(report) {
  const lines = [];
  lines.push(`Base ${report.base} · ${Math.round((report.durationMs ?? 0) / 1000)}s · health: gateway ${report.health.gateway}, platform-api ${report.health.platformApi}, dev server ${report.health.devServer}`, '');
  if (report.contactSheet) lines.push(`Contact sheet: \`${report.contactSheet}\``, '');
  const fails = [];
  for (const s of report.surfaces) {
    lines.push(`## ${s.id}`, '');
    if (s.error) { lines.push(`**ERROR** ${s.error}`, ''); continue; }
    lines.push(`URL \`${s.url}\`${s.prepared ? ` · prepared: \`${JSON.stringify(s.prepared)}\`` : ''}`, '');
    for (const m of s.measurements) {
      lines.push(`### ${m.theme} ${m.viewport}`, '', `Shot \`${path.basename(m.shot)}\``, '', '| check | status | value | detail |', '|---|---|---|---|');
      for (const c of m.checks) {
        lines.push(`| ${c.name} | ${c.status} | ${c.value} | ${c.detail ?? ''} |`);
        if (c.status === 'FAIL') fails.push(`${s.id} ${m.theme} ${m.viewport}: **${c.name}** ${c.value}`);
      }
      const r = m.raw.rects;
      const fmt = (x) => (x ? `${Math.round(x.left)},${Math.round(x.top)} ${Math.round(x.width)}×${Math.round(x.height)}` : '—');
      lines.push('', `rects: dock ${fmt(r.dock)} · composer ${fmt(r.composer)} · toolbar ${fmt(r.toolbar)} · status ${fmt(r.status)}`, '');
    }
  }
  lines.unshift(...(fails.length ? ['## FAIL list', '', ...fails.map((f) => `- ${f}`), ''] : ['## FAIL list', '', 'none', '']));
  lines.splice(0, 0, `# Visual audit — ${report.run}`, '');
  return lines.join('\n');
}

main().catch((err) => {
  console.error('[visual-audit] fatal:', err);
  process.exit(1);
});
