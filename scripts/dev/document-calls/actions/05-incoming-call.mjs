// Mockup 05 — Incoming call, as alice (the compare page). Connor's context
// starts the call ringing Alice and Frank; Frank accepts so the popover reads
// "3 people in the call". The popover is left ringing for the shot.
import { armMedia, docIdOf, need, openAs, resetDocumentCall, startCall, acceptIncoming, USERS } from '../lib.mjs';

export async function incomingScene(page) {
  await resetDocumentCall(docIdOf(page));
  await armMedia(page, 'ALICE');
  const [connor, frank] = await Promise.all([openAs(page, USERS.connor), openAs(page, USERS.frank)]);
  await startCall(connor, { invite: [USERS.alice.id, USERS.frank.id] });
  await acceptIncoming(frank);
  const pop = await need(page, 'incoming-call-popover', { surface: 'incoming popover', timeout: 25_000 });
  await need(page, 'incoming-call-participants', { surface: 'incoming popover' });
  return { connor, frank, pop };
}

export default async (page) => { await incomingScene(page); };
