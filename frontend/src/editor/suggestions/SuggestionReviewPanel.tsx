// frontend/src/editor/suggestions/SuggestionReviewPanel.tsx
//
// Minimal review affordance: the suggestion-mode switch, accept/reject-all, and
// one row per suggestion with its own accept/reject.
//
// Deliberately small. Full review chrome — margin balloons anchored to the
// text, author filters, threaded replies, keyboard navigation between changes —
// is a later wave. This exists so the mechanism can be driven by hand.

import { useCallback, useEffect, useState } from 'react';
import type { Editor } from '@tiptap/core';
import { Button, Card, CardHeader, Chip, EmptyState, Switch } from '@connorhoehn/ui-components';

import { listSuggestions, type SuggestionSummary } from './listSuggestions';
import { isSuggestChangesEnabled } from '../../vendor/prosemirror-suggest-changes';

export interface SuggestionReviewPanelProps {
  editor: Editor | null;
  /** Hidden when the reader has no authority to resolve suggestions. */
  canResolve?: boolean;
  'data-testid'?: string;
}

const KIND_LABEL: Record<SuggestionSummary['kind'], string> = {
  insert: 'Insertion',
  delete: 'Deletion',
  replace: 'Replacement',
  modify: 'Formatting',
};

const KIND_TONE: Record<SuggestionSummary['kind'], 'success' | 'danger' | 'caution' | 'info'> = {
  insert: 'success',
  delete: 'danger',
  replace: 'caution',
  modify: 'info',
};

function formatWhen(epochMs: number): string {
  return new Date(epochMs).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' });
}

export default function SuggestionReviewPanel({
  editor,
  canResolve = true,
  'data-testid': testId = 'suggestion-review-panel',
}: SuggestionReviewPanelProps) {
  const [suggestions, setSuggestions] = useState<SuggestionSummary[]>([]);
  const [suggesting, setSuggesting] = useState(false);

  // Re-read on every transaction. Cheap relative to a keystroke, and it keeps
  // the panel correct for REMOTE edits too — a peer's suggestion arrives as an
  // ordinary transaction and must appear here without any extra plumbing.
  useEffect(() => {
    if (!editor) return;
    const sync = () => {
      setSuggestions(listSuggestions(editor.state.doc));
      setSuggesting(isSuggestChangesEnabled(editor.state));
    };
    sync();
    editor.on('transaction', sync);
    return () => {
      editor.off('transaction', sync);
    };
  }, [editor]);

  const toggleMode = useCallback(
    (next: boolean) => {
      editor?.chain().focus().setSuggestionMode(next).run();
    },
    [editor],
  );

  const accept = useCallback(
    (s: SuggestionSummary) => editor?.chain().focus().acceptSuggestion(s.id).run(),
    [editor],
  );
  const reject = useCallback(
    (s: SuggestionSummary) => editor?.chain().focus().rejectSuggestion(s.id).run(),
    [editor],
  );
  const acceptAll = useCallback(
    () => editor?.chain().focus().acceptAllSuggestions().run(),
    [editor],
  );
  const rejectAll = useCallback(
    () => editor?.chain().focus().rejectAllSuggestions().run(),
    [editor],
  );

  if (!editor) return null;

  return (
    <Card padding="none" data-testid={testId}>
      <CardHeader
        title="Suggestions"
        meta={
          <Chip tone="neutral" size="xs" mono>
            {String(suggestions.length)}
          </Chip>
        }
        action={
          <span className="flex items-center gap-2">
            <span className="text-xs">Suggesting</span>
            <Switch
              checked={suggesting}
              onChange={toggleMode}
              aria-label="Suggestion mode"
              data-testid="suggestion-mode-switch"
            />
          </span>
        }
      />

      {suggestions.length === 0 ? (
        <EmptyState
          title="No suggestions"
          body={
            suggesting
              ? 'Suggestion mode is on — your edits will appear here for review.'
              : 'Turn on suggestion mode to propose changes instead of making them.'
          }
        />
      ) : (
        <>
          {canResolve && (
            <div className="flex items-center gap-2 p-2 border-b">
              <Button
                variant="secondary"
                size="sm"
                onClick={acceptAll}
                data-testid="accept-all-suggestions"
              >
                Accept all
              </Button>
              <Button
                variant="secondary"
                size="sm"
                onClick={rejectAll}
                data-testid="reject-all-suggestions"
              >
                Reject all
              </Button>
            </div>
          )}
          <ul className="list-none" data-testid="suggestion-list">
            {suggestions.map((s) => (
              <li key={s.key} className="flex flex-col gap-1 p-3 border-b">
                <div className="flex items-center gap-2">
                  <Chip tone={KIND_TONE[s.kind]} size="xs">
                    {KIND_LABEL[s.kind]}
                  </Chip>
                  <span className="text-xs truncate">{s.id.username}</span>
                  <span className="text-xs">{formatWhen(s.id.date)}</span>
                </div>

                {s.deletedText && (
                  <del className="text-sm suggestion suggestion--delete">{s.deletedText}</del>
                )}
                {/* One line per block, not the blocks run together: an agent
                    that appends a rule, a table and a paragraph is ONE
                    suggestion (one key), and flat it was unreadable. */}
                {s.insertedBlocks.length > 0 && (
                  <div className="flex flex-col gap-0.5" data-testid="suggestion-inserted-blocks">
                    {s.insertedBlocks.slice(0, 6).map((block, i) => (
                      <ins key={i} className="block truncate whitespace-pre-line text-sm suggestion suggestion--insert" title={block}>
                        {block}
                      </ins>
                    ))}
                    {s.insertedBlocks.length > 6 && (
                      <span className="text-xs text-text-tertiary">and {s.insertedBlocks.length - 6} more</span>
                    )}
                  </div>
                )}

                {canResolve && (
                  <div className="flex items-center gap-2 mt-1">
                    <Button
                      variant="secondary"
                      size="sm"
                      onClick={() => accept(s)}
                      data-testid={`accept-suggestion-${s.key}`}
                    >
                      Accept
                    </Button>
                    <Button
                      variant="ghost"
                      size="sm"
                      onClick={() => reject(s)}
                      data-testid={`reject-suggestion-${s.key}`}
                    >
                      Reject
                    </Button>
                  </div>
                )}
              </li>
            ))}
          </ul>
        </>
      )}
    </Card>
  );
}
