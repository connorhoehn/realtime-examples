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
import { Button, Card, CardHeader, Chip, EmptyState } from '@connorhoehn/ui-components';

import {
  useDocumentSuggestions,
  useSuggestionModeOptional,
  type DocumentSuggestion,
} from './SuggestionModeContext';

const KIND_LABEL: Record<DocumentSuggestion['kind'], string> = {
  insert: 'Insertion',
  delete: 'Deletion',
  replace: 'Replacement',
  modify: 'Formatting',
};

const KIND_TONE: Record<DocumentSuggestion['kind'], 'success' | 'danger' | 'caution' | 'info'> = {
  insert: 'success',
  delete: 'danger',
  replace: 'caution',
  modify: 'info',
};

function formatWhen(epochMs: number): string {
  return new Date(epochMs).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' });
}

export interface DocumentSuggestionsPaneProps {
  /**
   * Hidden when the reader may not resolve suggestions. They still SEE them —
   * an unresolvable suggestion is still something you need to know is there.
   */
  canResolve?: boolean;
  /** Section id -> human title, for the "in <section>" line. */
  sectionTitles?: Record<string, string>;
  'data-testid'?: string;
}

export default function DocumentSuggestionsPane({
  canResolve = true,
  sectionTitles,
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
    <Card padding="none" data-testid={testId}>
      <CardHeader
        title="Suggestions"
        meta={
          <Chip tone="neutral" size="xs" mono>
            {String(suggestions.length)}
          </Chip>
        }
      />

      {error && (
        <div className="p-2 text-xs" role="alert" data-testid={`${testId}-error`}>
          {error}
        </div>
      )}

      {suggestions.length === 0 ? (
        <EmptyState
          title="No suggestions"
          body={
            ctx.enabled
              ? 'Suggestion mode is on — your edits appear here for review instead of changing the document.'
              : 'Switch to Suggesting to propose changes instead of making them.'
          }
        />
      ) : (
        <>
          {canResolve && (
            <div className="flex items-center gap-2 p-2 border-b">
              <Button
                variant="secondary"
                size="sm"
                onClick={() => guard(() => ctx.acceptAll())}
                data-testid={`${testId}-accept-all`}
              >
                Accept all
              </Button>
              <Button
                variant="secondary"
                size="sm"
                onClick={() => guard(() => ctx.rejectAll())}
                data-testid={`${testId}-reject-all`}
              >
                Reject all
              </Button>
            </div>
          )}

          <ul className="list-none" data-testid={`${testId}-list`}>
            {suggestions.map((s) => {
              // Key on section AND identity: the same author's ten-minute
              // bucket produces the SAME identity in two different sections,
              // and a bare identity key would collide across them.
              const key = `${s.sectionId}::${s.key}`;
              return (
                <li key={key} className="flex flex-col gap-1 p-3 border-b" data-testid={`${testId}-item`}>
                  <div className="flex items-center gap-2">
                    <Chip tone={KIND_TONE[s.kind]} size="xs">
                      {KIND_LABEL[s.kind]}
                    </Chip>
                    <span className="text-xs truncate" data-testid={`${testId}-author`}>
                      {s.id.username || 'Unknown author'}
                    </span>
                    <span className="text-xs">{formatWhen(s.id.date)}</span>
                  </div>

                  {sectionTitles?.[s.sectionId] && (
                    <span className="text-xs">in {sectionTitles[s.sectionId]}</span>
                  )}

                  {/* Same elements and same classes as the marks inside the
                      prose, so the card and the paragraph read as one object. */}
                  {s.deletedText && (
                    <del className="text-sm suggestion suggestion--delete">{s.deletedText}</del>
                  )}
                  {s.insertedText && (
                    <ins className="text-sm suggestion suggestion--insert">{s.insertedText}</ins>
                  )}

                  <div className="flex items-center gap-2 mt-1">
                    <Button
                      variant="ghost"
                      size="sm"
                      onClick={() => guard(() => ctx.focusOne(s))}
                      data-testid={`${testId}-show-${key}`}
                    >
                      Show
                    </Button>
                    {canResolve && (
                      <>
                        <Button
                          variant="secondary"
                          size="sm"
                          onClick={() => guard(() => ctx.acceptOne(s))}
                          data-testid={`${testId}-accept-${key}`}
                        >
                          Accept
                        </Button>
                        <Button
                          variant="ghost"
                          size="sm"
                          onClick={() => guard(() => ctx.rejectOne(s))}
                          data-testid={`${testId}-reject-${key}`}
                        >
                          Reject
                        </Button>
                      </>
                    )}
                  </div>
                </li>
              );
            })}
          </ul>
        </>
      )}
    </Card>
  );
}
