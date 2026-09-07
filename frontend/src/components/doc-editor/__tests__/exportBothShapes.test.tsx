/**
 * @vitest-environment jsdom
 */
// Export, on BOTH document shapes — and on the third state that is neither.
//
// The bug this locks down is not "the canvas branch was missing". It was
// present, and gated on `data.sections.length === 0`. That inference is right
// for a document created as a page and WRONG for every document converted into
// one, because conversion freezes the section array rather than clearing it. So
// exporting a converted document wrote out its pre-conversion content: you got
// a file, it opened, and everything typed on the page since the conversion was
// not in it. No error, no empty file, nothing to notice.
//
// Each case runs the real hook against a real Y.Doc fixture and reads the Blob
// that would have been downloaded.

import { renderHook } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import * as Y from 'yjs';
import { useDocumentActions, canvasFragmentToMarkdown } from '../useDocumentActions';
import {
  CANVAS_BODY_KEY,
  canvasShapedDoc,
  convertedDoc,
  sectionShapedDoc,
  type FixtureSection,
} from './fixtures/documentShapes';
import type { DocumentMeta, Section } from '../../../types/document';

// ---------------------------------------------------------------------------
// Harness
// ---------------------------------------------------------------------------

const downloaded: Array<{ name: string; text: string }> = [];

/** Read the plain-object section list back out of a fixture Y.Doc. */
function exportJSONFrom(ydoc: Y.Doc) {
  return () => {
    const meta = ydoc.getMap('meta').toJSON() as unknown as DocumentMeta;
    const sections = ydoc.getArray('sections').toArray().map((raw) => {
      const map = raw as Y.Map<unknown>;
      return {
        id: map.get('id') as string,
        type: map.get('type') as Section['type'],
        title: map.get('title') as string,
        collapsed: false,
        items: ((map.get('items') as Y.Array<Y.Map<unknown>> | undefined)?.toArray() ?? []).map(
          (item) => ({
            id: item.get('id') as string,
            text: item.get('text') as string,
            status: item.get('status') as string,
            assignee: item.get('assignee') as string,
            priority: item.get('priority') as string,
          }),
        ),
      } as unknown as Section;
    });
    return { meta, sections };
  };
}

function getSectionFragmentFrom(ydoc: Y.Doc) {
  return (sectionId: string) => {
    for (const raw of ydoc.getArray('sections').toArray()) {
      const map = raw as Y.Map<unknown>;
      if (map.get('id') === sectionId) return (map.get('content') as Y.XmlFragment) ?? null;
    }
    return null;
  };
}

function mountActions(ydoc: Y.Doc, isCanvas: boolean) {
  return renderHook(() =>
    useDocumentActions({
      documentId: 'doc-1',
      userId: 'u1',
      ws: { sendMessage: vi.fn() } as never,
      updateMeta: vi.fn(),
      addSection: vi.fn(),
      exportJSON: exportJSONFrom(ydoc),
      getSectionFragment: getSectionFragmentFrom(ydoc),
      getCanvasFragment: () => ydoc.getXmlFragment(CANVAS_BODY_KEY),
      isCanvas,
      comments: {},
    }),
  );
}

beforeEach(() => {
  downloaded.length = 0;
  vi.stubGlobal('URL', {
    ...URL,
    createObjectURL: vi.fn(() => 'blob:fixture'),
    revokeObjectURL: vi.fn(),
  });
  // downloadBlob() builds an <a download> and clicks it. jsdom would try to
  // navigate; the Blob is what the assertion needs, so the click is captured.
  vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(function (
    this: HTMLAnchorElement,
  ) {
    downloaded.push({ name: this.download, text: pendingBlobText });
  });
  vi.spyOn(global, 'Blob').mockImplementation(function (parts: BlobPart[]) {
    pendingBlobText = String(parts[0] ?? '');
    return { size: pendingBlobText.length } as Blob;
  } as never);
});

let pendingBlobText = '';

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

// ---------------------------------------------------------------------------
// The three states
// ---------------------------------------------------------------------------

const FROZEN: readonly FixtureSection[] = [
  { id: 'sec-old', title: 'Before the conversion', prose: '<paragraph>Stale prose.</paragraph>' },
];

describe('markdown export', () => {
  it('writes the sections on a legacy document', () => {
    const ydoc = sectionShapedDoc();
    const { result } = mountActions(ydoc, false);
    result.current.handleExport('markdown');

    expect(downloaded).toHaveLength(1);
    expect(downloaded[0]!.text).toContain('Goals');
    expect(downloaded[0]!.text).toContain('Risks');
  });

  it('writes the page body on a document created as a page', () => {
    const ydoc = canvasShapedDoc();
    const { result } = mountActions(ydoc, true);
    result.current.handleExport('markdown');

    // The regression that started this: a title and nothing under it.
    expect(downloaded[0]!.text).toContain('Ship the canvas.');
    expect(downloaded[0]!.text).toContain('## Goals');
  });

  // The case the `sections.length === 0` inference got backwards.
  it('writes the PAGE, not the frozen sections, on a converted document', () => {
    const ydoc = convertedDoc({
      body: '<heading level="1">Live page</heading><paragraph>Written after converting.</paragraph>',
      frozenSections: FROZEN,
    });
    // The precondition that broke the old gate: sections are still there.
    expect(ydoc.getArray('sections').length).toBe(1);

    const { result } = mountActions(ydoc, true);
    result.current.handleExport('markdown');

    expect(downloaded[0]!.text).toContain('Written after converting.');
    expect(downloaded[0]!.text).not.toContain('Stale prose.');
    expect(downloaded[0]!.text).not.toContain('Before the conversion');
  });
});

describe('json export', () => {
  it('carries the sections on a legacy document', () => {
    const ydoc = sectionShapedDoc();
    const { result } = mountActions(ydoc, false);
    result.current.handleExport('json');

    const json = JSON.parse(downloaded[0]!.text) as { sections: unknown[]; body?: string };
    expect(json.sections).toHaveLength(2);
    expect(json.body).toBeUndefined();
  });

  it('carries a body and NO frozen sections on a converted document', () => {
    const ydoc = convertedDoc({
      body: '<paragraph>Written after converting.</paragraph>',
      frozenSections: FROZEN,
    });
    const { result } = mountActions(ydoc, true);
    result.current.handleExport('json');

    const json = JSON.parse(downloaded[0]!.text) as { sections: unknown[]; body: string };
    expect(json.body).toContain('Written after converting.');
    // Presenting pre-conversion content under `sections` is the same lie in a
    // different format — a reader of the file cannot tell it is not the page.
    expect(json.sections).toHaveLength(0);
  });
});

describe('the shape gate itself', () => {
  it('does not need the section array to be empty to see a page', () => {
    const ydoc = convertedDoc({ body: '<paragraph>Page text.</paragraph>' });
    const { result } = mountActions(ydoc, true);
    result.current.handleExport('markdown');
    expect(downloaded[0]!.text).toContain('Page text.');
  });

  // Proof that the assertions above discriminate rather than passing by luck:
  // `isCanvas: false` on a converted document is EXACTLY what
  // `sections.length === 0` used to compute, and it reproduces the bug.
  it('reproduces the old inference when the gate is wrong', () => {
    const ydoc = convertedDoc({
      body: '<paragraph>Written after converting.</paragraph>',
      frozenSections: FROZEN,
    });
    const { result } = mountActions(ydoc, false);
    result.current.handleExport('markdown');

    expect(downloaded[0]!.text).toContain('Before the conversion');
    expect(downloaded[0]!.text).not.toContain('Written after converting.');
  });

  it('leaves a legacy document alone even when it happens to be empty', () => {
    const ydoc = sectionShapedDoc({ sections: [] });
    const { result } = mountActions(ydoc, false);
    result.current.handleExport('markdown');
    // No body key invented on a document that has no page.
    expect(downloaded[0]!.text).not.toContain('undefined');
  });
});


describe('canvas markdown keeps the document\'s structure', () => {
  // yjs lowercases every nodeName on serialisation — `Y.XmlFragment.toString()`
  // calls `nodeName.toLocaleLowerCase()`, so a `bulletList` arrives as
  // `<bulletlist>`. Matching the camelCase schema names therefore worked ONLY
  // for `heading` and `paragraph`, which are already lowercase. Everything
  // else missed its case and was flattened into loose text, so an exported
  // document lost every list, checkbox, code block and rule — silently, with
  // a file that still opened and still looked plausible.
  function fragmentWith(build: (f: Y.XmlFragment) => void): Y.XmlFragment {
    const doc = new Y.Doc();
    const frag = doc.getXmlFragment('body');
    build(frag);
    return frag;
  }

  const el = (name: string, text: string) => {
    const e = new Y.XmlElement(name);
    e.insert(0, [new Y.XmlText(text)]);
    return e;
  };

  it('renders a bullet list as bullets, not a paragraph', () => {
    const frag = fragmentWith((f) => {
      const ul = new Y.XmlElement('bulletList');
      ul.insert(0, [el('listItem', 'first'), el('listItem', 'second')]);
      f.insert(0, [ul]);
    });
    const md = canvasFragmentToMarkdown(frag);
    expect(md).toContain('- first');
    expect(md).toContain('- second');
  });

  it('numbers an ordered list', () => {
    const frag = fragmentWith((f) => {
      const ol = new Y.XmlElement('orderedList');
      ol.insert(0, [el('listItem', 'alpha'), el('listItem', 'beta')]);
      f.insert(0, [ol]);
    });
    const md = canvasFragmentToMarkdown(frag);
    expect(md).toContain('1. alpha');
    expect(md).toContain('2. beta');
  });

  it('keeps a task list\'s checkboxes, including which are ticked', () => {
    const frag = fragmentWith((f) => {
      const tl = new Y.XmlElement('taskList');
      const done = el('taskItem', 'shipped');
      done.setAttribute('checked', 'true');
      tl.insert(0, [done, el('taskItem', 'pending')]);
      f.insert(0, [tl]);
    });
    const md = canvasFragmentToMarkdown(frag);
    expect(md).toContain('- [x] shipped');
    expect(md).toContain('- [ ] pending');
  });

  it('fences a code block', () => {
    const frag = fragmentWith((f) => { f.insert(0, [el('codeBlock', 'const x = 1;')]); });
    expect(canvasFragmentToMarkdown(frag)).toContain('```');
  });
});
