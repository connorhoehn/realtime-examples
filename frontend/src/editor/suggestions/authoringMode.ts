// frontend/src/editor/suggestions/authoringMode.ts
//
// The mapping between Google Docs' Editing / Suggesting / Viewing and the two
// pieces of state this app already has.
//
// This is the whole design decision of the feature, so it lives on its own,
// with the tests that pin it, rather than being buried in a component.
//
// The temptation is to add 'suggesting' as a fourth `ViewMode`. It is the wrong
// shape. `ViewMode` answers "which surface am I looking at" — the editor, the
// acknowledgement workflow, the reader. Suggesting answers a DIFFERENT question,
// "what does my typing do", and the answer only exists at all on the editor
// surface. Two axes, not one list:
//
//     ViewMode 'editor'  + suggestion mode OFF  ->  Editing
//     ViewMode 'editor'  + suggestion mode ON   ->  Suggesting
//     ViewMode 'reader'                          ->  Viewing
//     ViewMode 'ack'                             ->  (its own workflow; the
//                                                     control stands down)
//
// Collapsing them into one enum would make "Suggesting" and "Reader" mutually
// exclusive states of the same variable, and then leaving suggesting mode would
// have no defined destination — the bug being avoided is a pill that reads
// "Suggesting" over a read-only document.

import type { ViewMode } from '../../types/document';

/** What the reader's typing currently does. Mirrors uic's SuggestionModeControl. */
export type AuthoringMode = 'editing' | 'suggesting' | 'viewing';

/** The pill's position, derived from the two real pieces of state. */
export function authoringModeOf(viewMode: ViewMode, suggesting: boolean): AuthoringMode {
  if (viewMode === 'reader') return 'viewing';
  // 'ack' is a review workflow, not an authoring mode. It reports as editing
  // rather than inventing a fourth value nothing else understands; hosts that
  // care hide the control in that mode.
  return suggesting ? 'suggesting' : 'editing';
}

/** What choosing `next` has to write back. Both fields, always — see below. */
export interface AuthoringModeTransition {
  viewMode: ViewMode;
  suggesting: boolean;
}

/**
 * The state both axes must reach for `next` to be true.
 *
 * Always returns BOTH values rather than a partial patch, because every
 * interesting transition changes both. Going Viewing -> Suggesting has to leave
 * the reader AND turn tracking on; returning `{ suggesting: true }` alone would
 * leave the pill saying "Suggesting" over a document nobody can type in. A
 * caller compares against what it already has and writes only what moved.
 */
export function transitionTo(next: AuthoringMode, current: ViewMode): AuthoringModeTransition {
  switch (next) {
    case 'viewing':
      return { viewMode: 'reader', suggesting: false };
    case 'suggesting':
      // From the reader, Suggesting means "let me propose changes", which
      // requires the editor surface. From 'ack' the same reasoning applies.
      return { viewMode: current === 'editor' ? current : 'editor', suggesting: true };
    case 'editing':
      return { viewMode: current === 'editor' ? current : 'editor', suggesting: false };
  }
}
