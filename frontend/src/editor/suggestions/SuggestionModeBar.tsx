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
// It renders uic's SegmentedControl rather than uic's SuggestionModeControl
// because the latter ships in the same change and is not in the installed
// ui-components dist yet. Swap the body for `<SuggestionModeControl />` on the
// next uic repin; the props line up deliberately.

import { SegmentedControl } from '@connorhoehn/ui-components';

import type { ViewMode } from '../../types/document';
import { authoringModeOf, transitionTo, type AuthoringMode } from './authoringMode';
import { useSuggestionModeOptional } from './SuggestionModeContext';

const OPTIONS: { value: AuthoringMode; label: string; hint: string }[] = [
  { value: 'editing', label: 'Editing', hint: 'Your changes go straight into the document.' },
  {
    value: 'suggesting',
    label: 'Suggesting',
    hint: 'Your changes become proposals other people accept or reject.',
  },
  { value: 'viewing', label: 'Viewing', hint: 'Read the document without changing it.' },
];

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
  const options = OPTIONS.filter((o) => o.value !== 'viewing' || onViewModeChange).map((o) => ({
    label: o.label,
    value: o.value,
  }));
  const active = OPTIONS.find((o) => o.value === mode);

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
    <span
      data-testid={testId}
      data-mode={mode}
      title={active?.hint}
      className="inline-flex items-center gap-2"
    >
      <SegmentedControl
        options={options}
        value={mode}
        size="sm"
        onChange={(next) => choose(next as AuthoringMode)}
      />
      {openCount !== null && openCount > 0 && (
        <span
          data-testid={`${testId}-count`}
          className="rounded-full bg-surface-inset px-2 py-0.5 text-xs tabular-nums text-text-secondary"
        >
          {openCount === 1 ? '1 suggestion' : `${openCount} suggestions`}
        </span>
      )}
    </span>
  );
}
