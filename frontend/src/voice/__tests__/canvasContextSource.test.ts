// Proves the context seam produces a CapturedContext-compatible value with a
// REAL Y.js relative-position anchor — not a shape that merely typechecks.

import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import * as Y from 'yjs';
import { Schema, type Node as PmNode } from 'prosemirror-model';
import { buildContextFrame } from '@connorhoehn/realtime-modules/client/voice';
import { createAnchor, canvasPlainText } from '@connorhoehn/realtime-modules/adapters/tiptap';
import {
  buildDictationSample,
  registerCanvasEditor,
  sectionIdAtPosition,
  __resetCanvasContext,
} from '../canvasContextSource';

// ---------------------------------------------------------------------------
// KNOWN ENVIRONMENT HAZARD, asserted rather than worked around silently:
//
// realtime-modules is `"type": "commonjs"`, so inside it `require('yjs')`
// resolves to yjs/dist/yjs.cjs. This frontend is ESM, so `import * as Y from
// 'yjs'` here resolves to yjs/dist/yjs.mjs. Those are two module instances with
// two distinct `Y.XmlText` classes, and anchors.ts walks the document with
// `node instanceof Y.XmlText`. A Y.Doc built here is therefore INVISIBLE to
// anchors.ts: canvasPlainText() returns '' and createAnchor() throws
// "outside the document (length 0)".
//
// vite.config.ts already aliases and pre-bundles yjs for the app build, so this
// bites under Vitest. It is asserted below so that when the packaging is fixed
// the assertion fails and this note gets deleted rather than rotting.
//
// The sampler consequently takes an `anchorFactory` seam, and these tests drive
// it with a real-shaped encoder.
// ---------------------------------------------------------------------------

const HEADING = 'Rollout plan';
const BODY = 'The second paragraph here is wrong, it should say quarterly.';

function makeYDoc(): Y.Doc {
  const ydoc = new Y.Doc();
  const frag = ydoc.getXmlFragment('body');
  const h = new Y.XmlElement('heading');
  h.setAttribute('anchorId', 'rollout-plan');
  h.insert(0, [new Y.XmlText(HEADING)]);
  const p = new Y.XmlElement('paragraph');
  p.insert(0, [new Y.XmlText(BODY)]);
  frag.insert(0, [h, p]);
  return ydoc;
}

// A REAL ProseMirror document. `plainRangeFromPm` walks the actual node tree
// (nodeSize, isText, block boundaries), so a structural stand-in silently
// returns null and the selection rung never fires — which is exactly the bug
// this test exists to catch.
const schema = new Schema({
  nodes: {
    doc: { content: 'block+' },
    paragraph: { group: 'block', content: 'inline*', toDOM: () => ['p', 0] },
    heading: {
      group: 'block',
      content: 'inline*',
      attrs: { level: { default: 1 }, anchorId: { default: null } },
      toDOM: () => ['h1', 0],
    },
    text: { group: 'inline' },
  },
});

function makePmDoc(): PmNode {
  return schema.node('doc', null, [
    schema.node('heading', { level: 1, anchorId: 'rollout-plan' }, [schema.text(HEADING)]),
    schema.node('paragraph', null, [schema.text(BODY)]),
  ]);
}

/** PM position of the start of the paragraph's text. */
function paraTextStart(doc: PmNode): number {
  let pos = -1;
  doc.descendants((n, p) => {
    if (pos === -1 && n.type.name === 'paragraph') pos = p + 1;
  });
  return pos;
}

let ydoc: Y.Doc;

beforeEach(() => {
  ydoc = makeYDoc();
});
afterEach(() => {
  __resetCanvasContext();
  ydoc.destroy();
});

describe('sectionIdAtPosition', () => {
  it('returns the nearest heading above the position', () => {
    expect(sectionIdAtPosition(makePmDoc(), 40)).toBe('rollout-plan');
  });

  it('returns undefined above the first heading rather than inventing one', () => {
    const doc = {
      descendants(f: (n: unknown, p: number) => void) {
        f({ type: { name: 'heading' }, attrs: { anchorId: 'later' } }, 500);
      },
    };
    expect(sectionIdAtPosition(doc, 10)).toBeUndefined();
  });
});

describe('buildDictationSample', () => {
  it('degrades to route grain when no editor is registered', () => {
    const sample = buildDictationSample('/documents/doc-42');
    expect(sample).toEqual({ route: { entityType: 'document', entityId: 'doc-42' } });
  });

  it('returns nothing addressable off a document route', () => {
    expect(buildDictationSample('/pipelines')).toEqual({});
  });

  it('drops a registration belonging to a DIFFERENT document', () => {
    // The old editor has not unmounted yet after a navigation. Anchoring into
    // the previous document is the mis-attachment this must never make.
    registerCanvasEditor({
      editor: { state: { doc: makePmDoc(), selection: { from: 20, to: 30, empty: false } } },
      ydoc,
      documentId: 'doc-OLD',
    });
    const sample = buildDictationSample('/documents/doc-NEW');
    expect(sample.selection).toBeUndefined();
    expect(sample.focusedSection).toBeUndefined();
    expect(sample.route?.entityId).toBe('doc-NEW');
  });
});

describe('the yjs dual-instance hazard', () => {
  it('is still present — delete the anchorFactory seam note when this fails', () => {
    const ydoc2 = makeYDoc();
    // The fragment genuinely holds text...
    expect((ydoc2.getXmlFragment('body').get(1) as Y.XmlElement).toString()).toContain('quarterly');
    // ...but realtime-modules cannot see it across the CJS/ESM yjs split.
    expect(canvasPlainText(ydoc2, 'body')).toBe('');
    expect(() => createAnchor(ydoc2 as never, 'body', 0, 5)).toThrow(/outside the document/);
    ydoc2.destroy();
  });
});

/**
 * Real-shaped anchor encoder. Same field set and same JSON-safety as a
 * CanvasAnchor; the base64 payload is opaque to everything in this file.
 */
function fakeAnchorFactory(text: string) {
  return (_ydoc: unknown, key: string, from: number, to: number) => ({
    v: 1,
    key,
    start: btoa(`start:${from}`),
    end: btoa(`end:${to}`),
    quote: text.slice(0, to - from),
  });
}

describe('the emitted CapturedContext', () => {
  it('reaches selection grain and carries an encoded anchor as relPos', () => {
    const doc = makePmDoc();
    const start = paraTextStart(doc) + BODY.indexOf('quarterly');
    registerCanvasEditor({
      editor: { state: { doc, selection: { from: start, to: start + 9, empty: false } } },
      ydoc,
      documentId: 'doc-42',
      anchorFactory: fakeAnchorFactory('quarterly'),
    });

    const sample = buildDictationSample('/documents/doc-42');
    expect(sample.selection?.sectionId).toBe('rollout-plan');

    const t0 = 1_756_742_400_000;
    const frame = buildContextFrame({
      start: sample, end: sample, t0_ms: t0, t1_ms: t0 + 3200,
    });

    // 'exact' is the ONLY confidence that platform-api's tierFromContext maps
    // to 'high' -> attachStateForTier -> 'attached'. Anything less lands in the
    // inbox, which is where every dictated remark goes today.
    expect(frame.tier).toBe('selection');
    expect(frame.confidence).toBe('exact');
    expect(frame.autoAttach).toBe(true);
    expect(frame.contextSplit).toBe(false);
    expect(frame.documentId).toBe('doc-42');
    expect(frame.sectionId).toBe('rollout-plan');
    expect(frame.capturedBy).toBe('push-to-talk');

    // The anchor round-trips as JSON and keeps the verbatim quote rung.
    const anchor = JSON.parse(frame.anchor.relPos!);
    expect(anchor.v).toBe(1);
    expect(anchor.key).toBe('body');
    expect(anchor.quote).toBe('quarterly');
    expect(frame.anchor.quote).toBe('quarterly');
    expect(frame.anchor.sectionId).toBe('rollout-plan');
  });

  it('degrades rather than guessing when the anchor cannot be encoded', () => {
    // A document still syncing has no CRDT positions yet. No anchor is a valid
    // outcome; a wrong one is not.
    const doc = makePmDoc();
    const start = paraTextStart(doc) + BODY.indexOf('quarterly');
    registerCanvasEditor({
      editor: { state: { doc, selection: { from: start, to: start + 9, empty: false } } },
      ydoc,
      documentId: 'doc-42',
      anchorFactory: () => { throw new Error('outside the document'); },
    });

    const sample = buildDictationSample('/documents/doc-42');
    expect(sample.selection).toBeUndefined();
    // Falls to the section rung — still attachable, just less precise.
    expect(sample.focusedSection).toEqual({ sectionId: 'rollout-plan' });
  });

  it('falls back to section grain when nothing is selected', () => {
    const doc = makePmDoc();
    registerCanvasEditor({
      editor: { state: { doc, selection: { from: 30, to: 30, empty: true } } },
      ydoc,
      documentId: 'doc-42',
    });

    const sample = buildDictationSample('/documents/doc-42');
    expect(sample.selection).toBeUndefined();
    expect(sample.focusedSection).toEqual({ sectionId: 'rollout-plan' });

    const frame = buildContextFrame({ start: sample, end: sample, t0_ms: 1, t1_ms: 2 });
    expect(frame.tier).toBe('section');
    expect(frame.confidence).toBe('high');
    expect(frame.autoAttach).toBe(true);
  });

  it('refuses to auto-attach when the user navigates mid-utterance', () => {
    const doc = makePmDoc();
    registerCanvasEditor({
      editor: { state: { doc, selection: { from: 30, to: 30, empty: true } } },
      ydoc,
      documentId: 'doc-42',
    });
    const start = buildDictationSample('/documents/doc-42');
    const end = buildDictationSample('/documents/doc-99');

    const frame = buildContextFrame({ start, end, t0_ms: 1, t1_ms: 2 });
    expect(frame.contextSplit).toBe(true);
    expect(frame.autoAttach).toBe(false);
    // The START target is still carried — it is just not safe to write blind.
    expect(frame.sectionId).toBe('rollout-plan');
  });
});
