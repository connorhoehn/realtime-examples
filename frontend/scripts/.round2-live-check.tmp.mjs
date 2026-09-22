// Round-2 live check: compute pane, Computer Lab, composer modes, sources
// rows, presentation view, particles.
//
// Headless, drives the real app, and sends exactly ONE chat message (the
// `/agent` command) so the seeded conversation is not polluted.
//
//   node scripts/.round2-live-check.tmp.mjs <output directory>

import { chromium } from '@playwright/test';

const OUT = process.argv[2] ?? '/tmp';
const BASE = 'http://localhost:15174';
const CHAT = `${BASE}/social/chat/c/general?as=frank`;
const COMMAND = '/agent find the tests that failed intermittently this week and say why 200k';

const browser = await chromium.launch();
const page = await browser.newPage({ viewport: { width: 1600, height: 950 } });
const problems = [];
page.on('console', async (m) => {
  if (m.type() !== 'error') return;
  const args = await Promise.all(m.args().map((a) => a.jsonValue().catch(() => '?')));
  problems.push(`console: ${args.map(String).join(' | ').slice(0, 240)}`);
});
page.on('pageerror', (e) => problems.push(`pageerror: ${e.message}`));

const settle = (ms = 1200) => page.waitForTimeout(ms);
const shot = (name) => page.screenshot({ path: `${OUT}/${name}.png`, fullPage: false });
const text = async (sel) => page.locator(sel).first().innerText().catch(() => '(absent)');
const count = (sel) => page.locator(sel).count();
const log = (k, v) => console.log(k, typeof v === 'string' ? v.replace(/\n/g, ' ⏎ ').slice(0, 300) : JSON.stringify(v));

await page.goto(CHAT, { waitUntil: 'domcontentloaded' });
await page.locator('[data-testid="chat-panel"], [data-testid="rich-chat-surface"]').first().waitFor({ timeout: 30000 }).catch(() => {});
await settle(2500);

// ── 1. Composer modes ────────────────────────────────────────────────────
log('MODES PRESENT', await count('[data-testid="rich-chat-surface-modes"]'));
log('HINTS', await text('[data-testid="rich-chat-surface-hints"]'));
log('PROCESSES (before)', await text('[data-testid="rich-chat-surface-processes"]'));
await shot('live-composer-modes-chat');

// ── 2. Start one loop ────────────────────────────────────────────────────
const editor = page.locator('[contenteditable="true"]').last();
await editor.click();
await page.keyboard.insertText(COMMAND);
await settle(800);
const send = page.locator('[data-testid="rich-chat-surface-send"]').first();
await send.click().catch(async () => { await page.keyboard.press('Enter'); });
await settle(1500);
if (await count('[data-testid="chat-lab-shell"]') === 0) await page.keyboard.press('Enter');

await page.locator('[data-testid="chat-lab-shell"]').waitFor({ timeout: 45000 }).catch(() => {});
await settle(3000);
const runId = new URL(page.url()).searchParams.get('lab');
log('RUN', runId ?? '(none)');
log('LAB STATUS', await text('[data-testid="chat-lab-shell-status-label"]'));
log('LAB NOTICE', await text('[data-testid="chat-lab-shell-notice"]'));

// ── 3. Particles, while it works ─────────────────────────────────────────
log('SHELL PARTICLES', await page.locator('[data-testid="chat-lab-shell"] [data-particles], [data-testid="chat-lab-shell"] [class*="particle"]').count());
await shot('live-particles');

// ── 4. Back to chat: modes with a live process ───────────────────────────
const back = page.getByRole('button', { name: /back to chat/i }).first();
if (await back.count()) { await back.click(); await settle(2500); }
// The fleet listing is polled; give it a beat to land.
await settle(6000);
log('PROCESSES (live)', await text('[data-testid="rich-chat-surface-processes"]'));
log('MODE BUTTONS', await page.locator('[data-testid="rich-chat-surface-modes"] button').allInnerTexts().catch(() => []));
await shot('live-composer-modes');

// Terminal mode's prompt.
const terminal = page.locator('[data-testid="rich-chat-surface-modes"] button', { hasText: /terminal/i }).first();
if (await terminal.count()) {
  await terminal.click();
  await settle(1200);
  log('SHELL INPUT', await count('[data-testid="rich-chat-surface-shell-input"]'));
  await shot('live-composer-terminal');
  const chatMode = page.locator('[data-testid="rich-chat-surface-modes"] button', { hasText: /^chat$/i }).first();
  if (await chatMode.count()) { await chatMode.click(); await settle(600); }
}

// ── 5. Active Now panel → compute pane ───────────────────────────────────
// The LOCAL calendar day, not the UTC one: the listing and the graph are both
// scoped to the person's local day, and at 21:55 in New York the UTC date is
// already tomorrow — asking for it returns an empty day that looks like a bug.
const tz = 'America/New_York';
const day = new Date().toLocaleDateString('en-CA', { timeZone: tz });
await page.goto(`${CHAT}&panel=work-graph:dev-frank&panel.day=${day}&panel.timezone=${encodeURIComponent(tz)}`, { waitUntil: 'domcontentloaded' });
await page.locator('[data-testid="work-activity-header"]').waitFor({ timeout: 25000 }).catch(() => {});
await settle(4000);
log('HEADER VIEWS', await count('[data-testid="work-activity-header-views"]'));
log('HEADER NOTE', await text('[data-testid="work-activity-header-view-note"]'));
log('NODES', await page.locator('[data-testid^="work-node"]').count());

// Click the first run/agent/terminal card the canvas drew.
const cards = page.locator('[data-testid^="work-node"]');
const n = await cards.count();
let opened = null;
for (let i = 0; i < n; i += 1) {
  const card = cards.nth(i);
  const label = (await card.innerText().catch(() => '')).slice(0, 80);
  await card.click({ timeout: 2000 }).catch(() => {});
  await settle(2500);
  if (await count('[data-testid="work-compute-pane"]') > 0) { opened = label; break; }
}
log('COMPUTE PANE FOR', opened ?? '(no node opened a compute pane)');
if (opened) {
  await settle(3000);
  log('COMPUTE STATUS', await text('[data-testid="work-compute-pane-status"]'));
  log('COMPUTE OWNER', await text('[data-testid="work-compute-pane-owner"]'));
  log('COMPUTE METRICS', await text('[data-testid="work-compute-pane-metrics"]'));
  log('COMPUTE TERMINAL', await text('[data-testid="work-compute-pane-terminal"]'));
  log('COMPUTE PROGRESS', await text('[data-testid="work-compute-pane-progress"]'));
  log('COMPUTE ARTIFACTS', await text('[data-testid="work-compute-pane-artifacts"]'));
  log('COMPUTE PARTICLES', await count('[data-testid="work-compute-pane-particles"]'));
  await shot('live-compute-pane');
}

// ── 6. Sources rows on an artifact pane ──────────────────────────────────
for (let i = 0; i < n; i += 1) {
  await cards.nth(i).click({ timeout: 2000 }).catch(() => {});
  await settle(2000);
  const rows = await page.locator('[data-testid="activity-inspector"] [data-testid*="source"]').allInnerTexts().catch(() => []);
  if (rows.length) {
    log('SOURCE ROWS', rows);
    await shot('live-sources-explorer');
    break;
  }
}
if (!(await count('[data-testid="activity-inspector"]'))) log('SOURCES', '(no inspector open)');

// ── 7. Computer Lab ──────────────────────────────────────────────────────
const labSwitch = page.locator('[data-testid="work-activity-header-views"] button', { hasText: /computer lab/i }).first();
if (await labSwitch.count()) {
  await labSwitch.click();
  await settle(6000);
  log('PANEL URL', page.url().includes('panel.view=lab') ? 'panel.view=lab' : page.url());
  log('LAB QUEUE CARDS', await count('[data-testid^="computer-lab-queue-card"]'));
  log('LAB QUEUE TEXT', await page.locator('[data-testid^="computer-lab-queue-card"]').allInnerTexts().catch(() => []));
  log('LAB EMPTY', await text('[data-testid="computer-lab-empty"]'));
  log('LAB VIEW NOTE', await text('[data-testid="work-activity-header-view-note"]'));
  await shot('live-computer-lab');
} else {
  log('LAB SWITCH', '(absent)');
}

// ── 8. Presentation view ─────────────────────────────────────────────────
await page.goto(`${BASE}/documents?as=frank`, { waitUntil: 'domcontentloaded' });
await settle(5000);
let docId = process.env.PRESENTATION_DOC_ID ?? null;
if (!docId) {
  // Open the first row the explorer drew and read where it landed — the list
  // is rendered from an in-memory domain, so the id is not in any href.
  const row = page.locator('[data-testid="document-list-page"] [role="row"], [data-testid^="document-row"], [data-testid="documents-explorer-row"]').first();
  if (await row.count()) { await row.click().catch(() => {}); await settle(3000); }
  const match = /\/documents\/([^/?#]+)/.exec(page.url());
  docId = match ? match[1] : null;
}
log('DOC ID', docId ?? '(none found on the documents page)');

if (docId) {
  await page.goto(`${BASE}/documents/${docId}?as=frank&type=presentation`, { waitUntil: 'domcontentloaded' });
  await settle(6000);
  log('PRESENTATION', await text('[data-testid="presentation-document"]'));
  log('PRESENTATION POSITION', await text('[data-testid="presentation-document-position"]'));
  log('PRESENTATION EMPTY', await text('[data-testid="presentation-document-empty"]'));
  log('PRESENTATION ERROR', await text('[data-testid="presentation-document-error"]'));
  log('EDITOR PRESENT', await count('[data-testid="document-editor-page"]'));
  await shot('live-presentation-view');
}

console.log('PROBLEMS', JSON.stringify(problems.slice(0, 12), null, 1));
await browser.close();
