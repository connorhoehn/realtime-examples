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
import { Switch } from '@connorhoehn/ui-components/shared';
import { SuggestionCard, SuggestionReviewList } from '@connorhoehn/ui-components/doc-editor';

import { listSuggestions, type SuggestionSummary } from './listSuggestions';
import { suggestionAuthorLabel } from './suggestionAuthor';
import { isSuggestChangesEnabled } from '../../vendor/prosemirror-suggest-changes';

export interface SuggestionReviewPanelProps {
  editor: Editor | null;
  /** Hidden when the reader has no authority to resolve suggestions. */
  canResolve?: boolean;
  'data-testid'?: string;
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
    <SuggestionReviewList
      count={suggestions.length}
      {...(canResolve ? { onAcceptAll: acceptAll, onRejectAll: rejectAll } : {})}
      headerExtra={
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
      emptyBody={suggesting
        ? 'Suggestion mode is on — your edits will appear here for review.'
        : 'Turn on suggestion mode to propose changes instead of making them.'}
      data-testid={testId}
    >
      {suggestions.map((s) => (
        <li key={s.key}>
          <SuggestionCard
            kind={s.kind}
            author={suggestionAuthorLabel(s.id)}
            when={s.id.date}
            insertedBlocks={s.insertedBlocks}
            deletedText={s.deletedText}
            {...(canResolve ? { onAccept: () => accept(s), onReject: () => reject(s) } : {})}
            data-testid={`suggestion-${s.key}`}
          />
        </li>
      ))}
    </SuggestionReviewList>
  );
}
