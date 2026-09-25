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
};
