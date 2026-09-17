// Suggestions as margin bubbles — the same treatment a comment gets.
//
// A proposed change is anchored to the text it changes, so its card belongs
// beside that text in the gutter, where the reader's eye already is, rather
// than only in a list in the side column. This measures each suggestion's
// start against the page (the way useCanvasGutterItems measures a comment
// anchor) and hands back GutterItems the canvas merges with the comments.
//
// The side column's Suggestions tab stays: it is the place for "accept all",
// and for reviewing a long document's changes without scrolling to each.

import { useCallback, useEffect, useMemo, useState } from 'react';
import { SuggestionCard, type GutterItem } from '@connorhoehn/ui-components/doc-editor';
import type { Editor } from '@tiptap/react';
import {
  CANVAS_SUGGESTION_SECTION_ID,
  useDocumentSuggestions,
  useSuggestionModeOptional,
  type DocumentSuggestion,
} from '../../../editor/suggestions/SuggestionModeContext';
import { suggestionAuthorLabel } from '../../../editor/suggestions/suggestionAuthor';
import { viewDom } from './editorLifecycle';

const ID_PREFIX = 'suggestion:';

/** The gutter id of a suggestion — distinguishable from a comment thread's. */
export function suggestionGutterId(s: Pick<DocumentSuggestion, 'key'>): string {
  return `${ID_PREFIX}${s.key}`;
}

export function isSuggestionGutterId(id: string): boolean {
  return id.startsWith(ID_PREFIX);
}

export interface UseSuggestionGutterItemsOptions {
  editor: Editor | null;
  /** False for a reader who may see but not resolve. */
  canResolve: boolean;
  /** The gutter item the reader last clicked, if any. */
  focusedId: string | null;
}

export interface SuggestionGutterView {
  items: readonly GutterItem[];
  /** Focus the suggestion behind a gutter id; no-op for a comment's id. */
  focus: (id: string) => void;
}

function sameTops(a: Map<string, number>, b: Map<string, number>): boolean {
  if (a.size !== b.size) return false;
  for (const [k, v] of a) if (b.get(k) !== v) return false;
  return true;
}

export function useSuggestionGutterItems({
  editor,
  canResolve,
  focusedId,
}: UseSuggestionGutterItemsOptions): SuggestionGutterView {
  const ctx = useSuggestionModeOptional();
  const all = useDocumentSuggestions();
  const suggestions = useMemo(
    () => all.filter((s) => s.sectionId === CANVAS_SUGGESTION_SECTION_ID),
    [all],
  );

  const [tops, setTops] = useState<Map<string, number>>(new Map());

  const measure = useCallback(() => {
    const dom = viewDom(editor);
    const page = dom?.closest('.doc-page') as HTMLElement | null;
    const next = new Map<string, number>();
    if (editor && page) {
      const pageTop = page.getBoundingClientRect().top;
      for (const s of suggestions) {
        try {
          const coords = editor.view.coordsAtPos(Math.min(s.from, editor.state.doc.content.size));
          next.set(s.key, Math.max(0, Math.round(coords.top - pageTop)));
        } catch {
          // A position the live document no longer has — the list will catch
          // up on the next update; leave the card unplaced until then.
        }
      }
    }
    setTops((prev) => (sameTops(prev, next) ? prev : next));
  }, [editor, suggestions]);

  useEffect(() => {
    if (!editor) return;
    const dom = viewDom(editor);
    if (!dom) return;
    measure();
    editor.on('update', measure);
    window.addEventListener('resize', measure);
    const page = dom.closest('.doc-page');
    const ro = typeof ResizeObserver !== 'undefined' ? new ResizeObserver(measure) : null;
    if (ro && page) ro.observe(page);
    const raf = requestAnimationFrame(measure);
    return () => {
      editor.off('update', measure);
      window.removeEventListener('resize', measure);
      ro?.disconnect();
      cancelAnimationFrame(raf);
    };
  }, [editor, measure]);

  const items = useMemo<GutterItem[]>(() => {
    if (!ctx) return [];
    // Unplaced cards stack below the last placed one, so they still show.
    let stackTop = 24;
    for (const top of tops.values()) stackTop = Math.max(stackTop, top);
    return suggestions.map((s) => {
      const id = suggestionGutterId(s);
      const top = tops.get(s.key);
      return {
        id,
        // Load-bearing. Without it the toolbar counts these as comment
        // threads, and a document whose only margin card is an agent's
        // proposed edit announces "Comments 1" over an empty comments table —
        // which is what it did before this field existed.
        kind: 'suggestion' as const,
        top: top ?? stackTop,
        active: focusedId === id,
        content: (
          <SuggestionCard
            kind={s.kind}
            author={suggestionAuthorLabel(s.id)}
            when={s.id.date}
            insertedBlocks={s.insertedBlocks}
            deletedText={s.deletedText}
            active={focusedId === id}
            onFocus={() => ctx.focusOne(s)}
            {...(canResolve
              ? { onAccept: () => ctx.acceptOne(s), onReject: () => ctx.rejectOne(s) }
              : {})}
            // The gutter draws the card frame; the list-row chrome comes off.
            className="border-b-0 px-1 py-0.5"
            data-testid="canvas-suggestion-card"
          />
        ),
      };
    });
  }, [ctx, suggestions, tops, focusedId, canResolve]);

  const focus = useCallback(
    (id: string) => {
      if (!ctx || !isSuggestionGutterId(id)) return;
      const s = suggestions.find((x) => suggestionGutterId(x) === id);
      if (s) ctx.focusOne(s);
    },
    [ctx, suggestions],
  );

  return { items, focus };
}
