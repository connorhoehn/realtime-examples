// Mockup 05 — Incoming call, as alice (the compare page). Connor's context
// starts the call ringing Alice, Frank and Bob; Frank and Bob accept, so the
// popover counts the three people actually in the call (CH, FD, BM — the
// mockup's AC is a mockup inconsistency: the viewer is never counted).
// The popover is left ringing for the shot.
import { armMedia, docIdOf, need, openAs, resetDocumentCall, startCall, acceptIncoming, USERS, waitText } from '../lib.mjs';

export async function incomingScene(page) {
  await resetDocumentCall(docIdOf(page));
  await armMedia(page, 'ALICE');
  const [connor, frank, bob] = await Promise.all([openAs(page, USERS.connor), openAs(page, USERS.frank), openAs(page, USERS.bob)]);
  await startCall(connor, { invite: [USERS.alice.id, USERS.frank.id, USERS.bob.id] });
  await acceptIncoming(frank);
  await acceptIncoming(bob);
  const pop = await need(page, 'incoming-call-popover', { surface: 'incoming popover', timeout: 25_000 });
  await need(page, 'incoming-call-participants', { surface: 'incoming popover' }).catch(() => {});
  // Wait for Bob's accept to reach Alice's count (the roster push lags his dock).
  await waitText(pop, /3 (people )?in (the )?call/, 'incoming count', 10_000)
    .catch((e) => console.error(`05 count: ${e.message}`));
  return { connor, frank, bob, pop };
}

export default async (page) => { await incomingScene(page); };
