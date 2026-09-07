/**
 * @vitest-environment jsdom
 */
// The fixtures have to be the two shapes they claim to be, or every test built
// on them is theatre. This is the only file that asserts about the fixtures
// themselves.

import { describe, expect, it } from 'vitest';
import {
  bodyOf,
  canvasShapedDoc,
  convertedDoc,
  isCanvasShaped,
  sectionShapedDoc,
} from './fixtures/documentShapes';

describe('document shape fixtures', () => {
  it('builds a section-shaped document with no schemaVersion', () => {
    const ydoc = sectionShapedDoc();
    expect(isCanvasShaped(ydoc)).toBe(false);
    expect(ydoc.getArray('sections').length).toBe(2);
    // The blind spot itself: the page root is empty on a legacy document.
    expect(bodyOf(ydoc).length).toBe(0);
  });

  it('builds a page-shaped document with content in ONE fragment', () => {
    const ydoc = canvasShapedDoc();
    expect(isCanvasShaped(ydoc)).toBe(true);
    // The exact condition that makes every `for (const s of sections)` a no-op.
    expect(ydoc.getArray('sections').length).toBe(0);
    expect(bodyOf(ydoc).toString()).toContain('Ship the canvas.');
  });

  it('keeps a section fixture’s prose reachable through its own fragment', () => {
    const ydoc = sectionShapedDoc();
    const first = ydoc.getArray('sections').get(0) as import('yjs').Map<unknown>;
    const content = first.get('content') as import('yjs').XmlFragment;
    expect(content.toString()).toContain('Ship the canvas.');
  });

  // The state that is neither, and the one the old inference got backwards.
  it('a converted document has BOTH roots populated', () => {
    const ydoc = convertedDoc();
    expect(isCanvasShaped(ydoc)).toBe(true);
    expect(ydoc.getArray('sections').length).toBeGreaterThan(0);
    expect(bodyOf(ydoc).length).toBeGreaterThan(0);
  });

  it('carries attributes onto the body nodes, so heading levels survive', () => {
    const ydoc = canvasShapedDoc({ body: '<heading level="3">Deep</heading>' });
    expect(bodyOf(ydoc).toString()).toBe('<heading level="3">Deep</heading>');
  });
});
