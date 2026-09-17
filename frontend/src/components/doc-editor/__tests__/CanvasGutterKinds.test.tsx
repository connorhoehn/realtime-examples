// frontend/src/components/doc-editor/__tests__/CanvasGutterKinds.test.tsx
//
// Every card in the canvas margin says what it IS.
//
// The margin is shared: comment threads and proposed edits stack in the same
// 280px column, and the gutter itself cannot tell them apart because a card's
// content is an opaque node. So the toolbar's toggle names what it is hiding
// by tallying `kind`, and an unlabelled card counts as a comment — which is
// the right default for the callers that predate the field and exactly wrong
// for a suggestion. That is how a document with one agent edit and an empty
// comments table came to advertise "Comments 1".
//
// These are the producers' half of that contract. The noun the toolbar picks
// from these labels is ui-components' half and is tested there.

import { describe, it, expect, vi, afterEach } from 'vitest';
import { renderHook, cleanup } from '@testing-library/react';
import { useSuggestionGutterItems } from '../canvas/useSuggestionGutterItems';
import type { DocumentSuggestion } from '../../../editor/suggestions/SuggestionModeContext';

// The provider wants a live document, four registered section editors and a
// transaction stream; none of that decides what `kind` a card carries. Stubbed
// down to the two reads the hook actually makes, so a failure here is a
// labelling failure and not a fixture that drifted.
const suggestions: DocumentSuggestion[] = [];
vi.mock('../../../editor/suggestions/SuggestionModeContext', () => ({
  // Inlined rather than referenced: the factory is hoisted above every
  // top-level const here, so a shared constant is in its temporal dead zone
  // when the mocked module is first imported.
  CANVAS_SUGGESTION_SECTION_ID: 'canvas:body',
  useSuggestionModeOptional: () => ({
    focusOne: () => {},
    acceptOne: () => {},
    rejectOne: () => {},
  }),
  useDocumentSuggestions: () => suggestions,
}));

function suggestion(key: string): DocumentSuggestion {
  return {
    sectionId: 'canvas:body',
    id: { user: 'agent:haiku', username: 'Eve (powered by Haiku)', date: '2026-09-16T10:00:00.000Z' },
    key,
    kind: 'insert',
    from: 4,
    to: 20,
    insertedText: 'tightened',
    insertedBlocks: ['tightened'],
    deletedText: '',
  } as DocumentSuggestion;
}

afterEach(() => {
  suggestions.length = 0;
  cleanup();
});

describe('useSuggestionGutterItems — labelling', () => {
  it('marks every card as a suggestion', () => {
    suggestions.push(suggestion('agent:haiku@2026-09-16T10:00'), suggestion('agent:haiku@2026-09-16T10:10'));

    const { result } = renderHook(() =>
      useSuggestionGutterItems({ editor: null, canResolve: true, focusedId: null }),
    );

    expect(result.current.items).toHaveLength(2);
    // Not `toEqual(['suggestion', 'suggestion'])` on a mapped list alone: the
    // failure this guards against is an item that omits the field entirely,
    // and `undefined` reads as a comment downstream.
    for (const item of result.current.items) expect(item.kind).toBe('suggestion');
  });

  // No editor means no measured offsets — the cards stack below the fold
  // instead. The label is not a function of geometry and must survive that.
  it('labels a card the page has not measured yet', () => {
    suggestions.push(suggestion('agent:haiku@2026-09-16T10:00'));

    const { result } = renderHook(() =>
      useSuggestionGutterItems({ editor: null, canResolve: false, focusedId: null }),
    );

    expect(result.current.items[0]?.kind).toBe('suggestion');
  });
});
