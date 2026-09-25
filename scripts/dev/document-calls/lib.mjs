// scripts/dev/document-calls/lib.mjs
//
// Shared drivers for the in-document call action modules (actions/*.mjs),
// which `scripts/dev/mockup-compare.mjs --actions` loads. Everything is keyed
// on the test-ID contract in docs/design/document-calls/PLAN.md §7.
//
// A surface that is not live yet fails with
//   missing test id [data-testid="page-call-button"] (start drawer): …
// — never with a harness error — so a red run says which surface is missing.
//
// mockup-compare launches chromium WITHOUT the fake-media flags, so media is
// faked per context: `installFakeCamera` (e2e/fixtures/fakeCamera.ts, loaded
// through Node's type stripping) replaces getUserMedia/enumerateDevices with a
// canvas + 440 Hz oscillator stream before the app loads. The compare page
// itself was loaded before the action ran, so `armMedia` installs it and
// reloads.
import net from 'node:net';
import { installFakeCamera } from '../../../e2e/fixtures/fakeCamera.ts';

export const USERS = {
  connor: { as: 'connor', id: 'dev-connor', name: 'Connor Hoehn' },
  alice: { as: 'alice', id: 'dev-alice', name: 'Alice Chen' },
  frank: { as: 'frank', id: 'dev-frank', name: 'Frank Davis' },
  bob: { as: 'bob', id: 'dev-bob', name: 'Bob Martinez' },
  carol: { as: 'carol', id: 'dev-carol', name: 'Carol Johnson' },
};
export const CALL_TITLE = 'Auth architecture review';
export const CALL_MESSAGE = 'Review the sign-in flow and migration plan.';
export const BRIEF_TITLE = 'Migration brief';
const READY = '[data-testid="explorer-folders"]';

export const sel = (id) => `[data-testid="${id}"]`;

/** Wait for a §7 test id to be visible; a miss names the id and the surface. */
export async function need(page, id, { surface = 'surface', timeout = 15_000, state = 'visible' } = {}) {
  const loc = page.locator(sel(id)).first();
  try {
    await loc.waitFor({ state, timeout });
  } catch {
    const who = await page.evaluate(() => new URLSearchParams(location.search).get('as') ?? '?').catch(() => '?');
    throw new Error(`missing test id ${sel(id)} (${surface}, as=${who}) after ${timeout} ms — lane D surface not live?`);
  }
  return loc;
}
export async function click(page, id, opts = {}) { await (await need(page, id, opts)).click(); }

/** Poll a locator's innerText (its own text included) until it matches. */
export async function waitText(loc, re, what, timeout = 10_000) {
  const deadline = Date.now() + timeout;
  let last = '';
  while (Date.now() < deadline) {
    last = (await loc.innerText().catch(() => '')).replace(/\s+/g, ' ').trim();
    if (re.test(last)) return last;
    await new Promise((r) => setTimeout(r, 250));
  }
  throw new Error(`${what}: reads "${last}", want ${re}`);
}

export function docIdOf(page) {
  const m = new URL(page.url()).pathname.match(/\/documents\/([^/?#]+)/);
  if (!m) throw new Error(`not on a document page: ${page.url()}`);
  return decodeURIComponent(m[1]);
}
const origin = (page) => new URL(page.url()).origin;
async function themeOf(page) {
  return page.evaluate(() => { try { return localStorage.getItem('wsg-theme') || 'light'; } catch { return 'light'; } });
}
async function applyTheme(page, theme) {
  await page.evaluate((t) => document.documentElement.setAttribute('data-theme', t), theme);
}
/**
 * A call left over from an earlier run (or another lane using the same dev
 * identities) pops the modal "Reconnect to your call?" and swallows every
 * click. Dismiss it whenever it appears; the finding is recorded in PLAN §9.
 */
export async function dismissResume(page) {
  await page.addLocatorHandler(page.getByRole('dialog').filter({ hasText: 'Reconnect to your call?' }), async (d) => {
    await d.getByRole('button', { name: 'Dismiss' }).click().catch(() => {});
  }, { noWaitAfter: true }).catch(() => {});
}

async function waitReady(page, timeout = 25_000) {
  await page.waitForSelector('[data-testid="connected-indicator"]', { timeout: 20_000 }).catch(() => {});
  await page.waitForSelector(READY, { timeout });
}

/**
 * The mockups' explorer: only "Auth migration" open; every other root folder
 * (Sprint planning, Research, Audit Renderers…) folded. The expand state is
 * in memory only (DocumentExplorer seeds it open), so fold by keyboard:
 * focus the row, ArrowLeft.
 */
export async function foldExplorer(page, keepOpen = ['Auth migration']) {
  const rows = page.locator('[data-testid="explorer-folders"] [role="treeitem"][aria-level="1"][aria-expanded="true"]');
  for (let guard = 0; guard < 20; guard++) {
    const n = await rows.count();
    let folded = false;
    for (let i = 0; i < n; i++) {
      const row = rows.nth(i);
      const name = ((await row.getAttribute('aria-label')) ?? (await row.innerText())).trim();
      if (keepOpen.some((k) => name.startsWith(k))) continue;
      await row.focus();
      await page.keyboard.press('ArrowLeft');
      folded = true;
      break;
    }
    if (!folded) break;
  }
  const open = page.locator('[data-testid="explorer-folders"] [role="treeitem"][aria-level="1"]').filter({ hasText: keepOpen[0] }).first();
  if ((await open.getAttribute('aria-expanded').catch(() => null)) === 'false') { await open.focus(); await page.keyboard.press('ArrowRight'); }
  await page.evaluate(() => (document.activeElement instanceof HTMLElement) && document.activeElement.blur());
}

/**
 * Give the compare page fake media and reload it (after resetDocumentCall), so
 * nothing loaded before the reset still offers the old call.
 */
export async function armMedia(page, label = 'CONNOR') {
  await dismissResume(page);
  const ctx = page.context();
  await ctx.grantPermissions(['camera', 'microphone'], { origin: origin(page) }).catch(() => {});
  await installFakeCamera(ctx, { label });
  // Reload after the reset: a page loaded before it keeps offering the old call
  // (header "Join · N") for up to ~20 s, and page-call-button would join it.
  // (Re-navigation is fine on the worktree frontend; main's :15174 once stuck
  // on "Loading folders…" — retried below.)
  const theme = await themeOf(page);
  let lastErr;
  for (let attempt = 0; attempt < 3; attempt++) {
    await page.goto(page.url(), { waitUntil: 'domcontentloaded', timeout: 30_000 });
    try { await waitReady(page, 15_000); lastErr = null; break; } catch (e) { lastErr = e; }
  }
  if (lastErr) throw new Error(`compare page not ready after reload: ${lastErr.message.split('\n')[0]}`);
  await applyTheme(page, theme);
  await foldExplorer(page).catch(() => {});
}

/**
 * Open another person in their own context (own storage, own fake camera),
 * same theme and viewport as the compare page, on `docId` (default: the
 * compare page's document).
 */
export async function openAs(page, user, { docId = docIdOf(page), camera = true, away = false } = {}) {
  const theme = await themeOf(page);
  const vp = page.viewportSize() ?? { width: 1672, height: 941 };
  const browser = page.context().browser();
  const ctx = await browser.newContext({ viewport: vp, permissions: camera ? ['camera', 'microphone'] : [] });
  // The same storage mockup-compare seeds (theme + the explorer's Folders view,
  // whose [data-testid="explorer-folders"] is the ready marker).
  const groupBy = await page.evaluate(() => { try { return localStorage.getItem('documents:rail:groupBy') || 'folders'; } catch { return 'folders'; } });
  await ctx.addInitScript(([t, g]) => {
    try { localStorage.setItem('wsg-theme', t); localStorage.setItem('documents:rail:groupBy', g); } catch { /* default */ }
  }, [theme, groupBy]);
  if (camera) await installFakeCamera(ctx, { label: user.as.toUpperCase() });
  // Away = idle awareness: RM's useIdleDetector flips after 2 min without
  // input. A fake clock lets the scene fast-forward past it.
  if (away) await ctx.clock.install();
  const p = await ctx.newPage();
  await dismissResume(p);
  await p.goto(`${origin(page)}/documents/${encodeURIComponent(docId)}?as=${user.as}`, { waitUntil: 'domcontentloaded', timeout: 30_000 });
  await waitReady(p);
  await applyTheme(p, theme);
  await foldExplorer(p).catch(() => {});
  if (away) {
    await p.clock.runFor(2_000);
    await p.clock.fastForward('02:30');
    await p.clock.resume();
  }
  return p;
}

// ── Start drawer (mockup 01) ────────────────────────────────────────────────
const START = 'start drawer';

export async function openStartDrawer(page) {
  await click(page, 'page-call-button', { surface: START });
  return need(page, 'start-call-drawer', { surface: START });
}

/** Commit a title through the EditableHeading (click → input → Enter). */
export async function setCallTitle(page, title) {
  await need(page, 'start-call-title', { surface: START });
  // EditableHeading: the pencil swaps the heading for an <input> carrying the same id.
  const field = page.locator(`input${sel('start-call-title')}`);
  if (!(await field.count())) await click(page, 'start-call-title-edit', { surface: START });
  await field.fill(title);
  await field.press('Enter');
}

/** + Add → pick a document by its title in the picker that opens. */
/**
 * + Add opens a PickerDialog (`start-call-document-picker`); an option
 * (role=option, `start-call-document-picker-option-<docId>`) only selects,
 * and `confirm-dialog-confirm` ("Add") commits.
 */
export async function addReviewDocument(page, title) {
  const list = await need(page, 'start-call-documents', { surface: START });
  if (await list.getByText(title, { exact: true }).count()) return;
  await click(page, 'start-call-add-document', { surface: START });
  const picker = await need(page, 'start-call-document-picker', { surface: 'start drawer document picker' });
  const search = picker.getByRole('searchbox').or(picker.getByRole('textbox')).first();
  if (await search.isVisible().catch(() => false)) await search.fill(title).catch(() => {});
  const option = picker.locator('[data-testid^="start-call-document-picker-option-"]').filter({ hasText: title }).first();
  try { await option.click({ timeout: 8_000 }); } catch {
    throw new Error(`start-call-document-picker has no option "${title}"`);
  }
  await click(page, 'confirm-dialog-confirm', { surface: 'start drawer document picker' });
  await list.getByText(title, { exact: true }).waitFor({ timeout: 5_000 });
}

export async function setCollaborator(page, userId, checked) {
  const row = await need(page, `start-call-collaborator-${userId}`, { surface: START });
  const box = row.getByRole('checkbox').first();
  const target = (await box.count()) ? box : row;
  if ((await target.isChecked().catch(() => null)) !== checked) await target.click();
}

export async function fillStartDrawer(page, { title = CALL_TITLE, docs = [BRIEF_TITLE], invite = [], message = CALL_MESSAGE, ring = true } = {}) {
  await openStartDrawer(page);
  await setCallTitle(page, title);
  for (const d of docs) await addReviewDocument(page, d);
  for (const u of invite) await setCollaborator(page, u, true);
  if (message != null) {
    const m = await need(page, 'start-call-message', { surface: START });
    const area = (await m.locator('textarea').count()) ? m.locator('textarea').first() : m;
    await area.fill(message);
  }
  const ringBox = await need(page, 'start-call-ring', { surface: START });
  const rb = (await ringBox.getByRole('checkbox').count()) ? ringBox.getByRole('checkbox').first() : ringBox;
  if ((await rb.isChecked().catch(() => ring)) !== ring) await rb.click();
}

/** Start a call from the drawer; resolves once the dock is mounted. */
export async function startCall(page, opts) {
  await fillStartDrawer(page, opts);
  await click(page, 'start-call-submit', { surface: START });
  return need(page, 'call-dock', { surface: 'in-call dock (caller)', timeout: 25_000 });
}

// ── Incoming (05/05b) and joining ───────────────────────────────────────────
/**
 * Join from the popover. It defaults to camera off (mockup 05); `camera: true`
 * turns `incoming-call-camera` on first so the tiles carry video (02/06).
 */
export async function acceptIncoming(page, { camera = true } = {}) {
  await need(page, 'incoming-call-popover', { surface: 'incoming popover', timeout: 25_000 });
  if (camera) await setDockToggle(page, 'incoming-call-camera', true);
  await click(page, 'incoming-call-join', { surface: 'incoming popover' });
  return need(page, 'call-dock', { surface: 'in-call dock (joiner)', timeout: 25_000 });
}

/** Wait until the caller's dock shows a tile per userId. */
export async function waitForTiles(page, userIds, timeout = 30_000) {
  for (const id of userIds) await need(page, `call-tile-${id}`, { surface: 'dock tiles', timeout });
}

/**
 * Flip a device toggle (DeviceToggleSelect: the <button> carries the test id
 * and aria-pressed) to `on`. While the call connects the dock's controls are
 * disabled and read "off", so wait until the button is enabled and settled on
 * the opposite state before the one click — otherwise the flip is skipped.
 */
export async function setDockToggle(page, id, on) {
  const btn = page.locator(`button[data-testid="${id}"], [data-testid="${id}"] button[aria-pressed]`).first();
  await need(page, id, { surface: 'device toggle' });
  const state = async () => { const v = await btn.getAttribute('aria-pressed').catch(() => null); return v == null ? null : v === 'true'; };
  const until = async (ok, ms) => { const end = Date.now() + ms; while (Date.now() < end) { if (await ok()) return true; await new Promise((r) => setTimeout(r, 250)); } return false; };
  if (!(await until(async () => (await btn.isEnabled().catch(() => false)) && (await state()) !== null, 20_000))) {
    throw new Error(`${id} never became enabled (still connecting?)`);
  }
  await until(async () => (await state()) === !on, 10_000);
  if ((await state()) !== on) await btn.click();
  if (!(await until(async () => (await state()) === on, 10_000))) throw new Error(`${id} did not reach ${on ? 'on' : 'off'}`);
}

// ── Side panel (06) and following ───────────────────────────────────────────
export async function openPeoplePanel(page) {
  await click(page, 'call-dock-people', { surface: 'in-call dock' });
  return need(page, 'document-call-panel', { surface: 'call side panel' });
}
export async function closePanel(page) {
  const close = page.locator(sel('call-panel-close'));
  if (await close.isVisible().catch(() => false)) await close.click();
}
/** Follow a person through their row's ⋯ menu in the side panel. */
export async function follow(page, userId, { keepPanel = false } = {}) {
  await openPeoplePanel(page);
  await click(page, `call-person-menu-${userId}`, { surface: 'call side panel' });
  const item = page.getByRole('menuitem', { name: /^follow$/i }).first();
  try { await item.click({ timeout: 8_000 }); } catch {
    throw new Error(`call-person-menu-${userId} has no "Follow" menuitem (call side panel)`);
  }
  await need(page, 'follow-bar', { surface: 'follow bar' });
  if (!keepPanel) await closePanel(page);
}

/** Put a person's caret at the end of an editor heading (awareness location). */
export async function caretInHeading(page, headingText) {
  const h = page.locator('.ProseMirror h1, .ProseMirror h2, .ProseMirror h3').filter({ hasText: headingText }).first();
  await h.waitFor({ timeout: 15_000 });
  await h.click();
  await page.keyboard.press('End');
}

/**
 * The 02 scene: connor starts with Alice + Frank + Bob rung; the three accept;
 * Bob turns his camera off and mutes; connor follows Alice; Alice's caret sits
 * in "Session flow". Returns the other pages (kept open for the screenshot).
 */
export async function inCallScene(page) {
  await resetDocumentCall(docIdOf(page));
  await armMedia(page, 'CONNOR');
  const [alice, frank, bob] = await Promise.all([openAs(page, USERS.alice), openAs(page, USERS.frank), openAs(page, USERS.bob)]);
  await startCall(page, { invite: [USERS.alice.id, USERS.frank.id, USERS.bob.id] });
  // One at a time, so the tile row reads You · Alice · Frank · Bob as drawn.
  for (const p of [alice, frank, bob]) await acceptIncoming(p);
  await waitForTiles(page, [USERS.alice.id, USERS.frank.id, USERS.bob.id]);
  await setDockToggle(bob, 'call-dock-camera', false);
  await setDockToggle(bob, 'call-dock-mic', false);
  await caretInHeading(alice, 'Session flow');
  await follow(page, USERS.alice.id);
  await waitText(page.locator(sel('follow-bar')).first(), /Following Alice.*Session flow/, 'follow-bar (awareness location)');
  return { alice, frank, bob };
}

// ── Clean slate between runs ────────────────────────────────────────────────
// The screenshot is taken after the action returns, so nothing can hang up at
// the end; every scene starts by ending whatever the previous run left. Order
// matters (lane C): the previous scene's sockets must be closed before its
// Redis state goes, or a gateway keeps the call in memory. Each compare run is
// its own browser process, closed when mockup-compare exits, so by the time an
// action calls this nothing from the previous scene is connected.
function redis(cmds) {
  const url = new URL(process.env.REDIS_URL ?? 'redis://localhost:16379');
  return new Promise((resolve) => {
    const sock = net.connect(Number(url.port || 6379), url.hostname);
    let buf = '';
    const enc = (args) => `*${args.length}\r\n${args.map((a) => `$${Buffer.byteLength(String(a))}\r\n${a}\r\n`).join('')}`;
    sock.on('connect', () => sock.write(cmds.map(enc).join('')));
    sock.on('data', (d) => { buf += d.toString(); });
    sock.on('error', () => resolve(''));
    setTimeout(() => { sock.destroy(); resolve(buf); }, 400);
  });
}
const bulk = (reply) => [...reply.matchAll(/\$\d+\r\n([^\r]*)\r\n/g)].map((m) => m[1]);

const devToken = (sub) => `eyJhbGciOiJub25lIn0.${Buffer.from(JSON.stringify({ sub, org_id: 'dev-org', exp: 9999999999 })).toString('base64url')}.dev`;

/**
 * platform-api keeps a closed tab's session "active" until the reaper's ~5 min
 * grace, so the next scene's header reads "Join · 1" and page-call-button
 * joins instead of opening the drawer. End each participant's entry the way
 * the tab's own Leave would (POST /sessions/:id/end, as that person).
 */
export async function endDocumentSessions(docId) {
  const api = process.env.PLATFORM_API_URL ?? 'http://localhost:13001';
  let sessions = [];
  try {
    const r = await fetch(`${api}/api/video/sessions/document/${encodeURIComponent(docId)}`, { headers: { Authorization: `Bearer ${devToken('dev-connor')}` } });
    sessions = r.ok ? ((await r.json()).sessions ?? []) : [];
  } catch { return; }
  for (const sess of sessions.filter((x) => x.status === 'active')) {
    for (const p of sess.participants ?? []) {
      await fetch(`${api}/api/video/sessions/${encodeURIComponent(sess.sessionId)}/end`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${devToken(p.userId)}` },
        body: JSON.stringify({ documentId: docId, lobbyName: docId, participantId: p.participantId }),
      }).catch(() => {});
    }
  }
}

export async function resetDocumentCall(docId) {
  await endDocumentSessions(docId);
  const sfu = process.env.SFU_BASE_URL ?? 'http://localhost:3901';
  const admin = process.env.SFU_ADMIN_TOKEN ?? 'admin';
  for (const lobby of [docId, `doc:${docId}`]) {
    try {
      const res = await fetch(`${sfu}/api/sessions/by-lobby/${encodeURIComponent(lobby)}`, { headers: { Authorization: `Bearer ${admin}` } });
      const body = res.ok ? await res.json() : {};
      if (body.sessionId) {
        await fetch(`${sfu}/api/sessions/${encodeURIComponent(body.sessionId)}/end`, {
          method: 'POST', headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${admin}` },
          body: JSON.stringify({ hard: true, reason: 'document-calls harness reset' }),
        });
      }
    } catch { /* SFU unreachable: the scene will fail on its own */ }
  }
  // Gateway call state: every call the five people are in (call:user:<uid> is
  // a set of callIds — what pops "Reconnect to your call?" on the next load),
  // calls on this document by meta, and their pending invites.
  const callIds = new Set();
  for (const u of Object.values(USERS)) {
    for (const id of bulk(await redis([['SMEMBERS', `call:user:${u.id}`]]))) callIds.add(id);
  }
  const metaKeys = bulk(await redis([['SCAN', '0', 'MATCH', 'call:meta:*', 'COUNT', '5000']])).filter((k) => k.startsWith('call:meta:'));
  for (const key of metaKeys) {
    const doc = bulk(await redis([['HGET', key, 'documentId']]))[0];
    if (doc === docId) callIds.add(key.slice('call:meta:'.length));
  }
  const doomed = [];
  for (const callId of callIds) {
    doomed.push(...bulk(await redis([['SCAN', '0', 'MATCH', `call:*${callId}*`, 'COUNT', '10000']])).filter((k) => k.startsWith('call:')));
  }
  for (const u of Object.values(USERS)) doomed.push(`call:invites:user:${u.id}`, `call:user:${u.id}`);
  // The document → call index (lane C): a stale entry re-offers the old call.
  doomed.push(`call:lobby:${docId}`, `call:lobby:doc:${docId}`);
  if (doomed.length) await redis([['DEL', ...doomed]]);
}
