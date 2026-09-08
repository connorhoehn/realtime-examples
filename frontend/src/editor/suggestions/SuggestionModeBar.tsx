// frontend/src/editor/suggestions/SuggestionModeBar.tsx
//
// The control that was missing: a way for a person to turn suggestion mode on.
//
// Everything under it — the transaction rewrite, the marks, accept/reject —
// has worked and been tested since the feature was built. What did not exist
// was any way to reach it: `SuggestionModeProvider` was mounted, `enabled`
// started false, and nothing ever called `setEnabled`. The mode was reachable
// only from a keyboard shortcut nobody was told about (Mod-Shift-E) or from an
// AI proposal turning it on for the duration of one apply.
//
// Drop this anywhere inside the provider. It takes the document's own view mode
// so the two axes stay in step — see authoringMode.ts for why they are two.
//
// ## What is here and what is in the library
//
// The pill itself is uic's `SuggestionModeControl`. It used to be a local
// re-composition of `SegmentedControl` plus a count chip, because the library
// component shipped in the same change and was not in the installed dist; it is
// now (verified in the pinned build, exported from the `/doc-editor` entry with
// types), so the swap that comment asked for has happened and the duplicate
// segment list, hint copy and count chip are gone.
//
// What stays here is the half the library must NOT know: reading the suggestion
// provider, hiding the control where there is no suggestion machinery, and the
// two-axis mapping between Editing/Suggesting/Viewing and this app's
// (ViewMode, suggestion-enabled) pair — including the order the two are
// written in, which is load-bearing. The library component is presentational
// and knows nothing about ProseMirror; that is the seam.

import { SuggestionModeControl } from '@connorhoehn/ui-components/doc-editor';

import type { ViewMode } from '../../types/document';
import { authoringModeOf, transitionTo, type AuthoringMode } from './authoringMode';
import { useSuggestionModeOptional } from './SuggestionModeContext';

export interface SuggestionModeBarProps {
  /** The document's current surface. */
  viewMode: ViewMode;
  /** Switch surface. Omit and the Viewing segment is hidden rather than dead. */
  onViewModeChange?: (mode: ViewMode) => void;
  /**
   * Hidden entirely when the document cannot be edited — finalized, or the
   * reader has no write access. A pill offering "Suggesting" over a document
   * that refuses every keystroke is worse than no pill.
   */
  canEdit?: boolean;
  /** Open suggestion count, shown beside the pill. */
  openCount?: number | null;
  'data-testid'?: string;
}

export default function SuggestionModeBar({
  viewMode,
  onViewModeChange,
  canEdit = true,
  openCount = null,
  'data-testid': testId = 'suggestion-mode-bar',
}: SuggestionModeBarProps) {
  const ctx = useSuggestionModeOptional();

  // No provider means no suggestion machinery on this surface. Rendering a
  // disabled pill would imply the feature exists here and is merely off.
  if (!ctx || !canEdit) return null;

  const mode = authoringModeOf(viewMode, ctx.enabled);

  const choose = (next: AuthoringMode) => {
    if (next === mode) return;
    const target = transitionTo(next, viewMode);
    // Surface first, then tracking. The other order flips suggestion mode on
    // editors that are about to unmount, and the ones that mount in their place
    // read `enabled` at registration — so doing it this way is both correct and
    // one fewer command per section.
    if (target.viewMode !== viewMode) onViewModeChange?.(target.viewMode);
    if (target.suggesting !== ctx.enabled) ctx.setEnabled(target.suggesting);
  };

  return (
    <SuggestionModeControl
      mode={mode}
      onModeChange={choose}
      // A host with nowhere to switch to gets no Viewing segment, rather than a
      // segment that silently does nothing.
      showViewing={Boolean(onViewModeChange)}
      openCount={openCount}
      data-testid={testId}
    />
  );
}
