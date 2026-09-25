import { execFileSync } from 'node:child_process';
import path from 'node:path';
import { createClient as createRedisClient } from 'redis';
import { expect, type Browser, type BrowserContext, type Locator, type Page } from '@playwright/test';
import { installFakeCamera } from '../fixtures/fakeCamera';

/**
 * DocumentCall — drivers for the in-document call surfaces
 * (docs/design/document-calls/SPEC.md §2), keyed only on the test-ID contract
 * in PLAN.md §7. The mockup-compare action modules
 * (scripts/dev/document-calls/lib.mjs) drive the same IDs.
 *
 * People are the REAL shared dev identities (`dev-alice`, …, `knownIdentity`
 * in userContext terms): the call rings the seeded document's collaborators,
 * and those are who the seed shares Auth architecture with.
 */

export type Theme = 'light' | 'dark';
export interface Viewport { width: number; height: number }
export const THEMES: Theme[] = ['light', 'dark'];
export const VIEWPORTS: Viewport[] = [{ width: 1672, height: 941 }, { width: 1280, height: 720 }];
export const vpName = (v: Viewport) => `${v.width}x${v.height}`;

export const PEOPLE = {
  connor: { as: 'connor', id: 'dev-connor', name: 'Connor Hoehn', initials: 'CH' },
  alice: { as: 'alice', id: 'dev-alice', name: 'Alice Chen', initials: 'AC' },
  frank: { as: 'frank', id: 'dev-frank', name: 'Frank Davis', initials: 'FD' },
  bob: { as: 'bob', id: 'dev-bob', name: 'Bob Martinez', initials: 'BM' },
  carol: { as: 'carol', id: 'dev-carol', name: 'Carol Johnson', initials: 'CJ' },
} as const;
export type Person = (typeof PEOPLE)[keyof typeof PEOPLE];

export const CALL_TITLE = 'Auth architecture review';
export const CALL_MESSAGE = 'Review the sign-in flow and migration plan.';
export const BRIEF_TITLE = 'Migration brief';

const BASE = process.env.PLAYWRIGHT_BASE_URL ?? 'http://localhost:15174';
const REPO = path.resolve(__dirname, '..', '..');

export interface SeededDocs { authDocId: string; briefDocId: string }
let seeded: SeededDocs | null = null;

/** Runs the idempotent seed once per worker and returns the two document ids. */
export function seedDocumentCalls(): SeededDocs {
  if (seeded) return seeded;
  if (process.env.AUTH_DOC_ID && process.env.BRIEF_DOC_ID) {
    seeded = { authDocId: process.env.AUTH_DOC_ID, briefDocId: process.env.BRIEF_DOC_ID };
    return seeded;
  }
  const out = execFileSync('node', [path.join(REPO, 'scripts', 'seed-document-calls-scenario.mjs')], { encoding: 'utf8' });
  const pick = (k: string) => out.match(new RegExp(`^${k}=(.+)$`, 'm'))?.[1]?.trim();
  const authDocId = pick('AUTH_DOC_ID');
  const briefDocId = pick('BRIEF_DOC_ID');
  if (!authDocId || !briefDocId) throw new Error(`seed printed no ids:\n${out}`);
  seeded = { authDocId, briefDocId };
  return seeded;
}

/**
 * Call only after the previous test's contexts are closed (every spec disposes
 * them in `finally`): deleting Redis state under open sockets leaves the call
 * alive in a gateway's memory (lane C).
 *
 * End whatever an earlier run left on this document: the SFU session behind
 * its lobby, the gateway's call:meta / roster keys for calls on it, and the
 * five people's pending invites.
 */
const devToken = (sub: string) =>
  `eyJhbGciOiJub25lIn0.${Buffer.from(JSON.stringify({ sub, org_id: 'dev-org', exp: 9999999999 })).toString('base64url')}.dev`;

/**
 * platform-api keeps a closed tab's session "active" until the reaper's ~5 min
 * grace, so the next test's header reads "Join · 1". End each participant's
 * entry as that person, the way their own Leave would.
 */
export async function endDocumentSessions(docId: string): Promise<void> {
  const api = process.env.PLATFORM_API_URL ?? 'http://localhost:13001';
  type Sess = { sessionId: string; status: string; participants?: { userId: string; participantId: string }[] };
  let sessions: Sess[] = [];
  try {
    const r = await fetch(`${api}/api/video/sessions/document/${encodeURIComponent(docId)}`, { headers: { Authorization: `Bearer ${devToken('dev-connor')}` } });
    sessions = r.ok ? (((await r.json()) as { sessions?: Sess[] }).sessions ?? []) : [];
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

export async function resetDocumentCall(docId: string): Promise<void> {
  await endDocumentSessions(docId);
  const sfu = process.env.SFU_BASE_URL ?? 'http://localhost:3901';
  const admin = process.env.SFU_ADMIN_TOKEN ?? 'admin';
  for (const lobby of [docId, `doc:${docId}`]) {
    try {
      const res = await fetch(`${sfu}/api/sessions/by-lobby/${encodeURIComponent(lobby)}`, { headers: { Authorization: `Bearer ${admin}` } });
      const body = res.ok ? ((await res.json()) as { sessionId?: string }) : {};
      if (body.sessionId) {
        await fetch(`${sfu}/api/sessions/${encodeURIComponent(body.sessionId)}/end`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${admin}` },
          body: JSON.stringify({ hard: true, reason: 'document-call e2e reset' }),
        });
      }
    } catch { /* SFU unreachable: the spec fails on its own */ }
  }
  try {
    const redis = createRedisClient({ url: process.env.REDIS_URL ?? 'redis://localhost:16379' });
    redis.on('error', () => {});
    await redis.connect();
    try {
      const doomed: string[] = Object.values(PEOPLE).flatMap((p) => [`call:invites:user:${p.id}`, `call:user:${p.id}`]);
      // The document → call index (lane C): a stale entry re-offers the old call.
      doomed.push(`call:lobby:${docId}`, `call:lobby:doc:${docId}`);
      // Every call the five people are in (what pops "Reconnect to your call?").
      const callIds = new Set<string>();
      for (const p of Object.values(PEOPLE)) for (const id of await redis.sMembers(`call:user:${p.id}`)) callIds.add(id);
      for (const callId of callIds) {
        for await (const more of redis.scanIterator({ MATCH: `call:*${callId}*`, COUNT: 1000 })) {
          doomed.push(...([] as string[]).concat(more as unknown as string[]));
        }
      }
      for await (const keys of redis.scanIterator({ MATCH: 'call:meta:*', COUNT: 500 })) {
        for (const key of ([] as string[]).concat(keys as unknown as string[])) {
          const doc = await redis.hGet(key, 'documentId');
          if (doc !== docId) continue;
          const callId = key.slice('call:meta:'.length);
          for await (const more of redis.scanIterator({ MATCH: `call:*${callId}*`, COUNT: 500 })) {
            doomed.push(...([] as string[]).concat(more as unknown as string[]));
          }
        }
      }
      if (doomed.length) await redis.del(doomed);
    } finally {
      await redis.quit();
    }
  } catch { /* Redis unreachable */ }
}

export interface OpenOptions {
  docId: string;
  theme?: Theme;
  viewport?: Viewport;
  /** Fake camera + mic granted (default true). False = a context with no media permission. */
  media?: boolean;
  baseUrl?: string;
}

/** One person, one isolated context, on a document page, themed. */
export class DocumentCall {
  constructor(public readonly page: Page, public readonly person: Person, public readonly context: BrowserContext) {}

  static async open(browser: Browser, person: Person, opts: OpenOptions): Promise<DocumentCall> {
    const theme = opts.theme ?? 'light';
    const media = opts.media ?? true;
    const context = await browser.newContext({
      viewport: opts.viewport ?? VIEWPORTS[0],
      permissions: media ? ['camera', 'microphone'] : [],
    });
    await context.addInitScript((t) => {
      try { localStorage.setItem('wsg-theme', t); localStorage.setItem('documents:rail:groupBy', 'folders'); } catch { /* default */ }
      document.documentElement?.setAttribute('data-theme', t);
    }, theme);
    if (media) await installFakeCamera(context, { label: person.as.toUpperCase() });
    const page = await context.newPage();
    // A leftover call pops the modal "Reconnect to your call?"; dismiss it.
    await page.addLocatorHandler(page.getByRole('dialog').filter({ hasText: 'Reconnect to your call?' }), async (d) => {
      await d.getByRole('button', { name: 'Dismiss' }).click().catch(() => {});
    }, { noWaitAfter: true });
    const dc = new DocumentCall(page, person, context);
    await dc.goto(opts.docId, opts.baseUrl);
    await page.evaluate((t) => document.documentElement.setAttribute('data-theme', t), theme);
    return dc;
  }

  async goto(docId: string, baseUrl = BASE): Promise<void> {
    await this.page.goto(`${baseUrl}/documents/${encodeURIComponent(docId)}?as=${this.person.as}`, { waitUntil: 'domcontentloaded' });
    await this.page.waitForSelector('[data-testid="connected-indicator"]', { timeout: 20_000 }).catch(() => {});
    await this.page.locator('.ProseMirror').first().waitFor({ timeout: 25_000 });
  }

  async dispose(): Promise<void> { await this.context.close().catch(() => {}); }

  /** A §7 test id; `.first()` because a surface may be mounted twice in transitions. */
  id(testId: string): Locator { return this.page.getByTestId(testId).first(); }

  /** The checkbox a test id names — on the <input> itself or inside a row. */
  checkbox(testId: string): Locator {
    const t = `[data-testid="${testId}"]`;
    return this.page.locator(`input${t}, ${t}[role="checkbox"], ${t} input[type="checkbox"], ${t} [role="checkbox"]`).first();
  }

  /** The text field a test id names — the <textarea>/<input> itself or inside it. */
  field(testId: string): Locator {
    const t = `[data-testid="${testId}"]`;
    return this.page.locator(`textarea${t}, input${t}, ${t} textarea, ${t} input`).first();
  }

  // ── start drawer (01) ────────────────────────────────────────────────────
  get drawer(): Locator { return this.id('start-call-drawer'); }

  async openStartDrawer(): Promise<void> {
    await this.id('page-call-button').click();
    await expect(this.drawer).toBeVisible();
  }

  async setTitle(title: string): Promise<void> {
    // EditableHeading: the pencil (`start-call-title-edit`) swaps the heading
    // for an <input> that carries the same test id; Enter commits.
    const input = this.page.locator('input[data-testid="start-call-title"]');
    if (!(await input.count())) await this.id('start-call-title-edit').click();
    await input.fill(title);
    await input.press('Enter');
    await expect(this.id('start-call-title')).toContainText(title);
  }

  /** + Add → PickerDialog: an option only selects; "Add" (confirm-dialog-confirm) commits. */
  async addDocument(title: string): Promise<void> {
    const list = this.id('start-call-documents');
    if (await list.getByText(title, { exact: true }).count()) return;
    await this.id('start-call-add-document').click();
    const picker = this.id('start-call-document-picker');
    await expect(picker).toBeVisible();
    await picker.locator('[data-testid^="start-call-document-picker-option-"]').filter({ hasText: title }).first().click();
    await this.id('confirm-dialog-confirm').click();
    await expect(list.getByText(title, { exact: true })).toBeVisible();
  }

  collaborator(userId: string): Locator { return this.id(`start-call-collaborator-${userId}`); }

  async setCollaborator(userId: string, checked: boolean): Promise<void> {
    const box = this.checkbox(`start-call-collaborator-${userId}`);
    if ((await box.isChecked()) !== checked) await box.click();
    await expect(box).toBeChecked({ checked });
  }

  async setMedia(mode: 'Video' | 'Audio'): Promise<void> {
    await this.id('start-call-media').getByRole('radio', { name: mode })
      .or(this.id('start-call-media').getByRole('button', { name: mode }))
      .or(this.id('start-call-media').getByRole('tab', { name: mode }))
      .first().click();
  }

  async fillStartDrawer(opts: { title?: string; docs?: string[]; invite?: string[]; message?: string; ring?: boolean } = {}): Promise<void> {
    await this.openStartDrawer();
    await this.setTitle(opts.title ?? CALL_TITLE);
    for (const d of opts.docs ?? [BRIEF_TITLE]) await this.addDocument(d);
    for (const u of opts.invite ?? []) await this.setCollaborator(u, true);
    await this.field('start-call-message').fill(opts.message ?? CALL_MESSAGE);
    const ring = this.checkbox('start-call-ring');
    if ((await ring.isChecked()) !== (opts.ring ?? true)) await ring.click();
  }

  async startCall(opts: Parameters<DocumentCall['fillStartDrawer']>[0] = {}): Promise<void> {
    await this.fillStartDrawer(opts);
    await this.id('start-call-submit').click();
    await expect(this.dock).toBeVisible({ timeout: 25_000 });
    await expect(this.drawer).toBeHidden();
  }

  // ── dock (02) ────────────────────────────────────────────────────────────
  get dock(): Locator { return this.id('call-dock'); }
  tile(userId: string): Locator { return this.id(`call-tile-${userId}`); }

  async waitForTiles(userIds: string[], timeout = 30_000): Promise<void> {
    for (const u of userIds) await expect(this.tile(u)).toBeVisible({ timeout });
  }

  /** True once the tile's <video> has decoded frames (not an avatar tile). */
  async tileHasFrames(userId: string): Promise<boolean> {
    return this.page.evaluate((sel) => {
      const v = document.querySelector(`${sel} video`) as HTMLVideoElement | null;
      return !!v && v.videoWidth > 0 && v.readyState >= 2;
    }, `[data-testid="call-tile-${userId}"]`);
  }

  /** Mean max−min RGB spread of the tile's current frame; −1 without frames. */
  async channelSpread(userId: string): Promise<number> {
    return this.page.evaluate((sel) => {
      const video = document.querySelector(`${sel} video`) as HTMLVideoElement | null;
      if (!video || video.videoWidth === 0) return -1;
      const w = 64; const h = 36;
      const c = document.createElement('canvas'); c.width = w; c.height = h;
      const ctx = c.getContext('2d'); if (!ctx) return -1;
      ctx.drawImage(video, 0, 0, w, h);
      const { data } = ctx.getImageData(0, 0, w, h);
      let total = 0;
      for (let i = 0; i < data.length; i += 4) total += Math.max(data[i], data[i + 1], data[i + 2]) - Math.min(data[i], data[i + 1], data[i + 2]);
      return total / (w * h);
    }, `[data-testid="call-tile-${userId}"]`);
  }

  async isPressed(testId: string): Promise<boolean | null> {
    const el = this.id(testId);
    const own = await el.getAttribute('aria-pressed');
    const v = own ?? (await el.locator('[aria-pressed]').first().getAttribute('aria-pressed').catch(() => null));
    return v == null ? null : v === 'true';
  }

  async setMic(on: boolean): Promise<void> { await this.toggleTo('call-dock-mic', on); }
  async setCamera(on: boolean): Promise<void> { await this.toggleTo('call-dock-camera', on); }
  /**
   * Flip a device toggle to `on`. The dock's controls are disabled (and read
   * "off") while the call connects, so first wait until the button is enabled
   * and shows the settled state — the opposite of `on` — then click once.
   */
  async toggleTo(testId: string, on: boolean): Promise<void> {
    const btn = this.page.locator(`button[data-testid="${testId}"], [data-testid="${testId}"] button[aria-pressed]`).first();
    await expect(btn).toBeEnabled({ timeout: 20_000 });
    await expect.poll(() => this.isPressed(testId), { timeout: 15_000 }).not.toBeNull();
    // Settled on the opposite state (e.g. camera really on before turning it off).
    await expect.poll(() => this.isPressed(testId), { timeout: 10_000 }).toBe(!on).catch(() => {});
    if ((await this.isPressed(testId)) !== on) await btn.click();
    await expect.poll(() => this.isPressed(testId)).toBe(on);
  }

  async leave(opts: { endForEveryone?: boolean } = {}): Promise<void> {
    await this.id('call-dock-leave').click();
    const endAll = this.page.getByRole('button', { name: 'End for everyone' });
    const leave = this.page.getByRole('button', { name: /^Leave$/ }).last();
    if (await endAll.isVisible().catch(() => false)) await (opts.endForEveryone ? endAll : leave).click();
  }

  get followBar(): Locator { return this.id('follow-bar'); }

  // ── incoming (05/05b) ────────────────────────────────────────────────────
  get popover(): Locator { return this.id('incoming-call-popover'); }

  /** The popover defaults to camera off (mockup 05); `camera` turns it on before joining. */
  async acceptIncoming(opts: { camera?: boolean } = {}): Promise<void> {
    await expect(this.popover).toBeVisible({ timeout: 25_000 });
    if (opts.camera ?? true) await this.toggleTo('incoming-call-camera', true);
    await this.id('incoming-call-join').click();
    await expect(this.dock).toBeVisible({ timeout: 25_000 });
  }

  async declineIncoming(): Promise<void> {
    await expect(this.popover).toBeVisible({ timeout: 25_000 });
    await this.id('incoming-call-decline').click();
    await expect(this.popover).toBeHidden();
  }

  // ── side panel (06) ──────────────────────────────────────────────────────
  get panel(): Locator { return this.id('document-call-panel'); }
  personRow(userId: string): Locator { return this.id(`call-person-${userId}`); }

  async openPanel(): Promise<void> {
    if (await this.panel.isVisible().catch(() => false)) return;
    await this.id('call-dock-people').click();
    await expect(this.panel).toBeVisible();
  }
  async closePanel(): Promise<void> {
    if (await this.panel.isVisible().catch(() => false)) await this.id('call-panel-close').click();
  }

  async follow(userId: string): Promise<void> {
    await this.openPanel();
    await this.id(`call-person-menu-${userId}`).click();
    await this.page.getByRole('menuitem', { name: /^follow$/i }).first().click();
    await expect(this.followBar).toBeVisible();
  }

  async present(): Promise<void> {
    await this.openPanel();
    await this.id('call-present').click();
    await expect(this.id('call-present')).toContainText('Stop presenting');
  }

  // ── settings (03b / 04) ──────────────────────────────────────────────────
  get settings(): Locator { return this.id('call-settings-drawer'); }

  async openSettings(tab: 'audio-video' | 'effects' | 'captions' = 'audio-video'): Promise<void> {
    await this.id('call-dock-settings').click();
    await expect(this.settings).toBeVisible();
    await this.id(`call-settings-tab-${tab}`).click();
  }

  // ── editor ───────────────────────────────────────────────────────────────
  async caretInHeading(text: string): Promise<void> {
    const h = this.page.locator('.ProseMirror h1, .ProseMirror h2, .ProseMirror h3').filter({ hasText: text }).first();
    await h.click();
    await this.page.keyboard.press('End');
  }

  // ── cross-cutting checks ─────────────────────────────────────────────────
  async horizontalOverflow(): Promise<boolean> {
    return this.page.evaluate(() => document.documentElement.scrollWidth > window.innerWidth);
  }

  /** No call surface may force its own dark theme (SPEC §1). */
  async surfacesForcingDark(): Promise<string[]> {
    return this.page.evaluate(() => {
      const ids = ['start-call-drawer', 'call-dock', 'call-settings-drawer', 'incoming-call-popover', 'document-call-panel'];
      const out: string[] = [];
      for (const id of ids) {
        const el = document.querySelector(`[data-testid="${id}"]`);
        if (!el) continue;
        if (el.closest('[data-theme="dark"]') && el.closest('[data-theme="dark"]') !== document.documentElement) out.push(id);
      }
      return out;
    });
  }
}

/** Open several people at once on the same document. */
export async function openPeople(browser: Browser, people: Person[], opts: OpenOptions): Promise<DocumentCall[]> {
  return Promise.all(people.map((p) => DocumentCall.open(browser, p, opts)));
}

/**
 * The shared call scene (mockup 02): connor starts the call ringing Alice,
 * Frank and Bob; all three accept.
 */
export async function startFourPersonCall(browser: Browser, opts: OpenOptions): Promise<{
  connor: DocumentCall; alice: DocumentCall; frank: DocumentCall; bob: DocumentCall; all: DocumentCall[];
}> {
  await resetDocumentCall(opts.docId);
  const [connor, alice, frank, bob] = await openPeople(browser, [PEOPLE.connor, PEOPLE.alice, PEOPLE.frank, PEOPLE.bob], opts);
  await connor.startCall({ invite: [PEOPLE.alice.id, PEOPLE.frank.id, PEOPLE.bob.id] });
  for (const u of [alice, frank, bob]) await u.acceptIncoming();
  await connor.waitForTiles([PEOPLE.alice.id, PEOPLE.frank.id, PEOPLE.bob.id]);
  return { connor, alice, frank, bob, all: [connor, alice, frank, bob] };
}
