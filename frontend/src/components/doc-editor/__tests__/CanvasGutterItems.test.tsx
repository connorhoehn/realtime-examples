// frontend/src/components/doc-editor/__tests__/CanvasGutterItems.test.tsx
//
// The rules that decide where a comment sits in the canvas margin, and which
// of them applies.
//
// ## What is real here and what is not
//
// The Y.Doc and the anchors are REAL. Mocking `resolveAnchor` would mock the
// only thing that makes an anchor different from a character offset, and every
// test below would then pass for a build that stored offsets.
//
// The ProseMirror doc is real too, built from a real Schema, because the
// plain-text ↔ ProseMirror conversion is where an off-by-N would hide.
//
// GEOMETRY is fake, and has to be: jsdom lays nothing out, so every real
// `getBoundingClientRect` is zero and a test that trusted layout would assert
// that everything is at 0 and pass for the wrong reason. `coordsAtPos` is
// stubbed to return the ProseMirror position itself, which makes an assertion
// about a top an assertion about WHICH CHARACTER the gutter measured against —
// exactly the thing under test.

import { describe, it, expect, afterEach } from 'vitest';
import { act, renderHook } from '@testing-library/react';
import { render as renderDom } from '@testing-library/react';
import { createRequire } from 'node:module';
import { Schema, type Node as PmNode } from '@tiptap/pm/model';
import type { Editor } from '@tiptap/react';
import { createAnchor, type CanvasAnchor } from '@connorhoehn/realtime-modules/adapters/tiptap';
import { useCanvasGutterItems } from '../canvas/useCanvasGutterItems';
import type { CommentThread, Participant } from '../../../types/document';

/**
 * yjs the way realtime-modules gets it — through `require`, not `import`.
 *
 * yjs ships a separate .mjs and .cjs, and they are DIFFERENT modules with
 * different classes. A plain `import * as Y from 'yjs'` here takes the `import`
 * condition; realtime-modules' CJS dist takes `require`, and Vitest honours
 * both rather than collapsing them the way Vite's dep optimizer does in the
 * browser. yjs itself warns about it ("Yjs was already imported. This breaks
 * constructor checks").
 *
 * That is not cosmetic for THIS file. `anchors.ts` walks the body with
 * `node instanceof Y.XmlText`; across two copies that is false for every node,
 * so a fully populated document measures as length 0 and `createAnchor`
 * refuses every range as out of bounds. Taking the same build realtime-modules
 * took is what makes these tests exercise the real thing.
 *
 * The app is not affected — its Y.Doc comes from `useYjsDoc` inside
 * realtime-modules, so both sides of an anchor are already the same copy.
 */
const Y = createRequire(import.meta.url)('yjs') as typeof import('yjs');

const BODY = 'body';

const P1 = 'The cache expired for every key at once.';
const P2 = 'The origin took the full read volume for ninety seconds.';

const schema = new Schema({
  nodes: {
    doc: { content: 'block+' },
    paragraph: { group: 'block', content: 'inline*' },
    text: { group: 'inline' },
  },
});

/**
 * A Y.Doc shaped the way `prosemirrorJSONToYXmlFragment` shapes one, plus the
 * matching ProseMirror doc. The two must describe the same text or the
 * conversion under test is being fed a lie.
 */
function makeDoc(texts: string[] = [P1, P2]) {
  const ydoc = new Y.Doc();
  const body = ydoc.getXmlFragment(BODY);
  const yTexts: Y.XmlText[] = [];
  ydoc.transact(() => {
    for (const content of texts) {
      const p = new Y.XmlElement('paragraph');
      const t = new Y.XmlText();
      t.insert(0, content);
      p.insert(0, [t]);
      body.push([p]);
      yTexts.push(t);
    }
  });
  return { ydoc, body, yTexts, texts: [...texts] };
}

function pmDoc(texts: string[]): PmNode {
  return schema.node(
    'doc',
    null,
    texts.map((t) => schema.node('paragraph', null, t ? [schema.text(t)] : [])),
  );
}

/** The plain-text offsets of `needle`, the way a selection would produce them. */
function plainOffsetsOf(texts: string[], needle: string): { from: number; to: number } {
  const plain = texts.join('');
  const from = plain.indexOf(needle);
  if (from < 0) throw new Error(`no such text: ${needle}`);
  return { from, to: from + needle.length };
}

/**
 * A page with headings at known offsets and a stubbed editor over a real PM doc.
 *
 * `coordsAtPos` returns `pageTop + pos`, so a measured `top` IS the ProseMirror
 * position the gutter chose — which is what the anchored tests assert on.
 */
function mountPage(
  headings: { id: string; top: number }[],
  texts: string[] = [P1, P2],
  pageTop = 100,
) {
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

  const state = { doc: pmDoc(texts) };
  // The stub records its listeners rather than swallowing them, because
  // `update` is the real re-measure trigger — it is how a REMOTE edit reaches
  // the hook, since y-prosemirror applies one as an ordinary transaction. A
  // no-op `on` would let a test claim the anchor rebased when in truth nothing
  // had re-measured.
  const listeners = new Map<string, Set<() => void>>();
  const editor = {
    state,
    view: { dom, coordsAtPos: (pos: number) => ({ top: pageTop + pos }) },
    on: (event: string, fn: () => void) => {
      if (!listeners.has(event)) listeners.set(event, new Set());
      listeners.get(event)!.add(fn);
    },
    off: (event: string, fn: () => void) => { listeners.get(event)?.delete(fn); },
  } as unknown as Editor;

  return {
    editor,
    /** Re-point the stub at a new PM doc, mirroring an edit made in the Y.Doc. */
    setText: (next: string[]) => { state.doc = pmDoc(next); },
    /** What the editor does after any change, local or remote. */
    fireUpdate: () => { for (const fn of listeners.get('update') ?? []) fn(); },
    cleanup: () => page.remove(),
  };
}

function thread(id: string, anchor?: CanvasAnchor): CommentThread {
  return {
    id,
    text: `comment ${id}`,
    userId: 'u1',
    displayName: 'Ada Lovelace',
    color: '#8b5cf6',
    timestamp: new Date(Date.parse('2026-09-01T09:00:00Z')).toISOString(),
    parentCommentId: null,
    replies: [],
    ...(anchor ? { anchor } : {}),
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

function render(
  comments: Record<string, CommentThread[]>,
  editor: Editor | null,
  ydoc: Y.Doc | null = null,
  hoveredId: string | null = null,
) {
  return renderHook(() =>
    useCanvasGutterItems({
      comments,
      editor,
      ydoc,
      fragmentKey: BODY,
      participants: PARTICIPANTS,
      focusedId: null,
      hoveredId,
      onReply: () => {},
      onResolveThread: () => {},
      onUnresolveThread: () => {},
    }),
  );
}

describe('useCanvasGutterItems — the pre-anchor path still works', () => {
  let cleanup = () => {};
  afterEach(() => cleanup());

  it('puts an ANCHORLESS thread beside the heading its section became', () => {
    const page = mountPage([
      { id: 'sec-a', top: 40 },
      { id: 'sec-b', top: 320 },
    ]);
    cleanup = page.cleanup;

    const { result } = render(
      { 'sec-a': [thread('c1')], 'sec-b': [thread('c2')] },
      page.editor,
    );

    const tops = Object.fromEntries(result.current.items.map((i) => [i.id, i.top]));
    // Measured from the SHEET's top edge, which is what the gutter column
    // shares a top edge with — not from the editor's content box, which sits a
    // page margin lower.
    expect(tops).toEqual({ c1: 40, c2: 320 });
    // Nothing to paint: a comment with no anchor has no range in the prose,
    // and marking its whole section would claim a precision it does not have.
    expect(result.current.highlights).toHaveLength(0);
    expect(result.current.ghosts).toHaveLength(0);
  });

  it('does not pin an unplaced thread to the top of the page', () => {
    const page = mountPage([{ id: 'sec-a', top: 40 }, { id: 'sec-b', top: 320 }]);
    cleanup = page.cleanup;

    const { result } = render({ 'sec-gone': [thread('orphan')] }, page.editor);

    const item = result.current.items.find((i) => i.id === 'orphan');
    // 0 would read as a confident claim that the comment is about the first
    // paragraph. It queues below everything that DOES have a position instead.
    expect(item?.top).toBe(320);
  });

  // The margin is shared with the suggestion cards and the toolbar's toggle
  // names what it is hiding by tallying these, so a thread that does not say
  // it is one is a thread that can be counted as a proposed edit.
  it('labels every thread as a comment', () => {
    const page = mountPage([{ id: 'sec-a', top: 40 }]);
    cleanup = page.cleanup;

    const { result } = render({ 'sec-a': [thread('c1'), thread('c2')] }, page.editor);

    expect(result.current.items).toHaveLength(2);
    for (const item of result.current.items) expect(item.kind).toBe('comment');
  });

  it('yields nothing to position before the editor exists', () => {
    const { result } = render({ 'sec-a': [thread('c1')] }, null);
    // Still one card — a comment does not disappear because the page has not
    // painted — but it carries the stack offset rather than a made-up one.
    expect(result.current.items).toHaveLength(1);
    expect(result.current.items[0]!.top).toBe(24);
  });
});

describe('useCanvasGutterItems — anchored threads', () => {
  let cleanup = () => {};
  afterEach(() => cleanup());

  it('positions from the ANCHOR, not from the heading', () => {
    const page = mountPage([{ id: '__unknown', top: 40 }]);
    cleanup = page.cleanup;
    const doc = makeDoc();
    const { from, to } = plainOffsetsOf(doc.texts, 'ninety seconds');
    const anchor = createAnchor(doc.ydoc, BODY, from, to);

    const { result } = render({ __unknown: [thread('anchored', anchor)] }, page.editor, doc.ydoc);

    // 'ninety seconds' starts at plain offset 82, which is ProseMirror
    // position 84 — one for the first paragraph's opening token, two more for
    // its close and the second paragraph's open. If the hook had subtracted a
    // constant, or used the heading at 40, this would not be 84.
    const item = result.current.items.find((i) => i.id === 'anchored');
    expect(item?.top).toBe(84);
    expect(result.current.highlights).toEqual([
      { id: 'anchored', anchor, state: 'open' },
    ]);
  });

  it('REBASES when text is inserted above it — the whole point', () => {
    const page = mountPage([]);
    cleanup = page.cleanup;
    const doc = makeDoc();
    const { from, to } = plainOffsetsOf(doc.texts, 'ninety seconds');
    const anchor = createAnchor(doc.ydoc, BODY, from, to);

    const comments = { __unknown: [thread('anchored', anchor)] };
    const { result } = render(comments, page.editor, doc.ydoc);
    const before = result.current.items[0]!.top;

    // A collaborator types a whole paragraph above the comment, in the Y.Doc
    // and in the ProseMirror doc alike — which is what actually happens, since
    // y-prosemirror applies a remote update as an ordinary transaction.
    const INSERTED = 'A deploy went out four minutes earlier.';
    const p = new Y.XmlElement('paragraph');
    const t = new Y.XmlText();
    t.insert(0, INSERTED);
    p.insert(0, [t]);
    doc.body.insert(0, [p]);
    page.setText([INSERTED, ...doc.texts]);
    // Nothing about the COMMENT changed, so nothing re-renders on its own. The
    // editor's `update` is what tells the gutter the page moved.
    act(() => page.fireUpdate());

    const after = result.current.items[0]!.top;
    // The comment moved DOWN by exactly the inserted paragraph — its
    // characters plus the two position units its block boundaries cost. A
    // stored character offset would have produced the SAME number as before
    // and silently pointed at someone else's sentence.
    expect(after).toBe(before + INSERTED.length + 2);
  });

  it('marks a thread ORPHANED when its text is deleted, and says so', () => {
    const page = mountPage([{ id: 'sec-a', top: 40 }]);
    cleanup = page.cleanup;
    const doc = makeDoc();
    const { from, to } = plainOffsetsOf(doc.texts, 'ninety seconds');
    const anchor = createAnchor(doc.ydoc, BODY, from, to);

    // The anchored words are removed. Y.js reports a deleted character's
    // position as the gap it left, so the range collapses — which is the
    // orphan signal, not a position of 0.
    const local = plainOffsetsOf([doc.texts[1]!], 'ninety seconds');
    doc.yTexts[1]!.delete(local.from, local.to - local.from);
    page.setText([doc.texts[0]!, doc.texts[1]!.replace('ninety seconds', '')]);

    const { result } = render({ __unknown: [thread('gone', anchor)] }, page.editor, doc.ydoc);

    const item = result.current.items.find((i) => i.id === 'gone');
    // Stacked with the unplaced, never at 0.
    expect(item?.top).toBe(40);
    // Nothing painted — there is nothing left to paint on.
    expect(result.current.highlights).toHaveLength(0);
    expect(result.current.ghosts).toHaveLength(0);
    // ...and the reader is TOLD, rather than left with a card that looks like
    // any other one but discusses prose that is not in the document.
    const { getByText } = renderDom(<>{item!.content}</>);
    expect(getByText(/Original text was removed/)).toBeTruthy();
    expect(getByText(/ninety seconds/)).toBeTruthy();
  });

  it('offers a ghost for an anchored thread so it survives a hidden gutter', () => {
    const page = mountPage([]);
    cleanup = page.cleanup;
    const doc = makeDoc();
    const { from, to } = plainOffsetsOf(doc.texts, 'cache expired');
    const anchor = createAnchor(doc.ydoc, BODY, from, to);

    const { result } = render({ __unknown: [thread('g1', anchor)] }, page.editor, doc.ydoc);

    expect(result.current.ghosts).toEqual([
      expect.objectContaining({ id: 'g1', author: 'Ada Lovelace', quote: 'cache expired' }),
    ]);
  });

  it('ignores an anchor written against a different Y root', () => {
    const page = mountPage([{ id: 'sec-a', top: 40 }]);
    cleanup = page.cleanup;
    const doc = makeDoc();
    const { from, to } = plainOffsetsOf(doc.texts, 'cache');
    const anchor = { ...createAnchor(doc.ydoc, BODY, from, to), key: 'some-other-root' };

    const { result } = render({ __unknown: [thread('elsewhere', anchor)] }, page.editor, doc.ydoc);

    // Its offsets belong to another document's number line. Treated as an
    // orphan — visible and explained — rather than mapped onto this page,
    // which would paint confident nonsense.
    expect(result.current.highlights).toHaveLength(0);
    expect(result.current.items[0]!.top).toBe(40);
  });
});

// WS-J: every card says WHERE it was made, and hovering a card lights its range.
describe('useCanvasGutterItems — where a comment was made', () => {
  let cleanup = () => {};
  afterEach(() => cleanup());

  it('quotes the anchored text on the card and paints the hovered one active', () => {
    const page = mountPage([{ id: '__unknown', top: 40 }]);
    cleanup = page.cleanup;
    const doc = makeDoc();
    const { from, to } = plainOffsetsOf(doc.texts, 'ninety seconds');
    const anchor = createAnchor(doc.ydoc, BODY, from, to);
    const { result } = render({ __unknown: [thread('a', anchor)] }, page.editor, doc.ydoc, 'a');
    expect(result.current.highlights[0]?.state).toBe('active');
    const { getByTestId } = renderDom(<>{result.current.items[0]!.content}</>);
    expect(getByTestId('comment-context').getAttribute('data-kind')).toBe('quote');
    expect(getByTestId('comment-context').textContent).toContain('ninety seconds');
  });

  it('labels an anchorless, unsectioned root as on the whole document', () => {
    const page = mountPage([]);
    cleanup = page.cleanup;
    const { result } = render({ __unknown: [thread('doc')] }, page.editor);
    const { getByTestId } = renderDom(<>{result.current.items[0]!.content}</>);
    expect(getByTestId('comment-context').textContent).toBe('On the whole document');
  });
});
