// frontend/src/components/doc-editor/__tests__/CanvasGutterItems.test.tsx
//
// The two rules that decide where a comment sits in the canvas margin.
//
// Both are testable without an editor because the hook takes the live editor as
// a prop and only ever reads `editor.view.dom` off it — so a DOM shaped like
// the real page is a complete stand-in, and the assertions stay about geometry
// rather than about ProseMirror.

import { describe, it, expect, afterEach } from 'vitest';
import { renderHook } from '@testing-library/react';
import type { Editor } from '@tiptap/react';
import { useCanvasGutterItems } from '../canvas/useCanvasGutterItems';
import type { CommentThread, Participant } from '../../../types/document';

/**
 * A page whose headings are at known offsets.
 *
 * `getBoundingClientRect` is stubbed per element rather than laid out for real:
 * jsdom gives every element a zero rect, so a test that trusted layout would
 * assert that everything is at 0 and pass for the wrong reason.
 */
function mountPage(headings: { id: string; top: number }[], pageTop = 100) {
  const page = document.createElement('div');
  page.className = 'doc-page';
  const dom = document.createElement('div');
  page.appendChild(dom);
  document.body.appendChild(page);

  page.getBoundingClientRect = () => ({ top: pageTop }) as DOMRect;
  for (const h of headings) {
    const el = document.createElement('h2');
    el.id = h.id;
    el.getBoundingClientRect = () => ({ top: pageTop + h.top }) as DOMRect;
    dom.appendChild(el);
  }

  const editor = {
    view: { dom },
    on: () => {},
    off: () => {},
  } as unknown as Editor;

  return { editor, cleanup: () => page.remove() };
}

function thread(id: string): CommentThread {
  return {
    id,
    text: `comment ${id}`,
    userId: 'u1',
    displayName: 'Ada Lovelace',
    color: '#8b5cf6',
    timestamp: new Date(Date.parse('2026-09-01T09:00:00Z')).toISOString(),
    parentCommentId: null,
    replies: [],
  };
}

const PARTICIPANTS: Participant[] = [
  {
    clientId: 'c1',
    userId: 'u1',
    displayName: 'Ada Lovelace',
    color: '#8b5cf6',
    mode: 'editor',
    currentSectionId: null,
  },
];

function render(comments: Record<string, CommentThread[]>, editor: Editor | null) {
  return renderHook(() =>
    useCanvasGutterItems({
      comments,
      editor,
      participants: PARTICIPANTS,
      focusedId: null,
      onReply: () => {},
      onResolveThread: () => {},
      onUnresolveThread: () => {},
    }),
  );
}

describe('useCanvasGutterItems', () => {
  let cleanup = () => {};
  afterEach(() => cleanup());

  it('puts a thread beside the heading its section became', () => {
    const page = mountPage([
      { id: 'sec-a', top: 40 },
      { id: 'sec-b', top: 320 },
    ]);
    cleanup = page.cleanup;

    const { result } = render(
      { 'sec-a': [thread('c1')], 'sec-b': [thread('c2')] },
      page.editor,
    );

    const tops = Object.fromEntries(result.current.map((i) => [i.id, i.top]));
    // Measured from the SHEET's top edge, which is what the gutter column
    // shares a top edge with — not from the editor's content box, which sits a
    // page margin lower.
    expect(tops).toEqual({ c1: 40, c2: 320 });
  });

  it('does not pin an orphaned thread to the top of the page', () => {
    const page = mountPage([{ id: 'sec-a', top: 40 }, { id: 'sec-b', top: 320 }]);
    cleanup = page.cleanup;

    const { result } = render({ 'sec-gone': [thread('orphan')] }, page.editor);

    const orphan = result.current.find((i) => i.id === 'orphan');
    // 0 would read as a confident claim that the comment is about the first
    // paragraph. It queues below everything that DOES have a position instead.
    expect(orphan?.top).toBe(320);
  });

  it('yields nothing to position before the editor exists', () => {
    const { result } = render({ 'sec-a': [thread('c1')] }, null);
    // Still one card — a comment does not disappear because the page has not
    // painted — but it carries the orphan offset rather than a made-up one.
    expect(result.current).toHaveLength(1);
    expect(result.current[0]!.top).toBe(24);
  });
});
