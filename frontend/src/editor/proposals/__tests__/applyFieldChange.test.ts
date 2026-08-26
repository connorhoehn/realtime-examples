// frontend/src/editor/proposals/__tests__/applyFieldChange.test.ts
//
// The header case — the operator's own example, and the one case suggestion
// marks cannot express.
//
// These tests assert on the Y.Doc, not on a return value. A test that only
// checked `result.ok` would pass against an implementation that returned
// `{ok:true}` and wrote nothing, which is precisely the bug this whole feature
// exists to correct. Every success case reads the value back out of the map.

import { describe, it, expect } from 'vitest';
import * as Y from 'yjs';

import {
  applyFieldChange,
  resolveFieldTarget,
  describeFieldApplyFailure,
} from '../applyFieldChange';

/** A document shaped exactly like the real one: meta map + sections array. */
function makeDoc(opts: {
  title?: string;
  sections?: Array<{ id: string; title: string }>;
} = {}): Y.Doc {
  const ydoc = new Y.Doc({ gc: false });
  ydoc.transact(() => {
    const meta = ydoc.getMap('meta');
    if (opts.title !== undefined) meta.set('title', opts.title);
    meta.set('id', 'doc-1');

    const sections = ydoc.getArray<Y.Map<unknown>>('sections');
    for (const s of opts.sections ?? []) {
      const ymap = new Y.Map<unknown>();
      ymap.set('id', s.id);
      ymap.set('title', s.title);
      sections.push([ymap]);
    }
  });
  return ydoc;
}

describe('resolveFieldTarget', () => {
  it('resolves meta.title to the meta map', () => {
    const ydoc = makeDoc({ title: 'Q2 Plan' });
    const target = resolveFieldTarget(ydoc, 'meta.title');
    expect(target?.key).toBe('title');
    expect(target?.map.get('title')).toBe('Q2 Plan');
  });

  it('resolves a section title by walking the sections array', () => {
    const ydoc = makeDoc({ sections: [{ id: 'sec-a', title: 'Overview' }, { id: 'sec-b', title: 'Risks' }] });
    const target = resolveFieldTarget(ydoc, 'sections.sec-b.title');
    expect(target?.map.get('title')).toBe('Risks');
  });

  it('returns null for a section that is not in the document', () => {
    const ydoc = makeDoc({ sections: [{ id: 'sec-a', title: 'Overview' }] });
    expect(resolveFieldTarget(ydoc, 'sections.nope.title')).toBeNull();
  });

  it('refuses a nested meta path rather than silently addressing the wrong key', () => {
    const ydoc = makeDoc({ title: 'x' });
    expect(resolveFieldTarget(ydoc, 'meta.a.b')).toBeNull();
  });
});

describe('applyFieldChange — the document actually changes', () => {
  it('writes the new document header', () => {
    const ydoc = makeDoc({ title: 'Q2 Sprint Planning' });

    const result = applyFieldChange(ydoc, {
      path: 'meta.title',
      from: 'Q2 Sprint Planning',
      to: 'Q2 Sprint Planning — Revised',
    });

    expect(result.ok).toBe(true);
    // THE ASSERTION THAT MATTERS. Not the result flag — the document.
    expect(ydoc.getMap('meta').get('title')).toBe('Q2 Sprint Planning — Revised');
  });

  it('writes a section title', () => {
    const ydoc = makeDoc({ sections: [{ id: 'sec-a', title: 'Overview' }] });

    const result = applyFieldChange(ydoc, {
      path: 'sections.sec-a.title',
      from: 'Overview',
      to: 'Executive Summary',
    });

    expect(result.ok).toBe(true);
    const section = ydoc.getArray<Y.Map<unknown>>('sections').get(0);
    expect(section.get('title')).toBe('Executive Summary');
  });

  it('sets a header on a document that had none', () => {
    const ydoc = makeDoc();
    const result = applyFieldChange(ydoc, { path: 'meta.title', from: undefined, to: 'Untitled → Named' });
    expect(result.ok).toBe(true);
    expect(ydoc.getMap('meta').get('title')).toBe('Untitled → Named');
  });

  it('treats an empty string and undefined as the same "no title yet"', () => {
    const ydoc = makeDoc({ title: '' });
    const result = applyFieldChange(ydoc, { path: 'meta.title', from: undefined, to: 'Named' });
    expect(result.ok).toBe(true);
    expect(ydoc.getMap('meta').get('title')).toBe('Named');
  });
});

describe('applyFieldChange — compare-and-set refuses a stale proposal', () => {
  it('does NOT overwrite a header someone changed after the draft', () => {
    const ydoc = makeDoc({ title: 'Q2 Sprint Planning' });

    // A colleague renames it while the proposal sits in the queue.
    ydoc.transact(() => ydoc.getMap('meta').set('title', 'Q2 Planning (final)'));

    const result = applyFieldChange(ydoc, {
      path: 'meta.title',
      from: 'Q2 Sprint Planning',
      to: 'Q2 Sprint Planning — Revised',
    });

    expect(result.ok).toBe(false);
    expect(result).toMatchObject({ reason: 'stale', observedFrom: 'Q2 Planning (final)' });
    // Their edit survives. Yjs would have happily converged on a blind write —
    // consistency is not the same thing as not destroying someone's work.
    expect(ydoc.getMap('meta').get('title')).toBe('Q2 Planning (final)');
  });

  it('names both values so the person accepting can see what moved', () => {
    const ydoc = makeDoc({ title: 'B' });
    const result = applyFieldChange(ydoc, { path: 'meta.title', from: 'A', to: 'C' });
    const message = describeFieldApplyFailure(result);
    expect(message).toContain('"A"');
    expect(message).toContain('"B"');
  });

  it('reports a no-op rather than claiming to have applied it', () => {
    const ydoc = makeDoc({ title: 'Same' });
    const result = applyFieldChange(ydoc, { path: 'meta.title', from: 'Same', to: 'Same' });
    expect(result).toMatchObject({ ok: false, reason: 'noop' });
  });

  it('reports an unresolvable path instead of creating the key', () => {
    const ydoc = makeDoc({ sections: [{ id: 'sec-a', title: 'Overview' }] });
    const result = applyFieldChange(ydoc, { path: 'sections.ghost.title', from: 'x', to: 'y' });
    expect(result).toMatchObject({ ok: false, reason: 'unresolved' });
    expect(ydoc.getArray('sections').length).toBe(1);
  });
});

describe('applyFieldChange — the write replicates', () => {
  it('reaches a second peer, so acceptance is not local-only', () => {
    const a = makeDoc({ title: 'Original' });
    const b = new Y.Doc({ gc: false });
    Y.applyUpdate(b, Y.encodeStateAsUpdate(a));

    const result = applyFieldChange(a, { path: 'meta.title', from: 'Original', to: 'Accepted' });
    expect(result.ok).toBe(true);

    Y.applyUpdate(b, Y.encodeStateAsUpdate(a));
    expect(b.getMap('meta').get('title')).toBe('Accepted');
  });
});
