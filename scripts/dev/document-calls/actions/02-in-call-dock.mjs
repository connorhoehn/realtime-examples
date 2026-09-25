// Mockup 02 — In-call dock. Connor starts with Alice + Frank + Bob rung; the
// three accept; Bob turns his camera off and mutes; connor follows Alice;
// Alice's caret sits in "Session flow". No side panel open.
import { inCallScene } from '../lib.mjs';

export default async (page) => { await inCallScene(page); };
