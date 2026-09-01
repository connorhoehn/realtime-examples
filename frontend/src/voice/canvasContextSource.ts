// frontend/src/voice/canvasContextSource.ts
//
// What the canvas editor was showing at the instant push-to-talk was pressed.
//
// This is the piece that decides WHERE a dictated remark lands, and it is the
// difference between a feature that works and one that technically runs. The
// existing sampler (`lib/captureContext.ts`) only knows the route, so on a
// canvas document every utterance resolves to:
//
//     tier 'route' -> confidence 'low' -> tierFromContext() -> 'low'
//                  -> attachStateForTier() -> 'inbox'
//
// i.e. every spoken remark lands in the inbox, attached to nothing, forever.
// Reading the live selection promotes that to tier 'selection' /
// confidence 'exact', which is the only rung that produces `attachState:
// 'attached'`.
//
// ---------------------------------------------------------------------------
// The rule this file obeys
// ---------------------------------------------------------------------------
//
//     RULES PICK THE TARGET, THE MODEL ONLY PICKS THE ACTION.
//
// Everything here is read deterministically off the editor state. Nothing is
// inferred from the words that were spoken, and nothing downstream may
// re-derive `sectionId` from the utterance (platform-api's workItem.ts states
// the same rule at the point of persistence).
//
// ---------------------------------------------------------------------------
// Registry, not React context
// ---------------------------------------------------------------------------
//
// `sampleContext()` is called imperatively at an arbitrary instant, twice per
// utterance, and must be synchronous — it runs BEFORE the microphone permission
// prompt, and a sample read after that prompt resolves describes a different
// screen. A React context holding "the current selection" would re-render every
// consumer on every cursor move. Publishers push; the sampler pulls.
//
// ---------------------------------------------------------------------------
// Borrowed, not forked
// ---------------------------------------------------------------------------
//
// The anchor is a `CanvasAnchor` produced by realtime-modules'
// adapters/tiptap/canvas/anchors.ts — Y.js relative positions, base64-encoded,
// which survive other people editing the same paragraph. That module is owned
// by the comment-anchor work and is used here through its published API only
// (`createAnchor` + `plainRangeFromPm`). Nothing here reimplements it.

import {
  createAnchor,
  plainRangeFromPm,
  type CanvasAnchor,
} from '@connorhoehn/realtime-modules/adapters/tiptap';
import { CANVAS_BODY_KEY } from '@connorhoehn/realtime-modules/client';
import type { CaptureContextSample } from '@connorhoehn/realtime-modules/client/voice';

/**
 * The minimum an editor must expose to be sampled. Deliberately structural
 * rather than importing Tiptap's `Editor` — this file must not pull the editor
 * bundle into the capture path, and a narrow shape is also trivially fakeable
 * in a test.
 */
export interface SampleableEditor {
  state: {
    doc: unknown;
    selection: { from: number; to: number; empty: boolean };
  };
}

/**
 * Turns a plain-text range into an encoded anchor.
 *
 * Defaults to realtime-modules' `createAnchor`. It is a seam for two reasons,
 * one structural and one immediate:
 *
 *  * anchors.ts is owned by the comment-anchor work and is still changing.
 *    Depending on a function-shaped contract rather than reaching into that
 *    module means its internals can move without touching the capture path.
 *  * realtime-modules ships CommonJS (`type: "commonjs"`), so it resolves
 *    `yjs` to `dist/yjs.cjs`, while this ESM frontend resolves the same
 *    specifier to `dist/yjs.mjs`. Those are two module instances with two
 *    different `Y.XmlText` classes, and anchors.ts's walker is written with
 *    `node instanceof Y.XmlText`. Under Vitest the two halves do not agree and
 *    `createAnchor` throws `anchor N..M is outside the document (length 0)` on
 *    a document that demonstrably has text. See the note in the test file.
 */
export type AnchorFactory = (
  ydoc: unknown,
  fragmentKey: string,
  from: number,
  to: number,
) => CanvasAnchor;

export interface CanvasRegistration {
  /** The live editor. */
  editor: SampleableEditor;
  /** The Y.Doc backing it — the anchor factory encodes positions against this. */
  ydoc: unknown;
  /** Y root the canvas body lives in. Defaults to `CANVAS_BODY_KEY`. */
  fragmentKey?: string;
  /** Document this editor is showing, for cross-checking the route. */
  documentId: string;
  /** Override the anchor encoder. Defaults to `createAnchor`. */
  anchorFactory?: AnchorFactory;
}

let registration: CanvasRegistration | null = null;

/**
 * A canvas page registers its live editor here on mount and clears it on
 * unmount. A stale registration is worse than none — it would anchor a remark
 * into a document the user has navigated away from — so unregister is not
 * optional and `buildDictationSample` cross-checks the route anyway.
 */
export function registerCanvasEditor(reg: CanvasRegistration): () => void {
  registration = reg;
  return () => {
    if (registration === reg) registration = null;
  };
}

/** Test seam / hard reset. */
export function __resetCanvasContext(): void {
  registration = null;
}

/**
 * Nearest heading at or before `pos`, by ProseMirror position.
 *
 * Headings carry a stable `anchorId` (adapters/tiptap/canvas/HeadingAnchor.ts,
 * rendered as the HTML `id` and surviving markdown as `{#id}`). The canvas has
 * no section nodes — it is one continuous body — so "which section is this in"
 * is answered by the last heading above the cursor, which is exactly what a
 * reader would say if you asked them.
 *
 * Returns undefined above the first heading. That is honest: text before any
 * heading is in no section, and inventing one would be the confident wrong
 * answer this whole path is built to avoid.
 */
export function sectionIdAtPosition(doc: unknown, pos: number): string | undefined {
  const node = doc as {
    descendants?: (
      f: (n: { type?: { name?: string }; attrs?: Record<string, unknown> }, p: number) => void,
    ) => void;
  };
  if (typeof node.descendants !== 'function') return undefined;

  let found: string | undefined;
  node.descendants((child, childPos) => {
    if (childPos > pos) return;
    if (child.type?.name !== 'heading') return;
    const id = child.attrs?.['anchorId'];
    if (typeof id === 'string' && id) found = id; // last one wins == nearest above
  });
  return found;
}

/**
 * Read the current selection as the ladder's top rung.
 *
 * Returns undefined when there is nothing addressable — a collapsed caret, or a
 * range `plainRangeFromPm` refuses (a lone image, a gap between blocks). The
 * ladder then falls through to the section/route rungs on its own.
 */
export function sampleCanvasSelection(): CaptureContextSample['selection'] | undefined {
  const reg = registration;
  if (!reg) return undefined;

  const { from, to, empty } = reg.editor.state.selection;
  if (empty || to <= from) return undefined;

  // PM positions -> the plain-text offset space anchors.ts works in.
  const range = plainRangeFromPm(reg.editor.state.doc as never, from, to);
  if (!range) return undefined;

  let anchor: CanvasAnchor;
  try {
    const encode: AnchorFactory =
      reg.anchorFactory ??
      ((ydoc, key, from2, to2) => createAnchor(ydoc as never, key, from2, to2));
    anchor = encode(reg.ydoc, reg.fragmentKey ?? CANVAS_BODY_KEY, range.from, range.to);
  } catch {
    // The Y.Doc has not seen the text yet (a document still syncing). No
    // anchor is a valid outcome; a wrong one is not.
    return undefined;
  }

  const sectionId = sectionIdAtPosition(reg.editor.state.doc, from);

  return {
    // `sectionId` is required for the ladder to score this rung as 'selection'.
    // Above the first heading there is no section, so the selection cannot be
    // the top rung and we let the ladder degrade rather than fake an id.
    ...(sectionId ? { sectionId } : { sectionId: '' }),
    // relPos is the WHOLE encoded anchor, not just its start: the consumer that
    // re-resolves it needs both endpoints and the version tag. It is opaque to
    // everything between here and there, exactly as ContextAnchor.relPos
    // documents.
    relPos: JSON.stringify(anchor),
    quote: anchor.quote,
  };
}

/**
 * Which section holds the caret, when there is no selection to speak of.
 * The ladder's second rung: survives any edit inside the section.
 */
export function sampleCanvasFocus(): { sectionId: string } | undefined {
  const reg = registration;
  if (!reg) return undefined;
  const sectionId = sectionIdAtPosition(reg.editor.state.doc, reg.editor.state.selection.from);
  return sectionId ? { sectionId } : undefined;
}

/** Route entity. Only `/documents/:id` is claimed, matching lib/captureContext. */
export function routeEntityFor(
  pathname: string,
): { entityType: string; entityId: string } | undefined {
  const doc = /^\/documents\/([^/]+)/.exec(pathname);
  if (doc?.[1]) return { entityType: 'document', entityId: decodeURIComponent(doc[1]) };
  return undefined;
}

/**
 * The sample handed to `useDictation`. Synchronous, cheap, and side-effect free.
 *
 * A registration for a DIFFERENT document than the route names is dropped
 * rather than used: it means we navigated and the old editor has not unmounted
 * yet, and anchoring a remark into the previous document is precisely the
 * mis-attachment this design refuses to make.
 */
export function buildDictationSample(pathname: string): CaptureContextSample {
  const route = routeEntityFor(pathname);
  if (!route) return {};

  const reg = registration;
  if (!reg || reg.documentId !== route.entityId) return { route };

  const selection = sampleCanvasSelection();
  if (selection?.sectionId) return { route, selection };

  const focus = sampleCanvasFocus();
  return { route, ...(focus ? { focusedSection: focus } : {}) };
}
