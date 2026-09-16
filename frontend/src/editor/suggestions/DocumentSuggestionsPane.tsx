// frontend/src/editor/suggestions/DocumentSuggestionsPane.tsx
//
// Every suggestion in the DOCUMENT, in one list.
//
// `SuggestionReviewPanel` — the panel that already existed — takes ONE editor.
// That was right for the surface it was written against and wrong for a
// document, which renders N independent section editors: a reviewer would have
// had to find each section, one at a time, to discover that a change had been
// proposed in it. There is no single ProseMirror doc to read here, so the
// aggregation has to happen in the registry that knows which editor holds which
// section. That is `useDocumentSuggestions`.
//
// The list re-reads on every transaction from any registered editor, which is
// also how a REMOTE peer's suggestion gets here: y-prosemirror applies their
// update as an ordinary local transaction, so the other person's proposal shows
// up with no signalling of our own. Nothing in this file is document state —
// suggestions live in the marks, and the marks replicate through Y.js.

import { useCallback, useState } from 'react';
import { SuggestionCard, SuggestionReviewList } from '@connorhoehn/ui-components/doc-editor';

import {
  useDocumentSuggestions,
  useSuggestionModeOptional,
} from './SuggestionModeContext';
import { suggestionAuthorLabel } from './suggestionAuthor';




export interface DocumentSuggestionsPaneProps {
  /**
   * Hidden when the reader may not resolve suggestions. They still SEE them —
   * an unresolvable suggestion is still something you need to know is there.
   */
  canResolve?: boolean;
  /** Section id -> human title, for the "in <section>" line. */
  sectionTitles?: Record<string, string>;
  /** `pane` when a tab or column already names the list; `card` in a page margin. */
  variant?: 'card' | 'pane';
  'data-testid'?: string;
}

export default function DocumentSuggestionsPane({
  canResolve = true,
  sectionTitles,
  variant = 'card',
  'data-testid': testId = 'document-suggestions-pane',
}: DocumentSuggestionsPaneProps) {
  const ctx = useSuggestionModeOptional();
  const suggestions = useDocumentSuggestions();
  // A resolve can fail — the section unmounted between render and click. Saying
  // so beats a button that appears to work and does not.
  const [error, setError] = useState<string | null>(null);

  const guard = useCallback((run: () => void) => {
    try {
      setError(null);
      run();
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    }
  }, []);

  if (!ctx) return null;

  // Nothing proposed, nothing to say. This panel used to render a full
  // "No suggestions" card whenever the editor was open, and it lives in the
  // margin column beside the page — so an empty review queue permanently cost
  // the document ~290px of width to tell the reader that nothing had happened.
  // Google Docs shows the review pane only once there is something in it, and
  // carries the mode in the top-right pill; SuggestionModeBar already sits
  // directly above this and says whether Suggesting is on, so the empty card
  // was repeating a state the reader could already see.
  //
  // An `error` still renders: a resolve that failed is exactly the case where
  // saying nothing is unacceptable, and it is the reason this is not simply
  // `suggestions.length === 0`.
  if (suggestions.length === 0 && !error) return null;

  return (
    <SuggestionReviewList
      count={suggestions.length}
      error={error}
      variant={variant}
      {...(canResolve ? { onAcceptAll: () => guard(() => ctx.acceptAll()), onRejectAll: () => guard(() => ctx.rejectAll()) } : {})}
      emptyBody={ctx.enabled
        ? 'Suggestion mode is on — your edits appear here for review instead of changing the document.'
        : 'Switch to Suggesting to propose changes instead of making them.'}
      data-testid={testId}
    >
      {suggestions.map((s) => {
        const key = `${s.sectionId}::${s.key}`;
        return (
          <li key={key} data-testid={`${testId}-item`}>
            <SuggestionCard
              kind={s.kind}
              author={suggestionAuthorLabel(s.id)}
              when={s.id.date}
              context={sectionTitles?.[s.sectionId]}
              insertedBlocks={s.insertedBlocks}
              deletedText={s.deletedText}
              onFocus={() => guard(() => ctx.focusOne(s))}
              {...(canResolve ? { onAccept: () => guard(() => ctx.acceptOne(s)), onReject: () => guard(() => ctx.rejectOne(s)) } : {})}
              // The card's own ids hang off this one: `-suggestion-author`, `-suggestion-accept`…
              data-testid={`${testId}-suggestion`}
            />
          </li>
        );
      })}
    </SuggestionReviewList>
  );
}
