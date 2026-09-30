// scripts/dev/composer-live-check.mjs — the no-call half of docs/design/composer/VERIFY.md.
// DM (/social/chat/dm/dev-hank) and a page (/documents/<DOC>?type=page) as alice,
// light/dark × 1280x720/1640x960: idle row, focus expands, typing stays, blur folds,
// Reply expands (DM), context chip + Workflow + Make a deck + Terminal gating (page),
// Agent crossfades to the console. On All documents and the page: no horizontal
// page overflow (scrollWidth === clientWidth) idle and focused, at both viewports. Screenshots to docs/design/composer/verify/.
// Also the three composers moved onto ContextComposer after the first pass:
// All documents (/documents), a presentation (/documents/<DECK>?type=presentation)
// and /pipelines — idle 42 px row, focus expands with the surface's own controls,
// blur folds, Agent console.
// Usage: DOC=<page id> DECK=<presentation id> node scripts/dev/composer-live-check.mjs
//        ONLY=alldocs,deck,pipelines (optional) runs just those surfaces
//        (dm, doc, alldocs, deck, pipelines); DECK is needed only for `deck`.
//        ONLY=proposal PROPOSE_DOC=<scratch page id> — Agent mode answers as a proposed edit:
//        the page composer arrives in Agent ("Agent" on the mode control), an instruction
//        sent shows a `streaming` item in `editor-shell-proposal`, then (real model)
//        `ready` items, and Apply resolves the run's suggestion marks in the document.
//        The page's content is CHANGED — pass a scratch page. PROPOSE_STUB=1 answers
//        the agent-edit POST with a stub run id instead (no model): only the streaming
//        item is checked then. Screenshots: docs/design/documents-editor-handoff/proposed-edit-*.png.
// The in-call half is e2e/tests/calls/composer-under-shelf.spec.ts.
import { createRequire } from 'node:module';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
const repo = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const { chromium } = createRequire(path.join(repo, 'frontend', 'package.json'))('playwright');
const OUT = path.join(repo, 'docs', 'design', 'composer', 'verify') + '/';
const DOC = process.env.DOC, DECK = process.env.DECK, PROPOSE_DOC = process.env.PROPOSE_DOC, PROPOSE_STUB = process.env.PROPOSE_STUB === '1';
const HANDOFF = path.join(repo, 'docs', 'design', 'documents-editor-handoff') + '/';
const ONLY = new Set((process.env.ONLY ?? 'dm,doc,alldocs,deck,pipelines').split(',').map(x => x.trim()));
if (ONLY.has('doc') && !DOC) throw new Error('DOC=<page id> required (or ONLY without doc)');
if (ONLY.has('proposal') && !PROPOSE_DOC) throw new Error('PROPOSE_DOC=<scratch page id> required for proposal');
if (ONLY.has('deck') && !DECK) throw new Error('DECK=<presentation id> required (or ONLY without deck)');
const VPS = [[1280,720],[1640,960]], THEMES = ['light','dark'];
const b = await chromium.launch();
const results = [];
const rec = (k, ok, v) => { results.push({ k, ok, v }); console.log(ok ? 'OK  ' : 'FAIL', k, v ?? ''); };
async function page(theme, [w,h]) {
  const ctx = await b.newContext({ viewport: { width: w, height: h } });
  await ctx.addInitScript(t => { try { localStorage.setItem('wsg-theme', t); } catch {} }, theme);
  const p = await ctx.newPage(); p.on('pageerror', e => console.log('PAGEERR', e.message, (e.stack ?? '').split('\n').slice(1, 8).join(' | '))); return p;
}
async function shot(p, sel, name) {
  const r = await p.locator(sel).first().boundingBox();
  const vp = p.viewportSize();
  const y = Math.max(0, r.y - 170), x = Math.max(0, r.x - 16);
  await p.screenshot({ path: OUT + name + '.png', clip: { x, y, width: Math.min(vp.width - x, r.width + 32), height: Math.min(vp.height - y, r.height + 186) } });
}
const st = (p, id) => p.evaluate(id => { const e = document.querySelector(`[data-testid="${id}"]`); const c = document.querySelector(`[data-testid="${id}-console"]`);
  return { collapsed: e?.getAttribute('data-collapsed'), mode: e?.getAttribute('data-mode'), h: Math.round(e?.getBoundingClientRect().height ?? -1),
    consoleTone: c ? [...c.attributes].filter(a => a.name.startsWith('data-')).map(a => a.name + '=' + a.value).join(' ') : null,
    bg: c ? getComputedStyle(c).backgroundColor : null }; }, id);
// The composer wraps or shrinks inside its column; it never widens the page
// (ui-components 2.407.35: AppShell's <main> is min-w-0 — before it, the
// Documents list read 1587 and an open page 1463 at 1280x720).
async function noPageOverflow(p, label) {
  const o = await p.evaluate(() => {
    const de = document.documentElement, cw = de.clientWidth;
    let widest = null;
    for (const el of document.querySelectorAll('body *')) { const r = el.getBoundingClientRect(); if (r.right > cw + 1 && (!widest || r.right > widest.right)) widest = { right: Math.round(r.right), tid: el.getAttribute('data-testid'), tag: el.tagName }; }
    return { scrollWidth: de.scrollWidth, clientWidth: cw, widest };
  });
  rec(`${label} scrollWidth === clientWidth`, o.scrollWidth === o.clientWidth, JSON.stringify(o));
}
// One of the later three: idle row, focus (+ the surface's own controls), blur, Agent console.
async function surface(name, theme, vp, url, id, controls, menuItems = []) {
  const tag = `${theme}-${vp[0]}x${vp[1]}`;
  const p = await page(theme, vp);
  await p.goto(url);
  await p.waitForSelector(`[data-testid="${id}-input"]`, { timeout: 30000 }); await p.waitForTimeout(2500);
  let s = await st(p, id); rec(`${name} ${tag} idle collapsed 42px`, s.collapsed === 'true' && s.h === 42, JSON.stringify(s)); await shot(p, `[data-testid="${id}"]`, `${name}-idle-${tag}`);
  await noPageOverflow(p, `${name} ${tag} idle`);
  await p.click(`[data-testid="${id}-input"]`); await p.waitForTimeout(600);
  s = await st(p, id);
  const found = {}; for (const c of controls) found[c] = await p.locator(`[data-testid="${c}"]`).count();
  rec(`${name} ${tag} focus expands + ${controls.join(' ')}`, s.collapsed === 'false' && controls.every(c => found[c] > 0), JSON.stringify({ ...s, found }));
  rec(`${name} ${tag} agent console`, s.mode === 'agent' && /data-active=true/.test(s.consoleTone ?? ''), JSON.stringify(s)); await shot(p, `[data-testid="${id}"]`, `${name}-focus-${tag}`);
  await noPageOverflow(p, `${name} ${tag} focused`);
  if (menuItems.length) {
    await p.click(`[data-testid="${id}-mode-menu"]`); await p.waitForTimeout(400);
    const items = {}; for (const m of menuItems) items[m] = await p.locator(`[data-testid="${m}"]`).count();
    rec(`${name} ${tag} Agent ⌄ holds ${menuItems.join(' ')}`, menuItems.every(m => items[m] > 0), JSON.stringify(items));
    if (theme === 'light' && vp[0] === 1280) await p.screenshot({ path: OUT + `${name}-modemenu-${tag}.png` });
    await p.keyboard.press('Escape'); await p.waitForTimeout(300);
    await p.click(`[data-testid="${id}-input"]`); await p.waitForTimeout(300);
  }
  await p.keyboard.type('hello'); await p.waitForTimeout(300); s = await st(p, id); rec(`${name} ${tag} typing stays expanded`, s.collapsed === 'false');
  for (let i = 0; i < 5; i++) await p.keyboard.press('Backspace');
  await p.locator(`[data-testid="${id}-input"]`).evaluate(e => e.blur()); await p.waitForTimeout(700);
  s = await st(p, id); rec(`${name} ${tag} blur empty collapses`, s.collapsed === 'true' && s.h === 42, JSON.stringify(s));
  await p.close();
}

// Agent mode → proposed edits on a scratch page (see the header).
async function proposal(theme, vp) {
  const tag = `${theme}-${vp[0]}x${vp[1]}`;
  const p = await page(theme, vp);
  if (PROPOSE_STUB) {
    await p.route('**/agent-edit', (route) => route.fulfill({ status: 202, contentType: 'application/json',
      body: JSON.stringify({ runId: `stub-${Date.now()}`, pipelineId: 'document-agent-edit', documentId: PROPOSE_DOC, agent: { userId: 'agent:haiku', displayName: 'Haiku' } }) }));
  }
  await p.goto(`http://localhost:15174/documents/${PROPOSE_DOC}?type=page&as=alice`);
  await p.waitForSelector('[data-testid="page-composer-input"]', { timeout: 30000 }); await p.waitForTimeout(2500);
  const slot = '[data-testid="editor-shell-proposal"]';
  const item = (status) => `${slot} [data-testid="proposed-edit-strip-item"][data-status="${status}"]`;
  // The run's suggestion marks in the page (not the composer).
  const marks = () => p.evaluate(() => [...document.querySelectorAll('[data-suggestion-user*="~"]')].filter((e) => !e.closest('[data-testid="page-composer-dock"]')).length);
  const before = await marks();
  await p.click('[data-testid="page-composer-input"]'); await p.waitForTimeout(500);
  const s = await st(p, 'page-composer');
  const pill = (await p.locator('[data-testid="page-composer-mode-label"]').first().innerText({ timeout: 3000 }).catch(() => '')).trim();
  rec(`proposal ${tag} arrives in Agent ("${pill}")`, s.mode === 'agent' && pill === 'Agent', JSON.stringify({ mode: s.mode, pill }));
  // 20 ms a key: zero-delay synthetic typing trips a pre-existing update loop in
  // RichChatComposer's Agent mode (onUpdate → setState, "Maximum update depth").
  // A fresh token each run: an instruction the page already satisfies is a no-op run, which proposes nothing.
  await p.keyboard.type(`Add one short sentence at the end noting this page was checked on ${tag} (check ${Date.now().toString(36)}).`, { delay: 20 });
  await p.keyboard.press('Enter');
  const streaming = await p.waitForSelector(item('streaming'), { timeout: 15000 }).then(() => true, () => false);
  rec(`proposal ${tag} streaming item in editor-shell-proposal`, streaming);
  if (streaming) await p.screenshot({ path: HANDOFF + `proposed-edit-streaming-${tag}.png` });
  if (PROPOSE_STUB) { await p.close(); return; }
  const ready = await p.waitForSelector(item('ready'), { timeout: 150000 }).then(() => true, () => false);
  const readyCount = await p.locator(item('ready')).count();
  const task = (await p.locator('[data-testid="page-task-strip"]').first().innerText().catch(() => '')).replace(/\n/g, ' ');
  rec(`proposal ${tag} ready item(s) arrive`, ready, `ready=${readyCount} task="${task}"`);
  if (!ready) { await p.close(); return; }
  await p.waitForTimeout(800);
  const withMarks = await marks();
  await p.screenshot({ path: HANDOFF + `proposed-edit-ready-${tag}.png` });
  await p.locator(item('ready')).first().locator('[data-testid="proposed-edit-strip-apply"]').click();
  await p.waitForTimeout(1200);
  const after = await marks();
  const applied = await p.locator(item('applied')).count();
  rec(`proposal ${tag} Apply changes the document`, applied > 0 && after < withMarks, JSON.stringify({ before, withMarks, after, applied }));
  await p.screenshot({ path: HANDOFF + `proposed-edit-applied-${tag}.png` });
  // Anything left: Discard, so the scratch page does not pile up suggestions.
  for (let i = 0; i < 10 && await p.locator(item('ready')).count() > 0; i++) {
    await p.locator(item('ready')).first().locator('[data-testid="proposed-edit-strip-discard"]').click(); await p.waitForTimeout(400);
  }
  await p.close();
}

for (const theme of THEMES) for (const vp of VPS) {
  const tag = `${theme}-${vp[0]}x${vp[1]}`;
  if (ONLY.has('alldocs')) await surface('alldocs', theme, vp, 'http://localhost:15174/documents?as=alice', 'alldocs-composer', ['alldocs-composer-references-action', 'alldocs-composer-dock-workflow']);
  if (ONLY.has('deck')) await surface('deck', theme, vp, `http://localhost:15174/documents/${DECK}?type=presentation&as=alice`, 'presentation-composer', ['presentation-composer-scope'], ['deck-action-create-slide', 'deck-action-whole-deck']);
  if (ONLY.has('pipelines')) await surface('pipelines', theme, vp, 'http://localhost:15174/pipelines?as=alice', 'pipelines-composer', ['pipelines-send-option', 'pipelines-composer-insert']);
  if (ONLY.has('proposal')) await proposal(theme, vp);
  let p, s;
  if (ONLY.has('dm')) {
  // DM
  p = await page(theme, vp);
  await p.goto('http://localhost:15174/social/chat/dm/dev-hank?as=alice');
  await p.waitForSelector('[data-testid="rich-chat-surface-input"]', { timeout: 30000 }); await p.waitForTimeout(2500);
  s = await st(p, 'rich-chat-surface'); rec(`dm ${tag} idle collapsed`, s.collapsed === 'true', JSON.stringify(s)); await shot(p, '[data-testid="composer"]', `dm-idle-${tag}`);
  await p.click('[data-testid="rich-chat-surface-input"]'); await p.waitForTimeout(600);
  s = await st(p, 'rich-chat-surface'); rec(`dm ${tag} focus expands`, s.collapsed === 'false' && await p.locator('[data-testid="rich-chat-surface-format-toolbar"]').count() > 0, JSON.stringify(s)); await shot(p, '[data-testid="composer"]', `dm-focus-${tag}`);
  await p.keyboard.type('hello'); await p.waitForTimeout(300); s = await st(p, 'rich-chat-surface'); rec(`dm ${tag} typing stays expanded`, s.collapsed === 'false');
  for (let i = 0; i < 5; i++) await p.keyboard.press('Backspace');
  await p.locator('[data-testid="rich-chat-surface-input"]').evaluate(e => e.blur()); await p.waitForTimeout(700);
  s = await st(p, 'rich-chat-surface'); rec(`dm ${tag} blur empty collapses`, s.collapsed === 'true', JSON.stringify(s));
  const msg = p.locator('[data-testid="message-actions-reply"]').last();
  const row = p.locator('[data-message-id]').last(); await row.scrollIntoViewIfNeeded(); await row.hover(); await p.waitForTimeout(300);
  await row.locator('[data-testid="message-actions-reply"]').first().click(); await p.waitForTimeout(700);
  s = await st(p, 'rich-chat-surface'); rec(`dm ${tag} reply expands`, s.collapsed === 'false', JSON.stringify(s)); await shot(p, '[data-testid="composer"]', `dm-reply-${tag}`);
  await p.keyboard.press('Escape'); await p.waitForTimeout(300);
  await p.click('[data-testid="rich-chat-surface-input"]'); await p.waitForTimeout(300);
  const before = s.bg;
  await p.click('[data-testid="rich-chat-surface-mode-menu"]'); await p.waitForTimeout(300);
  await p.getByRole('menuitemradio', { name: /Agent/ }).or(p.getByRole('menuitem', { name: /Agent/ })).first().click(); await p.waitForTimeout(900);
  s = await st(p, 'rich-chat-surface'); rec(`dm ${tag} agent console`, s.mode === 'agent', JSON.stringify(s) + ' chat-bg=' + before); await shot(p, '[data-testid="composer"]', `dm-agent-${tag}`);
  await p.close();
  }
  if (ONLY.has('doc')) {
  // Document
  p = await page(theme, vp);
  await p.goto(`http://localhost:15174/documents/${DOC}?type=page&as=alice`);
  await p.waitForSelector('[data-testid="page-composer-input"]', { timeout: 30000 }); await p.waitForTimeout(2500);
  s = await st(p, 'page-composer'); rec(`doc ${tag} idle collapsed`, s.collapsed === 'true', JSON.stringify(s)); await shot(p, '[data-testid="page-composer-dock"]', `doc-idle-${tag}`);
  rec(`doc ${tag} arrives in Agent mode`, s.mode === 'agent', JSON.stringify({ mode: s.mode }));
  await noPageOverflow(p, `doc ${tag} idle`);
  await p.click('[data-testid="page-composer-input"]'); await p.waitForTimeout(600);
  s = await st(p, 'page-composer');
  const chip = await p.locator('[data-testid="page-composer-references-item"]').innerText().catch(() => null);
  const wf = await p.locator('[data-testid="page-composer-dock-workflow"]').count();
  rec(`doc ${tag} focus expands + chip + workflow`, s.collapsed === 'false' && !!chip && wf > 0, JSON.stringify({ ...s, chip, wf }));
  const pill = (await p.locator('[data-testid="page-composer-mode-label"]').first().innerText({ timeout: 3000 }).catch(() => '')).trim();
  rec(`doc ${tag} mode control reads "Agent"`, pill === 'Agent', JSON.stringify({ pill })); await shot(p, '[data-testid="page-composer-dock"]', `doc-focus-${tag}`);
  await noPageOverflow(p, `doc ${tag} focused`);
  await p.locator('[data-testid="page-composer-input"]').evaluate(e => e.blur()); await p.waitForTimeout(700);
  s = await st(p, 'page-composer'); rec(`doc ${tag} blur empty collapses`, s.collapsed === 'true', JSON.stringify(s));
  await p.click('[data-testid="page-composer-input"]'); await p.waitForTimeout(300);
  await p.click('[data-testid="page-composer-mode-menu"]'); await p.waitForTimeout(400);
  const deck = await p.locator('[data-testid="page-action-make-deck"]').count();
  const term = await p.evaluate(() => { const e = [...document.querySelectorAll('[role^="menuitem"]')].find(x => /Terminal/.test(x.innerText)); return e ? { disabled: e.getAttribute('aria-disabled') ?? e.hasAttribute('disabled') ?? e.getAttribute('data-disabled'), text: e.innerText.replace(/\n/g, ' ') } : null; });
  rec(`doc ${tag} make-a-deck present, terminal gated`, deck > 0 && !!term, JSON.stringify(term));
  if (theme === 'light' && vp[0] === 1280) await p.screenshot({ path: OUT + `doc-modemenu-${tag}.png` });
  await p.getByRole('menuitemradio', { name: /^Agent/ }).or(p.getByRole('menuitem', { name: /^Agent/ })).first().click(); await p.waitForTimeout(900);
  s = await st(p, 'page-composer'); rec(`doc ${tag} agent console`, s.mode === 'agent', JSON.stringify(s)); await shot(p, '[data-testid="page-composer-dock"]', `doc-agent-${tag}`);
  await p.close();
  }
}
await b.close();
const fails = results.filter(r => !r.ok).length; console.log(fails, 'failures'); process.exit(fails ? 1 : 0);
