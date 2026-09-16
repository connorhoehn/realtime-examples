// frontend/src/editor/suggestions/index.ts
//
// Word-style track changes for the collaborative document editor.
//
// Wiring it up is three things:
//
//   1. Register the extension on the editor:
//
//        useEditor({ extensions: [
//          StarterKit.configure({ history: false }),
//          Collaboration.configure({ document: ydoc, fragment }),
//          SuggestChanges.configure({ user: { id, name }, enabled: false }),
//        ]})
//
//      SuggestChanges registers the three suggestion marks itself, via Tiptap's
//      `addExtensions`. Do NOT also spread `SuggestionMarks` — Tiptap warns on
//      duplicate names instead of de-duplicating. `SuggestionMarks` stays
//      exported for tests that want to inspect the marks in isolation.
//      Without the marks in the schema the editor does not merely fail to
//      suggest, it fails to RENDER: the plugin decorates on every render and
//      throws from `getSuggestionMarks`.
//
//   2. Toggle the mode: `editor.commands.setSuggestionMode(true)` (or the
//      Switch in <SuggestionReviewPanel>, or Mod-Shift-E).
//
//   3. Resolve: `editor.commands.acceptSuggestion(id)` /
//      `rejectSuggestion(id)` / `acceptAllSuggestions()` /
//      `rejectAllSuggestions()`. All four are ordinary ProseMirror steps, so
//      they replicate through Y.js like any other edit.

// The stylesheet is imported by SuggestionModeContext, not here: nothing
// imports this barrel, so an import here reached no page. Kept out rather than
// duplicated — a second import of the same file is harmless but implies this
// module is the one that loads it, which is what went wrong the first time.

export { SuggestionDelete, SuggestionInsert, SuggestionMarks, SuggestionModify } from './marks';
export { SuggestChanges, authorSuggestionsAs, proposalAuthor } from './SuggestChanges';
export type { SuggestChangesOptions, SuggestionUser } from './SuggestChanges';

// The provider was previously unexported AND unmounted, which is why suggestion
// mode never reached a running editor despite being fully built.
export {
  SuggestionModeProvider,
  useSuggestionModeOptional,
  useDocumentSuggestions,
  CANVAS_SUGGESTION_SECTION_ID,
} from './SuggestionModeContext';
export type { SuggestionModeValue, DocumentSuggestion } from './SuggestionModeContext';

// The control that turns the whole thing on, and the document-wide review list.
// Before these, the mode was reachable only from an undocumented keyboard
// shortcut, and a reviewer had to visit each section to discover a proposal.
export { default as SuggestionModeBar } from './SuggestionModeBar';
export type { SuggestionModeBarProps } from './SuggestionModeBar';
export { default as DocumentSuggestionsPane } from './DocumentSuggestionsPane';
export type { DocumentSuggestionsPaneProps } from './DocumentSuggestionsPane';

export { authoringModeOf, transitionTo } from './authoringMode';
export type { AuthoringMode, AuthoringModeTransition } from './authoringMode';

export { listSuggestions } from './listSuggestions';
export type { SuggestionKind, SuggestionSummary } from './listSuggestions';

export {
  formatSuggestionAuthor,
  parseSuggestionAuthor,
  suggestionAuthorLabel,
} from './suggestionAuthor';
export type { SuggestionAuthor } from './suggestionAuthor';

export {
  docForViewMode,
  finalDoc,
  originalDoc,
  previewStateForViewMode,
  viewModeClassName,
  SUGGESTION_VIEW_MODES,
} from './viewModes';
export type { SuggestionViewMode } from './viewModes';

export { default as SuggestionReviewPanel } from './SuggestionReviewPanel';
export type { SuggestionReviewPanelProps } from './SuggestionReviewPanel';

export {
  bucketSuggestionDate,
  createSuggestionIdentity,
  isSuggestChangesEnabled,
  sameSuggestion,
  suggestionIdentityOf,
  suggestionKey,
  SUGGESTION_DATE_BUCKET_MS,
} from '../../vendor/prosemirror-suggest-changes';
export type { SuggestionIdentity } from '../../vendor/prosemirror-suggest-changes';
