// frontend/src/components/doc-editor/useDocumentActions.ts
//
// Custom hook encapsulating demo loading, document clear, and export logic.
// Extracted from DocumentEditorPage to reduce that file's responsibilities.

import { useState, useCallback, useEffect, useRef } from 'react';
import type { UseWebSocketReturn } from '../../hooks/useWebSocket';
import type { XmlFragment } from 'yjs';
import type { CommentThread } from '../../types/document';
import { parseMarkdownToSections } from '../../utils/markdownParser';
import { exportToMarkdown } from '../../utils/documentExport';
import { DEMO_MARKDOWN } from '../../utils/demoDocument';

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

/**
 * Extract plain text from a Y.XmlFragment.
 */
function xmlFragmentToText(frag: { toString(): string }): string {
  const xml = frag.toString();
  return xml
    .replace(/<\/?(paragraph|heading|blockquote|codeBlock|bulletList|orderedList|listItem|taskList|taskItem|horizontalRule|hardBreak|doc)[^>]*>/g, '\n')
    .replace(/<[^>]+>/g, '')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

/**
 * The canvas body, as markdown.
 *
 * A page-shaped document keeps its content in ONE XmlFragment, not in
 * `sections` — so an export built from `data.sections` produced a file with a
 * title and nothing under it. Silently: you get a download, it opens, and your
 * document is not in it.
 *
 * Structure is read from the node names rather than stripped out, because
 * "Export Markdown" that flattens every heading and list into loose lines is
 * only half an answer.
 */
export function canvasFragmentToMarkdown(frag: { toString(): string } | null): string {
  const xml = frag?.toString()?.trim();
  if (!xml) return '';
  if (typeof DOMParser === 'undefined') return '';

  const parsed = new DOMParser().parseFromString(`<doc>${xml}</doc>`, 'text/xml');
  if (parsed.querySelector('parsererror')) return '';

  const textOf = (el: Element) => (el.textContent ?? '').replace(/\s+/g, ' ').trim();

  /**
   * ProseMirror's node names, recovered from what yjs actually serialises.
   *
   * `Y.XmlFragment.toString()` calls `nodeName.toLocaleLowerCase()`, so a
   * `bulletList` node comes back as `<bulletlist>`. Matching the camelCase
   * schema names therefore worked only by ACCIDENT, for `heading` and
   * `paragraph`, which are already lowercase — every list, task list, code
   * block and rule missed its case, fell through to `default`, and was
   * flattened into loose paragraph text. An exported document lost all of its
   * structure while still opening and still looking plausible.
   */
  const CANONICAL: Record<string, string> = {
    bulletlist: 'bulletList',
    orderedlist: 'orderedList',
    tasklist: 'taskList',
    listitem: 'listItem',
    taskitem: 'taskItem',
    codeblock: 'codeBlock',
    horizontalrule: 'horizontalRule',
  };
  const nameOf = (el: Element) => CANONICAL[el.nodeName.toLowerCase()] ?? el.nodeName.toLowerCase();

  const block = (el: Element, depth: number): string[] => {
    const name = nameOf(el);
    const indent = '  '.repeat(depth);
    switch (name) {
      case 'heading': {
        const level = Number(el.getAttribute('level') ?? '1');
        return [`${'#'.repeat(Math.min(Math.max(level, 1), 6))} ${textOf(el)}`];
      }
      case 'paragraph':
        return textOf(el) ? [textOf(el)] : [];
      case 'blockquote':
        return [`> ${textOf(el)}`];
      case 'codeBlock':
        return ['```', el.textContent ?? '', '```'];
      case 'horizontalRule':
        return ['---'];
      case 'bulletList':
      case 'orderedList':
      case 'taskList': {
        const out: string[] = [];
        let n = 1;
        for (const li of Array.from(el.children)) {
          const marker =
            nameOf(li) === 'taskItem'
              ? (li.getAttribute('checked') === 'true' ? '- [x] ' : '- [ ] ')
              : name === 'orderedList'
                ? `${n++}. `
                : '- ';
          out.push(`${indent}${marker}${textOf(li)}`);
          // Nested lists hang off the item, so they are walked, not flattened.
          for (const child of Array.from(li.children)) {
            if (/List$/.test(child.nodeName)) out.push(...block(child, depth + 1));
          }
        }
        return out;
      }
      // A diagram is a picture; markdown has nowhere to put it, and dropping
      // it silently would misrepresent the document's length.
      case 'macro':
        return [`_[${el.getAttribute('data-macro') ?? 'macro'}]_`];
      default:
        return textOf(el) ? [textOf(el)] : [];
    }
  };

  const root = parsed.documentElement;
  const lines: string[] = [];
  for (const el of Array.from(root.children)) lines.push(...block(el, 0), '');
  return lines.join('\n').replace(/\n{3,}/g, '\n\n').trim();
}

/**
 * Minimal markdown-to-HTML converter for PDF export.
 */
function simpleMarkdownToHtml(md: string): string {
  return md
    .split('\n')
    .map(line => {
      if (line.startsWith('### ')) return `<h3>${line.slice(4)}</h3>`;
      if (line.startsWith('## ')) return `<h2>${line.slice(3)}</h2>`;
      if (line.startsWith('# ')) return `<h1>${line.slice(2)}</h1>`;
      if (line.startsWith('> ')) return `<blockquote>${line.slice(2)}</blockquote>`;
      if (line.startsWith('- [x] ')) return `<li>&#9745; ${line.slice(6)}</li>`;
      if (line.startsWith('- [ ] ')) return `<li>&#9744; ${line.slice(6)}</li>`;
      if (line.startsWith('- ')) return `<li>${line.slice(2)}</li>`;
      if (line.trim() === '') return '<br/>';
      return `<p>${line}</p>`;
    })
    .join('\n')
    .replace(/\*\*(.+?)\*\*/g, '<strong>$1</strong>')
    .replace(/\*(.+?)\*/g, '<em>$1</em>')
    .replace(/`([^`]+)`/g, '<code>$1</code>');
}

/**
 * Write the export out, in whichever of the three formats was asked for.
 *
 * Both shapes converge here — they differ only in how the markdown was
 * produced, and keeping one writer is what stops the canvas branch from
 * quietly growing its own (differently broken) copy of the PDF path.
 */
function writeExport(
  format: 'markdown' | 'pdf' | 'json',
  title: string | undefined,
  markdown: string,
  json: unknown,
) {
  const name = title || 'document';

  if (format === 'json') {
    const blob = new Blob([JSON.stringify(json, null, 2)], { type: 'application/json' });
    downloadBlob(blob, `${name}.json`);
    return;
  }

  if (format === 'markdown') {
    const blob = new Blob([markdown], { type: 'text/markdown' });
    downloadBlob(blob, `${name}.md`);
    return;
  }

  const printWindow = window.open('', '_blank');
  if (!printWindow) return;
  printWindow.document.write(`
    <html>
    <head>
      <title>${title || 'Document'}</title>
      <style>
        body { font-family: system-ui, sans-serif; max-width: 800px; margin: 40px auto; padding: 0 20px; color: #1e293b; line-height: 1.6; }
        h1 { font-size: 24px; border-bottom: 1px solid #e2e8f0; padding-bottom: 8px; }
        h2 { font-size: 18px; margin-top: 24px; }
        h3 { font-size: 14px; color: #64748b; }
        ul { padding-left: 20px; }
        li { margin: 4px 0; }
        blockquote { border-left: 3px solid #e2e8f0; margin: 8px 0; padding: 4px 12px; color: #64748b; }
        code { background: #f1f5f9; padding: 2px 4px; border-radius: 3px; font-size: 13px; }
        @media print { body { margin: 0; } }
      </style>
    </head>
    <body>${simpleMarkdownToHtml(markdown)}</body>
    </html>
  `);
  printWindow.document.close();
  printWindow.print();
}

function downloadBlob(blob: Blob, filename: string) {
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  a.click();
  URL.revokeObjectURL(url);
}

// ---------------------------------------------------------------------------
// Print
//
// Print is the third format and it is NOT a file write — it is a stylesheet.
// The rules live in @connorhoehn/ui-components' styles.css (search for
// "BEGIN: print"); this module's only job is to put ONE element on the page for
// those rules to point at.
//
// ## Why a detached sheet rather than printing the editor where it stands
//
// The tempting version is `@media print { .app-chrome { display: none } }` over
// the live DOM. It does not survive contact with this editor:
//
//   * the sheet lives inside a `overflow-y-auto` workspace with a MEASURED
//     pixel height. A print of a scroll container is one screenful, and the
//     rest of the document is simply not on the paper — silently.
//   * the sheet carries an inline `zoom` from the status bar. `zoom: 1.5` on
//     paper is a document printed at 150%.
//   * `px-[11.76cqi]` is a percentage of a CONTAINER that does not exist once
//     the page is laid out against physical paper.
//   * the chrome that must go (sidebar, header, toolbar, ruler, gutter,
//     outline, status bar, suggestion pane, the floating call widget) lives in
//     six files owned by four other people, and a print rule naming each one
//     goes stale the first time a seventh appears.
//
// So the printed page is BUILT: a fresh `.doc-page` with no width, no zoom, no
// container padding and no scroll parent, holding a clone of the live prose.
// The stylesheet then hides every body child that is not it — one rule, and it
// keeps working when the app grows another panel.
// ---------------------------------------------------------------------------

/**
 * The formats the ⋯ menu offers.
 *
 * `print` is the odd one out: the other three produce a file, and this one
 * produces the page. It is listed here rather than in a separate union so that
 * a caller cannot offer it in the menu without the handler knowing about it.
 */
export type DocumentExportFormat = 'markdown' | 'pdf' | 'json' | 'print';

/** The id the print stylesheet targets. There is only ever one. */
export const PRINT_ROOT_ID = 'doc-print-root';

/** What `buildPrintRoot` needs to know about a section-shaped document. */
export interface PrintSection {
  id: string;
  title: string;
  items?: ReadonlyArray<{ id: string; text: string; status?: string }>;
}

export interface BuildPrintRootArgs {
  /** `meta.schemaVersion >= 2`. Never `sections.length === 0` — see `isCanvas`. */
  isCanvas: boolean;
  title?: string;
  /** Legacy shape only. Ignored on a canvas. */
  sections?: ReadonlyArray<PrintSection>;
  /**
   * Used only when there is no live prose in the DOM to clone — printing from
   * a mode that does not mount the editor, for instance. Without it that case
   * prints a title and a blank sheet, which is the same silent half-answer the
   * markdown export used to give.
   */
  fallbackMarkdown?: string;
}

/**
 * Nodes inside the prose that are PRESENCE, not content.
 *
 * A remote caret is a claim about who is looking at the document right now.
 * On paper it is a coloured tick with someone's name floating beside it and no
 * way to tell what it meant. Removed here rather than hidden in CSS because
 * the label is absolutely positioned and would still reserve a line box.
 */
const LIVE_ONLY_SELECTORS = [
  '[data-testid="remote-cursor"]',
  '[data-testid="remote-selection"]',
  '[data-remote-user]',
  '.ProseMirror-gapcursor',
  '.ProseMirror-trailingBreak',
  '.ProseMirror-separator',
] as const;

/**
 * A clone of live prose, with the editing apparatus taken off it.
 *
 * The `ProseMirror` class is deliberately KEPT: every document typography rule
 * in the library is `.doc-page .ProseMirror …`, so stripping it would print the
 * page in the browser's default serif with no heading scale — a page that still
 * "prints" and is unrecognisable as the document on screen.
 */
export function normalizeProseForPrint(el: HTMLElement): HTMLElement {
  el.removeAttribute('contenteditable');
  el.removeAttribute('tabindex');
  el.removeAttribute('role');
  el.setAttribute('spellcheck', 'false');
  for (const sel of LIVE_ONLY_SELECTORS) {
    for (const node of Array.from(el.querySelectorAll(sel))) node.remove();
  }
  for (const node of Array.from(el.querySelectorAll('[contenteditable]'))) {
    node.removeAttribute('contenteditable');
  }
  // A placeholder is an invitation to type. Nobody types on paper.
  for (const node of Array.from(el.querySelectorAll('[data-placeholder]'))) {
    node.removeAttribute('data-placeholder');
  }
  return el;
}

/**
 * The view-mode class the reader currently has selected, if any.
 *
 * `suggestion-view-simple-markup` is what makes Word's "Simple Markup" read
 * clean, and it is set on an ancestor of the editor — an ancestor the detached
 * print sheet does not have. Without carrying it across, a reader who had
 * chosen the clean view would print full markup, which is the opposite of what
 * they asked for and exactly the kind of thing nobody checks before handing a
 * document to someone.
 */
export function suggestionViewClass(from: Element | null): string | null {
  for (let el: Element | null = from; el; el = el.parentElement) {
    for (const cls of Array.from(el.classList)) {
      if (cls.startsWith('suggestion-view-')) return cls;
    }
  }
  return null;
}

/**
 * Build the sheet that will be printed. Pure apart from reading the live DOM.
 *
 * BOTH shapes land here, and they differ only in where the prose comes from:
 *
 *   canvas   ONE `.doc-page .ProseMirror`, cloned whole. Tables, images and
 *            headings come across as rendered, which is the whole reason to
 *            clone rather than re-render from markdown.
 *   legacy   one `.ProseMirror` per section, each under its section title,
 *            with the section's task items after it. The section shape has no
 *            paper on screen at all — it is a stack of cards — so there is no
 *            sheet to clone and the sheet is composed instead.
 */
export function buildPrintRoot(
  args: BuildPrintRootArgs,
  doc: Document = document,
): HTMLElement {
  const host = doc.createElement('div');
  host.id = PRINT_ROOT_ID;
  // Not `aria-hidden`: on screen the element is display:none, and during a
  // print it is the only thing on the page — hiding it from AT would hide the
  // document from a screen reader driving the print preview.
  host.setAttribute('data-shape', args.isCanvas ? 'canvas' : 'sections');

  const sheet = doc.createElement('article');
  sheet.className = 'doc-page doc-print-sheet';
  const body = doc.createElement('div');
  body.className = 'doc-page__body';
  sheet.appendChild(body);
  host.appendChild(sheet);

  const liveSheet = args.isCanvas ? doc.querySelector('.doc-page') : null;
  const viewClass = suggestionViewClass(liveSheet);
  if (viewClass) host.classList.add(viewClass);

  const prose: HTMLElement[] = [];

  if (args.isCanvas) {
    const live = doc.querySelector('.doc-page .ProseMirror');
    if (live) prose.push(normalizeProseForPrint(live.cloneNode(true) as HTMLElement));
  } else {
    for (const section of args.sections ?? []) {
      const heading = doc.createElement('h2');
      heading.textContent = section.title;
      prose.push(heading);

      const live = doc.getElementById(`section-${section.id}`)?.querySelector('.ProseMirror');
      if (live) prose.push(normalizeProseForPrint(live.cloneNode(true) as HTMLElement));

      if (section.items && section.items.length > 0) {
        const list = doc.createElement('ul');
        list.className = 'doc-print-tasks';
        for (const item of section.items) {
          const li = doc.createElement('li');
          // The glyph, not a live checkbox: a printed checkbox input renders as
          // an empty box in some engines regardless of its checked state, so
          // the one thing the reader needs — done or not — is the thing that
          // goes missing.
          const done = item.status === 'done' || item.status === 'acked';
          li.textContent = `${done ? '☑' : '☐'} ${item.text}`;
          list.appendChild(li);
        }
        prose.push(list);
      }
    }
  }

  // Nothing to clone — the editor is not mounted in this mode. Re-render from
  // markdown rather than print an empty sheet.
  if (prose.length === 0 && args.fallbackMarkdown) {
    const rendered = doc.createElement('div');
    rendered.className = 'ProseMirror';
    rendered.innerHTML = simpleMarkdownToHtml(args.fallbackMarkdown);
    prose.push(rendered);
  }

  // The title, once.
  //
  // A canvas page normally opens with its own <h1>, and a second one above it
  // prints the name of the document twice. A section-shaped document keeps its
  // title in the header chrome, which is not on the paper, so there it is the
  // only place the title can come from.
  const firstIsHeading = prose[0]?.firstElementChild?.tagName === 'H1';
  if (args.title && !(args.isCanvas && firstIsHeading)) {
    const h1 = doc.createElement('h1');
    h1.className = 'doc-print-title';
    h1.textContent = args.title;
    body.appendChild(h1);
  }

  for (const node of prose) body.appendChild(node);
  return host;
}

/**
 * Set on <html> for exactly as long as the sheet is mounted.
 *
 * The stylesheet's "hide every body child that is not the sheet" rule is scoped
 * to this class, and that scope is load-bearing in the OTHER direction: without
 * it, printing any page in the app that has no document on it — a pipeline, a
 * chat — hides everything and produces a blank sheet. That is a failure only a
 * user finds, on paper, after the fact.
 */
export const PRINTING_CLASS = 'doc-printing';

/** Put the sheet on the page. Idempotent — a second call replaces the first. */
export function mountPrintRoot(args: BuildPrintRootArgs, doc: Document = document): HTMLElement {
  unmountPrintRoot(doc);
  const root = buildPrintRoot(args, doc);
  doc.body.appendChild(root);
  doc.documentElement.classList.add(PRINTING_CLASS);
  return root;
}

/** Take it off again. Safe to call when nothing is mounted. */
export function unmountPrintRoot(doc: Document = document): void {
  doc.getElementById(PRINT_ROOT_ID)?.remove();
  doc.documentElement.classList.remove(PRINTING_CLASS);
}

// ---------------------------------------------------------------------------
// Hook
// ---------------------------------------------------------------------------

interface UseDocumentActionsArgs {
  documentId: string;
  userId: string;
  ws: UseWebSocketReturn;
  updateMeta: (meta: import('../../types/document').DocumentMeta) => void;
  addSection: (section: import('../../types/document').Section) => void;
  exportJSON: () => { meta: import('../../types/document').DocumentMeta; sections: import('../../types/document').Section[] } | null;
  getSectionFragment: (sectionId: string) => XmlFragment | null;
  /** The canvas body fragment, for page-shaped documents. Null on legacy ones. */
  getCanvasFragment?: () => XmlFragment | null;
  /**
   * Whether this document is page-shaped (`meta.schemaVersion >= 2`).
   *
   * This used to be inferred as `sections.length === 0`, and that inference is
   * WRONG on exactly the documents that matter most. Converting a document does
   * not clear the legacy roots — realtime-modules says so in as many words:
   * "ydoc.getArray('sections') ← kept, frozen, never read at version >= 2".
   * So every CONVERTED document still has a full section array, the inference
   * said "legacy", and Export wrote out the pre-conversion content. You got a
   * file, it opened, and everything typed on the page since the conversion was
   * missing from it — with no error and no empty file to tip you off.
   *
   * The gate is the schema version and nothing else.
   */
  isCanvas?: boolean;
  comments: Record<string, CommentThread[]>;
}

export function useDocumentActions({
  documentId,
  userId,
  ws,
  updateMeta,
  addSection,
  exportJSON,
  getSectionFragment,
  getCanvasFragment,
  isCanvas = false,
  comments,
}: UseDocumentActionsArgs) {
  const [demoLoaded, setDemoLoaded] = useState(false);

  // Read at print time, not at listener-registration time: `beforeprint` fires
  // from Cmd-P at any moment, and a listener closed over the first render's
  // `isCanvas` would print the pre-conversion shape of a document somebody
  // converted five minutes ago.
  const printSourceRef = useRef({ isCanvas, exportJSON, getCanvasFragment });
  printSourceRef.current = { isCanvas, exportJSON, getCanvasFragment };

  /** What goes on the paper, resolved fresh. */
  const printArgs = useCallback((): BuildPrintRootArgs => {
    const { isCanvas: canvas, exportJSON: read, getCanvasFragment: getBody } =
      printSourceRef.current;
    const data = read();
    const title = data?.meta?.title ?? '';
    if (canvas) {
      return {
        isCanvas: true,
        title,
        fallbackMarkdown: canvasFragmentToMarkdown(getBody?.() ?? null),
      };
    }
    return {
      isCanvas: false,
      title,
      sections: (data?.sections ?? []) as unknown as PrintSection[],
      fallbackMarkdown: data ? exportToMarkdown(data) : '',
    };
  }, []);

  // Cmd-P must print the same thing the menu prints. Hanging the mount off
  // `beforeprint` rather than off the menu handler is what gets that for free:
  // `window.print()` fires it too, so there is exactly one code path and no way
  // for the two to drift into printing different documents.
  useEffect(() => {
    if (typeof window === 'undefined' || typeof window.addEventListener !== 'function') return;
    const before = () => { mountPrintRoot(printArgs()); };
    const after = () => { unmountPrintRoot(); };
    window.addEventListener('beforeprint', before);
    window.addEventListener('afterprint', after);
    return () => {
      window.removeEventListener('beforeprint', before);
      window.removeEventListener('afterprint', after);
      // A sheet left behind by an interrupted print would sit in the DOM until
      // the next reload. It is display:none on screen, so nothing would show
      // the mistake until someone printed a stale copy of a closed document.
      unmountPrintRoot();
    };
  }, [printArgs]);

  const handlePrint = useCallback(() => {
    // Mounted here as well as in `beforeprint`. `mountPrintRoot` is idempotent,
    // and this is what makes the menu work in an environment whose `print()`
    // does not fire the event.
    mountPrintRoot(printArgs());
    try {
      if (typeof window !== 'undefined' && typeof window.print === 'function') {
        // Blocking in every engine that ships it: control returns once the
        // dialog closes, so this is also the fallback teardown for a browser
        // that never fires `afterprint`.
        window.print();
      }
    } finally {
      unmountPrintRoot();
    }
  }, [printArgs]);

  const handleLoadDemo = useCallback(() => {
    const parsed = parseMarkdownToSections(DEMO_MARKDOWN);

    updateMeta({
      id: documentId,
      title: parsed.meta.title || 'Untitled',
      sourceType: 'notes',
      sourceId: '',
      createdBy: userId,
      createdAt: new Date().toISOString(),
      aiModel: '',
      status: 'draft',
    });

    for (const section of parsed.sections) {
      addSection({
        id: section.id,
        type: section.type,
        title: section.title,
        collapsed: false,
        items: section.items,
      });
    }

    setDemoLoaded(true);
  }, [documentId, userId, updateMeta, addSection]);

  const handleClearDocument = useCallback(() => {
    ws.sendMessage({
      service: 'crdt',
      action: 'clearDocument',
      channel: `doc:${documentId}`,
    });
    setDemoLoaded(false);
  }, [ws, documentId]);

  const handleExport = useCallback((format: DocumentExportFormat) => {
    // Print writes no file. It is the only format whose output is the page
    // itself, so it leaves before anything here touches a Blob.
    if (format === 'print') {
      handlePrint();
      return;
    }

    const data = exportJSON();
    if (!data) return;

    // A page-shaped document keeps its whole body in ONE fragment. Its
    // `sections` array may still be full — conversion freezes it rather than
    // clearing it — but nothing renders it and nothing may export it, so the
    // canvas branch replaces the section list rather than adding to it.
    if (isCanvas) {
      const canvasMarkdown = canvasFragmentToMarkdown(getCanvasFragment?.() ?? null);
      // Frozen legacy sections are not this document. Shipping them under
      // `sections` in a JSON export presents pre-conversion content as the
      // current document, which is the same lie the markdown export was told.
      data.sections = [];
      (data as unknown as { body: string }).body = canvasMarkdown;
      // Comments on a canvas are anchored to text ranges, so they are filed
      // under an empty section id rather than per section.
      const anchored = Object.values(comments).flat();
      if (anchored.length > 0) {
        (data as unknown as { comments: CommentThread[] }).comments = anchored;
      }
      writeExport(format, data.meta.title, canvasMarkdown
        ? `# ${data.meta.title || 'Document'}\n\n${canvasMarkdown}\n`
        : `# ${data.meta.title || 'Document'}\n`, data);
      return;
    }

    // Enrich sections with rich-text content and comments
    for (const section of data.sections) {
      const frag = getSectionFragment(section.id);
      if (frag) {
        (section as any).contentText = xmlFragmentToText(frag);
      }
      const sectionComments = comments[section.id];
      if (sectionComments && sectionComments.length > 0) {
        (section as any).comments = sectionComments;
      }
    }

    writeExport(format, data.meta.title, exportToMarkdown(data), data);
  }, [exportJSON, getSectionFragment, getCanvasFragment, isCanvas, comments, handlePrint]);

  return {
    demoLoaded,
    handleLoadDemo,
    handleClearDocument,
    handleExport,
    handlePrint,
  };
}
