// frontend/src/utils/clipboard.ts
//
// Copying text, and knowing whether it worked.
//
// `void navigator.clipboard?.writeText(url)` fails silently in two ordinary
// situations: the API is absent (any page not served over https or localhost,
// and jsdom), and the write is rejected (the browser refusing permission, or
// the document not being focused). Both leave the user pressing "Copy link"
// and later pasting whatever they copied an hour ago.
//
// Worse, the chat surfaces followed that call with an unconditional
// `toast('Link copied.')` — a success message printed before anyone knew, and
// regardless of the answer. A product that says it did something it did not do
// is worse than one that stays quiet.
//
// `DocumentListPage` already had this right; this is that logic in one place
// so the next caller cannot get it wrong.

/** Why a copy did not happen — the two cases behave identically to the user. */
export type CopyFailure = 'unavailable' | 'refused';

export type CopyResult = { ok: true } | { ok: false; reason: CopyFailure };

/** The one sentence to show for either failure. They are not worth telling apart. */
export const COPY_FAILED_MESSAGE = 'This browser would not give the page clipboard access.';

export async function copyText(text: string): Promise<CopyResult> {
  const clip = typeof navigator !== 'undefined' ? navigator.clipboard : undefined;
  if (!clip?.writeText) return { ok: false, reason: 'unavailable' };
  try {
    await clip.writeText(text);
    return { ok: true };
  } catch {
    return { ok: false, reason: 'refused' };
  }
}
