// e2e/tests/calls/composer-under-shelf.spec.ts
//
// One composer under a docked call (docs/design/composer/ONE-COMPOSER-PLAN.md
// "Done means"): with a call docked, the shelf sits flush above the composer on
// the DM and on a document page, and the composer keeps its idle-row ↔ card
// behaviour under it — the shelf node neither moves off the composer's top edge
// nor remounts while the composer expands and folds back.
//
// Screenshots go to docs/design/composer/verify/ when COMPOSER_VERIFY_SHOTS=1.

import { expect, test, type Page, type Browser } from '@playwright/test';
import path from 'path';
import { installFakeCamera } from '../../fixtures/fakeCamera';
import { Hangout } from '../../page-objects';
import { DocumentCall, PEOPLE, resetDocumentCall } from '../../page-objects/DocumentCall';

const BASE = process.env.PLAYWRIGHT_BASE_URL ?? 'http://localhost:15174';
const SHOTS = process.env.COMPOSER_VERIFY_SHOTS === '1';
const OUT = path.resolve(__dirname, '..', '..', '..', 'docs', 'design', 'composer', 'verify');
const SHELF = '[data-testid="hangout-overlay"][data-chrome="shelf"]';
const VPS = [{ width: 1280, height: 720 }, { width: 1640, height: 960 }];
const THEMES = ['light', 'dark'] as const;

async function person(browser: Browser, as: 'alice' | 'bob') {
  const context = await browser.newContext({ viewport: VPS[0], permissions: ['camera', 'microphone'] });
  await installFakeCamera(context, { label: as.toUpperCase() });
  const page = await context.newPage();
  await page.addLocatorHandler(page.getByRole('dialog').filter({ hasText: 'Reconnect to your call?' }), async (d) => {
    await d.getByRole('button', { name: 'Dismiss' }).click().catch(() => {});
  }, { noWaitAfter: true });
  return { page, context };
}

async function setLook(page: Page, theme: string, vp: { width: number; height: number }) {
  await page.setViewportSize(vp);
  await page.evaluate((t) => { try { localStorage.setItem('wsg-theme', t); } catch { /* fine */ } document.documentElement.setAttribute('data-theme', t); }, theme);
  await page.waitForTimeout(500);
}

/** Shelf bottom vs composer top, the composer's collapsed flag, and whether the shelf node is the one we tagged. */
async function geometry(page: Page, shelfSel: string, composerSel: string, surfaceId: string) {
  return page.evaluate(([shelfSel, composerSel, surfaceId]) => {
    const shelf = document.querySelector(shelfSel) as (HTMLElement & { __verifyTag?: number }) | null;
    const comp = document.querySelector(composerSel);
    const surface = document.querySelector(`[data-testid="${surfaceId}"]`);
    if (!shelf || !comp) return null;
    const s = shelf.getBoundingClientRect(); const c = comp.getBoundingClientRect();
    if (shelf.__verifyTag === undefined) shelf.__verifyTag = 1;
    return { gap: Math.round(c.top - s.bottom), shelfTop: Math.round(s.top), shelfH: Math.round(s.height), composerH: Math.round(c.height),
      collapsed: surface?.getAttribute('data-collapsed'), sameNode: shelf.__verifyTag === 1 };
  }, [shelfSel, composerSel, surfaceId] as const);
}

async function shot(page: Page, sel: string, name: string) {
  if (!SHOTS) return;
  const r = (await page.locator(sel).first().boundingBox())!;
  const vp = page.viewportSize()!;
  const y = Math.max(0, r.y - 330), x = Math.max(0, r.x - 16);
  await page.screenshot({ path: path.join(OUT, `${name}.png`), clip: { x, y, width: Math.min(vp.width - x, r.width + 32), height: Math.min(vp.height - y, vp.height) } });
}

/** Idle → focus (expands) → blur (folds): the shelf stays flush and is the same node throughout. */
async function exercise(page: Page, o: { shelf: string; composer: string; surface: string; input: string; label: string }) {
  await page.locator(`[data-testid="${o.input}"]`).evaluate((e) => (e as HTMLElement).blur());
  await expect.poll(async () => (await geometry(page, o.shelf, o.composer, o.surface))?.collapsed, { message: `${o.label} idle` }).toBe('true');
  const idle = (await geometry(page, o.shelf, o.composer, o.surface))!;
  expect(Math.abs(idle.gap), `${o.label} idle: shelf flush above composer (gap ${idle.gap})`).toBeLessThanOrEqual(12);
  await shot(page, o.composer, `${o.label}-idle`);
  await page.locator(`[data-testid="${o.input}"]`).click();
  await expect.poll(async () => (await geometry(page, o.shelf, o.composer, o.surface))?.collapsed, { message: `${o.label} focus` }).toBe('false');
  const open = (await geometry(page, o.shelf, o.composer, o.surface))!;
  expect(Math.abs(open.gap - idle.gap), `${o.label} expanded: gap unchanged (${idle.gap} → ${open.gap})`).toBeLessThanOrEqual(1);
  expect(open.sameNode, `${o.label} expanded: shelf not remounted`).toBe(true);
  expect(open.composerH).toBeGreaterThan(idle.composerH);
  await shot(page, o.composer, `${o.label}-expanded`);
  await page.locator(`[data-testid="${o.input}"]`).evaluate((e) => (e as HTMLElement).blur());
  await expect.poll(async () => (await geometry(page, o.shelf, o.composer, o.surface))?.collapsed, { message: `${o.label} folds` }).toBe('true');
  const back = (await geometry(page, o.shelf, o.composer, o.surface))!;
  expect(back.sameNode, `${o.label} folded: shelf not remounted`).toBe(true);
  expect(Math.abs(back.gap - idle.gap)).toBeLessThanOrEqual(1);
  return { idle, open, back };
}

test.describe('composer under a docked call', () => {
  test.setTimeout(240_000);

  test('DM alice ↔ bob: shelf flush above the ContextComposer, collapse/expand under it', async ({ browser }) => {
    const alice = await person(browser, 'alice');
    const bob = await person(browser, 'bob');
    try {
      await alice.page.goto(`${BASE}/social/chat/dm/dev-bob?as=alice`);
      await bob.page.goto(`${BASE}/social/chat/dm/dev-alice?as=bob`);
      for (const u of [alice, bob]) await u.page.getByTestId('chat-panel-composer-slot').waitFor({ timeout: 25_000 });
      await alice.page.getByTestId('dm-thread-video-call').click();
      await new Hangout(bob.page).acceptIncomingCall();
      for (const u of [alice, bob]) await u.page.locator(SHELF).waitFor({ state: 'attached', timeout: 20_000 });
      await expect(alice.page.getByTestId('call-dock-meta')).toHaveText(/2 people/, { timeout: 20_000 });
      for (const theme of THEMES) for (const vp of VPS) {
        await setLook(alice.page, theme, vp);
        const r = await exercise(alice.page, { shelf: '[data-testid="chat-panel-dock-slot"]', composer: '[data-testid="composer"]', surface: 'rich-chat-surface', input: 'rich-chat-surface-input', label: `call-dm-${theme}-${vp.width}x${vp.height}` });
        console.log(`dm ${theme} ${vp.width}x${vp.height}`, JSON.stringify(r));
      }
      await new Hangout(alice.page).hangUp().catch(() => {});
    } finally {
      await Promise.allSettled([alice.context.close(), bob.context.close()]);
    }
  });

  test('document page: call dock flush above the ContextComposer, collapse/expand under it', async ({ browser }) => {
    const docId = process.env.COMPOSER_VERIFY_DOC;
    test.skip(!docId, 'COMPOSER_VERIFY_DOC not set');
    await resetDocumentCall(docId!);
    const alice = await DocumentCall.open(browser, PEOPLE.alice, { docId: docId!, viewport: VPS[0] });
    try {
      await alice.page.goto(`${BASE}/documents/${docId}?type=page&as=alice`);
      await alice.page.getByTestId('page-composer-input').waitFor({ timeout: 25_000 });
      await alice.startCall({ title: 'Composer verify call', docs: [], invite: [], ring: false });
      for (const theme of THEMES) for (const vp of VPS) {
        await setLook(alice.page, theme, vp);
        const r = await exercise(alice.page, { shelf: '[data-testid="call-dock"]', composer: '[data-testid="page-composer-dock"]', surface: 'page-composer', input: 'page-composer-input', label: `call-doc-${theme}-${vp.width}x${vp.height}` });
        console.log(`doc ${theme} ${vp.width}x${vp.height}`, JSON.stringify(r));
      }
      await alice.leave({ endForEveryone: true }).catch(() => {});
    } finally {
      await alice.dispose();
      await resetDocumentCall(docId!).catch(() => {});
    }
  });
});
