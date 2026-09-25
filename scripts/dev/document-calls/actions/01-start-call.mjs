// Mockup 01 — Start a call. As connor: open the drawer from the page header,
// title "Auth architecture review", Migration brief added, Alice and Frank
// ticked, the message typed. Presence as drawn: Alice and Bob online (open on
// the document), Carol open and idle ("Away": fake clock past RM's 2-min idle timer), Frank
// offline (no context).
import { armMedia, docIdOf, fillStartDrawer, openAs, resetDocumentCall, USERS } from '../lib.mjs';

export default async (page) => {
  await resetDocumentCall(docIdOf(page));
  await armMedia(page, 'CONNOR');
  await Promise.all([openAs(page, USERS.alice), openAs(page, USERS.bob), openAs(page, USERS.carol, { away: true })]);
  await fillStartDrawer(page, { invite: [USERS.alice.id, USERS.frank.id] });
  // Presence as drawn. The contexts are connected (their avatars are in the
  // page head); if the drawer still reads otherwise that is the app's mapping,
  // not the scene — say so and keep the shot.
  const want = { [USERS.alice.id]: 'online', [USERS.bob.id]: 'online', [USERS.frank.id]: 'offline', [USERS.carol.id]: 'away' };
  const deadline = Date.now() + 15_000;
  let got = {};
  // Back to the top of the drawer for the shot (filling it scrolled the body
  // down to Message at 1280).
  const top = () => page.evaluate(() => {
    const d = document.querySelector('[data-testid="start-call-drawer"]');
    if (!d) return;
    for (const el of [d, ...d.querySelectorAll('*')]) if (el.scrollTop > 0) el.scrollTop = 0;
  });
  await top();
  do {
    got = {};
    for (const id of Object.keys(want)) got[id] = await page.locator(`[data-testid="start-call-collaborator-${id}"]`).getAttribute('data-presence').catch(() => null);
    if (Object.keys(want).every((id) => got[id] === want[id])) { await top(); return; }
    await page.waitForTimeout(500);
  } while (Date.now() < deadline);
  await top();
  console.error(`01 presence: drawer reads ${JSON.stringify(got)}, mockup ${JSON.stringify(want)}`);
};
