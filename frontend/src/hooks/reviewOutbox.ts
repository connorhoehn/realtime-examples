// NFR #214 — a margin verdict is durable from the click.
//
// A margin Accept / Reject resolves the marks in the editor (a Yjs transaction
// that replicates at once) and then reports the verdict to the run
// (`POST …/runs/:runId/review`), which is what settles the linked comment. If
// the tab closed between the two, the comment stayed `suggested` forever. Two
// things close that gap:
//
//   1. The POST is sent with `fetch(…, { keepalive: true })`, so the browser
//      finishes it after the page is gone.
//   2. The verdict is written HERE (localStorage) before the POST starts and
//      removed when the server answers. A page that opens the document later
//      replays whatever is left. The route is idempotent per run (the same
//      verdict again answers 200 with the record that stands, and never starts
//      a second apply), so a replay of a POST that did land is harmless.
//
// Per-viewer, best-effort storage by design: the server row is the record.

export interface PendingReview {
  documentId: string;
  suggestionKey: string;
  decision: 'accept' | 'reject';
  byName: string;
  /** Epoch ms of the click. */
  at: number;
}

const STORAGE_KEY = 'rx.pendingRunReviews.v1';
/** A verdict nobody replayed in a week is not coming back. */
const MAX_AGE_MS = 7 * 24 * 60 * 60 * 1000;

const idOf = (r: Pick<PendingReview, 'documentId' | 'suggestionKey'>) => `${r.documentId}|${r.suggestionKey}`;

function read(): PendingReview[] {
  try {
    const raw = globalThis.localStorage?.getItem(STORAGE_KEY);
    const list = raw ? (JSON.parse(raw) as PendingReview[]) : [];
    return Array.isArray(list) ? list.filter((r) => r && typeof r.suggestionKey === 'string') : [];
  } catch {
    return [];
  }
}

function write(list: PendingReview[]): void {
  try {
    if (list.length) globalThis.localStorage?.setItem(STORAGE_KEY, JSON.stringify(list));
    else globalThis.localStorage?.removeItem(STORAGE_KEY);
  } catch {
    // Private mode / quota: the keepalive POST is still in flight.
  }
}

/** Remember a verdict before it is sent. The first verdict for a key stands. */
export function addPendingReview(review: PendingReview): void {
  const list = read();
  if (list.some((r) => idOf(r) === idOf(review))) return;
  write([...list, review]);
}

/** Forget a verdict the server has answered (recorded, or refused for good). */
export function removePendingReview(documentId: string, suggestionKey: string): void {
  const id = idOf({ documentId, suggestionKey });
  const list = read();
  const next = list.filter((r) => idOf(r) !== id);
  if (next.length !== list.length) write(next);
}

/** The verdicts still owed for one document; expired ones are dropped. */
export function pendingReviewsFor(documentId: string, now: number = Date.now()): PendingReview[] {
  const list = read();
  const fresh = list.filter((r) => now - r.at < MAX_AGE_MS);
  if (fresh.length !== list.length) write(fresh);
  return fresh.filter((r) => r.documentId === documentId);
}

/** Did the server give a final answer (so the entry can go)? Network errors and 5xx are retried later. */
export function isFinalAnswer(err: unknown): boolean {
  const status = (err as { status?: unknown } | null)?.status;
  return typeof status === 'number' && status >= 400 && status < 500 && status !== 401 && status !== 408 && status !== 429;
}
