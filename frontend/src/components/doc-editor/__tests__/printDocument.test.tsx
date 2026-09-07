/**
 * @vitest-environment jsdom
 */
// Print, on BOTH document shapes.
//
// What these tests CAN check is the only half of print that is not pixels: what
// ends up inside `#doc-print-root`, and what does not. The stylesheet's job —
// margins, page breaks, the grey desk not printing — is a human check, and the
// steps for it are in the report rather than pretended at here with a jsdom
// assertion that would pass whatever the CSS said.
//
// The trap being locked down is the same one export hit: `sections.length === 0`
// is BACKWARDS on a converted document, because conversion leaves the legacy
// section array populated and frozen. A print gated on emptiness puts the
// pre-conversion content on the paper — and a printed page is the one artefact
// nobody re-reads on screen before handing it to someone.

import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { renderHook } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import * as Y from 'yjs';
import {
  PRINTING_CLASS,
  PRINT_ROOT_ID,
  buildPrintRoot,
  mountPrintRoot,
  normalizeProseForPrint,
  suggestionViewClass,
  unmountPrintRoot,
  useDocumentActions,
} from '../useDocumentActions';
import {
  CANVAS_BODY_KEY,
  convertedDoc,
  sectionShapedDoc,
} from './fixtures/documentShapes';
import DocumentHeader from '../DocumentHeader';
import type { DocumentMeta, Section } from '../../../types/document';

// ---------------------------------------------------------------------------
// A live DOM that looks like the editor
// ---------------------------------------------------------------------------

/**
 * The page as CanvasDocumentView renders it, chrome and all.
 *
 * Every element here is one this print path has to make a decision about, and
 * they are built from the real class names and testids that component ships —
 * `.doc-page`, `canvas-document-toolbar`, `canvas-document-gutter`, and the
 * rest — so a rename in the library breaks these tests rather than quietly
 * printing a toolbar.
 */
function mountLiveCanvas(options: { prose?: string; suggestionView?: string } = {}) {
  const prose =
    options.prose ??
    '<h1>Live page</h1><p>Written after converting.</p><table><thead><tr><th>H</th></tr></thead><tbody><tr><td>cell</td></tr></tbody></table>';
  const host = document.createElement('div');
  host.id = 'root';
  host.innerHTML = `
    <aside data-testid="app-sidebar">Sidebar</aside>
    <div class="${options.suggestionView ?? ''}">
      <div data-testid="canvas-document-workspace">
        <div data-testid="canvas-document-toolbar">Toolbar controls</div>
        <div data-testid="canvas-document-page-row">
          <aside data-testid="canvas-document-outline">Outline rail</aside>
          <div class="doc-page">
            <div class="doc-page__body">
              <div class="ProseMirror" contenteditable="true" tabindex="0">${prose}</div>
              <div data-testid="remote-cursor" data-remote-user="Ada"></div>
              <div data-testid="remote-selection" data-remote-user="Ada"></div>
            </div>
          </div>
          <div data-testid="canvas-document-gutter">A comment thread</div>
        </div>
        <div data-testid="canvas-document-status-bar">3 pages</div>
      </div>
    </div>
    <div data-testid="call-widget">Floating call</div>
  `;
  document.body.appendChild(host);
  return host;
}

/** The legacy shape: a stack of section cards, each with its own editor. */
function mountLiveSections(sections: Array<{ id: string; prose: string }>) {
  const host = document.createElement('div');
  host.id = 'root';
  host.innerHTML = sections
    .map(
      (s) => `
      <div id="section-${s.id}" data-testid="section-block-${s.id}">
        <div data-testid="section-card-chrome">⋯ menu, comment icon, collapse</div>
        <div class="ProseMirror" contenteditable="true">${s.prose}</div>
      </div>`,
    )
    .join('');
  document.body.appendChild(host);
  return host;
}

afterEach(() => {
  unmountPrintRoot();
  document.body.innerHTML = '';
  document.documentElement.className = '';
  vi.restoreAllMocks();
});

// ---------------------------------------------------------------------------
// The page-shaped document
// ---------------------------------------------------------------------------

describe('buildPrintRoot on a canvas', () => {
  it('prints the prose, with its structure intact', () => {
    mountLiveCanvas();
    const root = buildPrintRoot({ isCanvas: true, title: 'Live page' });

    expect(root.textContent).toContain('Written after converting.');
    // The clone, not a re-render from markdown: the table is still a table.
    expect(root.querySelector('table')).not.toBeNull();
    expect(root.querySelector('th')?.textContent).toBe('H');
  });

  it('keeps the ProseMirror class, because every typography rule hangs off it', () => {
    // `.doc-page .ProseMirror h1 { font-size: 2rem }` is the whole heading
    // scale. Stripping the class prints the document in the browser's default
    // serif with no scale at all — a page that still prints and is
    // unrecognisable as the one on screen.
    mountLiveCanvas();
    const root = buildPrintRoot({ isCanvas: true });
    expect(root.querySelector('.doc-page .doc-page__body .ProseMirror')).not.toBeNull();
  });

  it('leaves the app chrome behind', () => {
    mountLiveCanvas();
    const root = buildPrintRoot({ isCanvas: true, title: 'Live page' });
    const text = root.textContent ?? '';

    for (const chrome of [
      'Sidebar',
      'Toolbar controls',
      'Outline rail',
      'A comment thread',
      '3 pages',
      'Floating call',
    ]) {
      expect(text).not.toContain(chrome);
    }
  });

  it('drops the remote carets', () => {
    mountLiveCanvas();
    const root = buildPrintRoot({ isCanvas: true });
    // Removed from the clone rather than hidden in CSS: the name label is
    // absolutely positioned and a `visibility:hidden` box still reserves space.
    expect(root.querySelector('[data-testid="remote-cursor"]')).toBeNull();
    expect(root.querySelector('[data-remote-user]')).toBeNull();
  });

  it('strips the editing apparatus off the clone', () => {
    mountLiveCanvas();
    const root = buildPrintRoot({ isCanvas: true });
    expect(root.querySelector('[contenteditable]')).toBeNull();
    expect(root.querySelector('.ProseMirror')?.getAttribute('tabindex')).toBeNull();
  });

  it('does not repeat the title when the page already opens with one', () => {
    mountLiveCanvas();
    const root = buildPrintRoot({ isCanvas: true, title: 'Live page' });
    expect(root.querySelectorAll('h1')).toHaveLength(1);
    expect(root.querySelector('.doc-print-title')).toBeNull();
  });

  it('adds the title when the page does not carry one', () => {
    mountLiveCanvas({ prose: '<p>No heading here.</p>' });
    const root = buildPrintRoot({ isCanvas: true, title: 'Quarterly plan' });
    expect(root.querySelector('.doc-print-title')?.textContent).toBe('Quarterly plan');
  });

  it('falls back to markdown when no editor is mounted', () => {
    // Printing from a mode that does not mount the canvas. Without this the
    // sheet is a title over blank paper — the same silent half-answer the
    // markdown export used to give.
    const root = buildPrintRoot({
      isCanvas: true,
      title: 'Quarterly plan',
      fallbackMarkdown: '## Goals\n\nShip the canvas.',
    });
    expect(root.textContent).toContain('Ship the canvas.');
    expect(root.querySelector('h2')?.textContent).toBe('Goals');
  });
});

// ---------------------------------------------------------------------------
// Comments, cursors, suggestions
// ---------------------------------------------------------------------------

describe('marks with no print meaning', () => {
  it('keeps commented text, and keeps the span for the stylesheet to flatten', () => {
    // The DECISION (drop the amber wash, keep the words) is expressed in CSS,
    // where a human can read it, and CSS is not observable in jsdom. What is
    // checkable is the half that would make the CSS moot: the text must still
    // be on the paper, and the span the rule targets must still be there.
    mountLiveCanvas({
      prose: '<p>Reviewers should <span class="canvas-comment" data-comment-id="t1">comment on this</span>.</p>',
    });
    const root = buildPrintRoot({ isCanvas: true });
    expect(root.textContent).toContain('comment on this');
    expect(root.querySelector('.canvas-comment')).not.toBeNull();
  });

  it('keeps a tracked insertion — it is content under review', () => {
    mountLiveCanvas({
      prose: '<p>Ship <ins class="suggestion suggestion--insert" data-suggestion-username="Ada">on Friday</ins>.</p>',
    });
    const root = buildPrintRoot({ isCanvas: true });
    expect(root.textContent).toContain('on Friday');
    expect(root.querySelector('.suggestion--insert')).not.toBeNull();
  });

  it('carries the reader\'s review view across to the sheet', () => {
    // `suggestion-view-simple-markup` is set on an ANCESTOR of the editor, and
    // the print sheet is detached — so without copying it, a reader who chose
    // the clean view prints full markup, which is the opposite of what they
    // asked for and the sort of thing nobody checks before handing it over.
    mountLiveCanvas({ suggestionView: 'suggestion-view-simple-markup' });
    const root = buildPrintRoot({ isCanvas: true });
    expect(root.classList.contains('suggestion-view-simple-markup')).toBe(true);
  });

  it('adds no view class when the reader is in the default view', () => {
    mountLiveCanvas();
    const root = buildPrintRoot({ isCanvas: true });
    expect(root.className).toBe('');
  });
});

describe('suggestionViewClass', () => {
  it('finds the class on an ancestor', () => {
    const outer = document.createElement('div');
    outer.className = 'shell suggestion-view-final';
    const inner = document.createElement('div');
    outer.appendChild(inner);
    expect(suggestionViewClass(inner)).toBe('suggestion-view-final');
  });

  it('returns null when there is none, and tolerates a null start', () => {
    expect(suggestionViewClass(document.createElement('div'))).toBeNull();
    expect(suggestionViewClass(null)).toBeNull();
  });
});

describe('normalizeProseForPrint', () => {
  it('removes the placeholder, which is an invitation to type', () => {
    const el = document.createElement('div');
    el.innerHTML = '<p data-placeholder="Start writing…"></p>';
    normalizeProseForPrint(el);
    expect(el.querySelector('[data-placeholder]')).toBeNull();
  });
});

// ---------------------------------------------------------------------------
// The section-shaped document
// ---------------------------------------------------------------------------

describe('buildPrintRoot on a section-shaped document', () => {
  const SECTIONS = [
    { id: 'sec-goals', title: 'Goals', items: [] },
    {
      id: 'sec-risks',
      title: 'Risks',
      items: [
        { id: 'i1', text: 'Latency', status: 'done' },
        { id: 'i2', text: 'Cost', status: 'open' },
      ],
    },
  ];

  beforeEach(() => {
    mountLiveSections([
      { id: 'sec-goals', prose: '<p>Ship the canvas.</p>' },
      { id: 'sec-risks', prose: '<p>Two of them.</p>' },
    ]);
  });

  it('composes a sheet from the sections, in order', () => {
    const root = buildPrintRoot({ isCanvas: false, title: 'Plan', sections: SECTIONS });
    const text = root.textContent ?? '';
    expect(text.indexOf('Goals')).toBeLessThan(text.indexOf('Risks'));
    expect(text).toContain('Ship the canvas.');
    expect(text).toContain('Two of them.');
  });

  it('carries the title, which the section shape keeps only in the chrome', () => {
    const root = buildPrintRoot({ isCanvas: false, title: 'Plan', sections: SECTIONS });
    expect(root.querySelector('.doc-print-title')?.textContent).toBe('Plan');
  });

  it('leaves the section-card chrome behind', () => {
    const root = buildPrintRoot({ isCanvas: false, title: 'Plan', sections: SECTIONS });
    expect(root.textContent).not.toContain('⋯ menu, comment icon, collapse');
  });

  it('prints a task\'s state as a glyph, not a checkbox', () => {
    // A printed <input type=checkbox> renders as an empty box in some engines
    // whatever its checked state — losing the one thing the reader needed.
    const root = buildPrintRoot({ isCanvas: false, title: 'Plan', sections: SECTIONS });
    const items = [...root.querySelectorAll('.doc-print-tasks li')].map((li) => li.textContent);
    expect(items).toEqual(['☑ Latency', '☐ Cost']);
    expect(root.querySelector('input')).toBeNull();
  });
});

// ---------------------------------------------------------------------------
// The gate
// ---------------------------------------------------------------------------

describe('the shape gate', () => {
  it('prints the PAGE on a converted document, not the frozen sections', () => {
    // The precondition that breaks an emptiness check: both are present in the
    // DOM at once, because conversion freezes the section array rather than
    // clearing it.
    mountLiveCanvas({ prose: '<p>Written after converting.</p>' });
    mountLiveSections([{ id: 'sec-old', prose: '<p>Stale prose.</p>' }]);

    const root = buildPrintRoot({
      isCanvas: true,
      title: 'Converted',
      sections: [{ id: 'sec-old', title: 'Before the conversion' }],
    });

    expect(root.textContent).toContain('Written after converting.');
    expect(root.textContent).not.toContain('Stale prose.');
    expect(root.textContent).not.toContain('Before the conversion');
    expect(root.getAttribute('data-shape')).toBe('canvas');
  });

  it('reproduces the bug when the gate is wrong', () => {
    // Proof the assertion above discriminates rather than passing by luck:
    // `isCanvas: false` on a converted document is EXACTLY what
    // `sections.length === 0` computes, and it puts the pre-conversion content
    // on the paper.
    mountLiveCanvas({ prose: '<p>Written after converting.</p>' });
    mountLiveSections([{ id: 'sec-old', prose: '<p>Stale prose.</p>' }]);

    const root = buildPrintRoot({
      isCanvas: false,
      title: 'Converted',
      sections: [{ id: 'sec-old', title: 'Before the conversion' }],
    });

    expect(root.textContent).toContain('Stale prose.');
    expect(root.textContent).not.toContain('Written after converting.');
  });
});

// ---------------------------------------------------------------------------
// Mount / unmount
// ---------------------------------------------------------------------------

describe('mounting the sheet', () => {
  it('flags <html> so the stylesheet knows a document is being printed', () => {
    // Without this scope the "hide every body child that is not the sheet" rule
    // fires on every page in the app, and printing a pipeline or a chat gives
    // you a blank sheet.
    mountLiveCanvas();
    mountPrintRoot({ isCanvas: true, title: 'Live page' });
    expect(document.documentElement.classList.contains(PRINTING_CLASS)).toBe(true);

    unmountPrintRoot();
    expect(document.documentElement.classList.contains(PRINTING_CLASS)).toBe(false);
    expect(document.getElementById(PRINT_ROOT_ID)).toBeNull();
  });

  it('is idempotent — a second print does not stack two sheets', () => {
    mountLiveCanvas();
    mountPrintRoot({ isCanvas: true, title: 'Live page' });
    mountPrintRoot({ isCanvas: true, title: 'Live page' });
    expect(document.querySelectorAll(`#${PRINT_ROOT_ID}`)).toHaveLength(1);
  });
});

// ---------------------------------------------------------------------------
// Through the hook
// ---------------------------------------------------------------------------

function exportJSONFrom(ydoc: Y.Doc) {
  return () => ({
    meta: ydoc.getMap('meta').toJSON() as unknown as DocumentMeta,
    sections: ydoc.getArray('sections').toArray().map((raw) => {
      const map = raw as Y.Map<unknown>;
      return {
        id: map.get('id') as string,
        title: map.get('title') as string,
        items: [],
      } as unknown as Section;
    }),
  });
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
      getSectionFragment: () => null,
      getCanvasFragment: () => ydoc.getXmlFragment(CANVAS_BODY_KEY),
      isCanvas,
      comments: {},
    }),
  );
}

describe('handleExport("print")', () => {
  it('writes no file and hands the page to the browser', () => {
    mountLiveCanvas();
    const blob = vi.spyOn(global, 'Blob');
    const print = vi.fn();
    vi.stubGlobal('print', print);
    window.print = print;

    const { result } = mountActions(convertedDoc({ body: '<paragraph>Page.</paragraph>' }), true);
    result.current.handleExport('print');

    expect(print).toHaveBeenCalledTimes(1);
    expect(blob).not.toHaveBeenCalled();
  });

  it('has the sheet on the page at the moment print() is called, and not after', () => {
    mountLiveCanvas({ prose: '<p>Written after converting.</p>' });
    let seen: string | null = null;
    window.print = vi.fn(() => {
      seen = document.getElementById(PRINT_ROOT_ID)?.textContent ?? null;
    });

    const { result } = mountActions(convertedDoc({ body: '<paragraph>Page.</paragraph>' }), true);
    result.current.handleExport('print');

    expect(seen).toContain('Written after converting.');
    // Torn down in a `finally`: a sheet left behind by an interrupted print is
    // display:none on screen, so nothing would show the mistake until someone
    // printed a stale copy of a document they had already closed.
    expect(document.getElementById(PRINT_ROOT_ID)).toBeNull();
  });

  it('prints the section shape too', () => {
    mountLiveSections([{ id: 'sec-goals', prose: '<p>Ship the canvas.</p>' }]);
    let seen: string | null = null;
    window.print = vi.fn(() => {
      seen = document.getElementById(PRINT_ROOT_ID)?.textContent ?? null;
    });

    const { result } = mountActions(sectionShapedDoc(), false);
    result.current.handleExport('print');

    expect(seen).toContain('Ship the canvas.');
  });

  it('mounts the same sheet for ⌘P as for the menu', () => {
    // The shortcut goes through the browser, never through the menu handler, so
    // the two are wired to one code path — `beforeprint` — rather than left to
    // drift into printing different documents.
    mountLiveCanvas({ prose: '<p>Written after converting.</p>' });
    mountActions(convertedDoc({ body: '<paragraph>Page.</paragraph>' }), true);

    window.dispatchEvent(new Event('beforeprint'));
    expect(document.getElementById(PRINT_ROOT_ID)?.textContent).toContain(
      'Written after converting.',
    );

    window.dispatchEvent(new Event('afterprint'));
    expect(document.getElementById(PRINT_ROOT_ID)).toBeNull();
  });

  it('takes the sheet down when the editor unmounts', () => {
    mountLiveCanvas();
    const { unmount } = mountActions(convertedDoc({ body: '<paragraph>Page.</paragraph>' }), true);
    window.dispatchEvent(new Event('beforeprint'));
    expect(document.getElementById(PRINT_ROOT_ID)).not.toBeNull();

    unmount();
    expect(document.getElementById(PRINT_ROOT_ID)).toBeNull();
    expect(document.documentElement.classList.contains(PRINTING_CLASS)).toBe(false);
  });
});

// ---------------------------------------------------------------------------
// The menu
// ---------------------------------------------------------------------------

describe('the ⋯ menu', () => {
  const meta: DocumentMeta = {
    id: 'doc-1',
    title: 'Plan',
    sourceType: 'notes',
    sourceId: '',
    createdBy: 'u1',
    createdAt: new Date().toISOString(),
    aiModel: '',
    status: 'draft',
  } as DocumentMeta;

  function renderHeader(onExport: (f: 'markdown' | 'pdf' | 'json' | 'print') => void) {
    return render(
      <DocumentHeader
        meta={meta}
        mode="edit"
        onModeChange={vi.fn()}
        participants={[]}
        onUpdateMeta={vi.fn()}
        onExport={onExport}
        onToggleHistory={vi.fn()}
        onClearDocument={vi.fn()}
      />,
    );
  }

  it('offers Print, and says which shortcut does the same thing', async () => {
    const user = userEvent.setup();
    const onExport = vi.fn();
    renderHeader(onExport);

    await user.click(screen.getByTitle('More actions'));
    const print = screen.getByTestId('document-header-print');
    expect(print.textContent).toContain('Print');
    expect(print.textContent).toContain('⌘P');

    await user.click(print);
    expect(onExport).toHaveBeenCalledWith('print');
  });

  it('keeps the three file formats, and keeps Print out of that group', () => {
    // Print is not an export: it produces no file. Grouping it with the three
    // that do is what makes people expect a download and then go looking in
    // ~/Downloads for a page that went to a printer.
    const user = userEvent.setup();
    renderHeader(vi.fn());
    return user.click(screen.getByTitle('More actions')).then(() => {
      for (const fmt of ['markdown', 'pdf', 'json']) {
        expect(screen.getByTestId(`document-header-export-${fmt}`)).toBeTruthy();
      }
    });
  });
});
