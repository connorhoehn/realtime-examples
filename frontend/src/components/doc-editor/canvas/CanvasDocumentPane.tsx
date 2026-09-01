// frontend/src/components/doc-editor/canvas/CanvasDocumentPane.tsx
//
// The canvas document, mounted in the app.
//
// Everything below the surface already existed and was reachable only from
// Storybook: `useCanvasDocument` (the Y.Doc ⇄ canvas binding),
// `CanvasDocumentView` (the sheet), and `migrateLegacyDocument` (the sectioned →
// canvas transform). This file is the app's half: which Y.Doc, which user,
// which comments, and who is allowed to type.
//
// ## Why not `WrappedCanvasDocument`
//
// That wrapper is the supported glue, and it does not fit here. It owns the
// `materialize` call, so the app cannot get between the click and the
// conversion — and this app has to, because the section list must come off
// screen before a canvas editor may mount (see `onArm`). The wrapper is ~30
// lines of binding; what it does is inlined into `handleConvert` below,
// including the `unsupported` it carries back.
//
// ## The one gate
//
// `useCanvasDocument` reads `meta.schemaVersion`. At >= 2 the page is a canvas
// and this pane renders it; below that it renders the conversion PROMPT, never
// the conversion itself. Converting rewrites the user's document, and doing
// that because a page mounted is a surprise migration nobody asked for. The
// legacy roots are never cleared either way, so the caller keeps rendering
// `SectionList` until the flag flips.

import { useCallback, useMemo, useRef, useState } from 'react';
import type { Editor } from '@tiptap/react';
import type * as Y from 'yjs';
import {
  CanvasDocumentView,
  type CanvasUnsupportedForm,
} from '@connorhoehn/ui-components/doc-editor';
import { PresenceAvatars, Button } from '@connorhoehn/ui-components';
import { useCanvasDocument, CANVAS_BODY_KEY } from '@connorhoehn/realtime-modules/client';
import {
  MacroNode,
  HeadingAnchor,
  MarkdownClipboard,
  Callout,
  CanvasTextAlign,
} from '@connorhoehn/realtime-modules/adapters/tiptap';
import type { CommentThread, DocumentMeta, Participant, Section } from '../../../types/document';
import { buildLegacyCanvasModel } from './legacyDocModel';
import { useCanvasGutterItems } from './useCanvasGutterItems';
import { useGutterPreference } from './useGutterPreference';

/**
 * The canvas extension set.
 *
 * Frozen at module scope because ProseMirror builds its schema ONCE, at editor
 * construction: a fresh array per render is fine for identity (TiptapEditor
 * memoises on `[ydoc, fragment]`), but a set that actually varied would
 * silently not take effect.
 *
 * `CanvasLink` is deliberately absent. It replaces StarterKit's link mark and
 * therefore requires `StarterKit.configure(CANVAS_STARTER_KIT_OPTIONS)`, which
 * `TiptapEditor` does not expose — registering it anyway would put two `link`
 * marks in one schema. The cost is that `mention:` hrefs stay plain text; the
 * fix belongs in TiptapEditor, not here.
 */
const CANVAS_EXTENSIONS = [
  MacroNode,
  HeadingAnchor,
  MarkdownClipboard,
  Callout,
  CanvasTextAlign,
] as const;

export interface CanvasDocumentPaneProps {
  ydoc: Y.Doc;
  /**
   * The RAW provider, not the section cursor gate's proxy.
   *
   * The gate drops any caret write that carries no `sectionId` — that is its
   * whole job, because a dozen section editors share one awareness slot. A
   * canvas is ONE editor with no sections, so passing the gated provider would
   * silently suppress every remote caret on the page.
   */
  provider: Parameters<typeof CanvasDocumentView>[0]['provider'];
  user: { name: string; color: string };
  /** False makes the page REALLY read-only — no toolbar, no typing. */
  editable: boolean;
  /** Legacy substrate, read only to build the conversion's starting model. */
  meta: DocumentMeta | null;
  sections: readonly Section[];
  getSectionFragment: (sectionId: string) => Y.XmlFragment | null;
  /** `sectionId -> threads`, from useDocumentComments. */
  comments: Record<string, CommentThread[]>;
  participants: readonly Participant[];
  onAddComment: (sectionId: string, text: string, parentCommentId?: string | null) => void;
  onResolveThread: (sectionId: string, commentId: string) => void;
  onUnresolveThread: (sectionId: string, commentId: string) => void;
  onFollowUser?: (userId: string) => void;
  followingUserId?: string | null;
  /** Fired once the conversion succeeds, so the page can record it. */
  onConverted?: (report: { sectionsConverted: number; dropped: number }) => void;
  /**
   * True while the page has cleared the way for the conversion — see `onArm`.
   * Owned by the page, not by this component, because the thing it has to
   * clear away is the page's own section list.
   */
  armed?: boolean;
  /**
   * Asks the page to unmount `SectionList` (true) or to bring it back after a
   * refusal (false).
   *
   * ## Why a component has to ask another component to unmount
   *
   * The two Tiptap editors in this codebase cannot be on screen at the same
   * time. `SectionList` renders realtime-modules' adapter editor, which Vite
   * PRE-BUNDLES (it is CommonJS); the canvas renders ui-components' editor,
   * which is `optimizeDeps.exclude`d. Mount both and ProseMirror throws
   *
   *   RangeError: Adding different instances of a keyed plugin (plugin$76)
   *
   * from inside the SECTION editor's construction, and the whole document page
   * drops into its error boundary. Verified live: hiding `SectionList` is the
   * entire difference between a working conversion and a blank page. It is the
   * same two-forks hazard `useSectionCursorGate` documents, in its sharpest
   * form.
   *
   * So the conversion runs with the section list off screen — one click, from
   * the user's side, with the button held in its "Converting…" state while the
   * page editor starts.
   */
  onArm?: (armed: boolean) => void;
}

/**
 * Waits for the probe editor to exist, because the click that needs it is what
 * caused it to be mounted.
 *
 * Polled rather than promised: `onEditorReady` is a callback on a component we
 * do not control, so a ref plus a short poll is the honest way to await it.
 * Bounded, so a failure to start reports itself instead of hanging the button
 * forever.
 */
async function waitForEditor(
  ref: { current: Editor | null },
  timeoutMs = 5000,
): Promise<Editor | null> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (ref.current) return ref.current;
    await new Promise((r) => setTimeout(r, 50));
  }
  return ref.current;
}

export default function CanvasDocumentPane({
  ydoc,
  provider,
  user,
  editable,
  meta,
  sections,
  getSectionFragment,
  comments,
  participants,
  onAddComment,
  onResolveThread,
  onUnresolveThread,
  onFollowUser,
  followingUserId,
  onConverted,
  armed = false,
  onArm,
}: CanvasDocumentPaneProps) {
  const canvas = useCanvasDocument({ ydoc });

  // The live editor, needed for two things that cannot be faked: the
  // ProseMirror schema `materialize()` writes through (a second schema is a
  // second prosemirror-model in the graph), and the heading geometry the
  // gutter measures against.
  //
  // Held in BOTH a state and a ref: the gutter re-measures on state, while
  // `handleConvert` is an async closure that has to read whatever the editor
  // is NOW, after the await — the captured state would still be null.
  const [editor, setEditor] = useState<Editor | null>(null);
  const editorRef = useRef<Editor | null>(null);
  const handleEditorReady = useCallback((e: Editor | null) => {
    editorRef.current = e;
    setEditor(e);
  }, []);

  const [focusedThreadId, setFocusedThreadId] = useState<string | null>(null);

  const gutter = useGutterPreference();

  const gutterItems = useCanvasGutterItems({
    comments,
    editor,
    participants,
    focusedId: focusedThreadId,
    onReply: onAddComment,
    onResolveThread,
    onUnresolveThread,
  });

  // Forms the ProseMirror schema could not express, from the last conversion.
  // Set even on success — a conversion can succeed AND have parked a form in a
  // code block, and that is exactly when the user needs telling.
  const [unsupported, setUnsupported] = useState<readonly CanvasUnsupportedForm[]>([]);

  /**
   * The conversion, end to end.
   *
   * Reads the legacy substrate at the moment of the click rather than from a
   * memo: the user may have been editing a section right up to pressing this,
   * and the model has to be what is on screen, not what was on screen when the
   * component last rendered.
   */
  const handleConvert = useCallback(async (): Promise<string | null> => {
    let live = editorRef.current;
    if (!live) {
      // No editor yet, because mounting one requires the section list to go
      // first — see `onArm`. Asking for it is what makes this click work.
      onArm?.(true);
      live = await waitForEditor(editorRef);
    }
    if (!live) {
      onArm?.(false);
      return 'The page editor did not start, so nothing was converted.';
    }

    const migration = buildLegacyCanvasModel({ meta, sections, getSectionFragment });
    // The LIVE editor's schema, never a second one: `prosemirrorJSONToYXmlFragment`
    // does `Node.fromJSON(schema, …)`, and a schema built here would be backed by
    // a second prosemirror-model.
    const result = canvas.materialize(live.schema, migration.doc);
    setUnsupported(result.unsupported ?? []);

    if (!result.ok) {
      // Put the section list back — the document is still a legacy one and the
      // user must not be left staring at a page that does not exist.
      onArm?.(false);
      return result.reason ?? 'Conversion was refused.';
    }

    onConverted?.({
      sectionsConverted: migration.report.sectionsConverted,
      dropped: migration.report.dropped.length,
    });
    return null;
  }, [canvas, meta, sections, getSectionFragment, onArm, onConverted]);

  const presenceUsers = useMemo(
    () =>
      participants.map((p) => ({
        id: p.userId || p.clientId,
        name: p.displayName,
        color: p.color,
        online: !p.idle,
        mode: p.mode,
      })),
    [participants],
  );

  const [copied, setCopied] = useState(false);
  const handleCopyMarkdown = useCallback(() => {
    // Reads the CRDT, not the editor — the same text an export endpoint would
    // produce, so what lands on the clipboard is the document, not the view.
    const markdown = canvas.exportMarkdown();
    void navigator.clipboard?.writeText(markdown).then(
      () => { setCopied(true); setTimeout(() => setCopied(false), 2000); },
      () => { /* clipboard denied — the button simply does not confirm */ },
    );
  }, [canvas]);

  const toolbarActions = (
    <>
      <PresenceAvatars
        users={presenceUsers}
        size={24}
        {...(onFollowUser ? { onFollowUser } : {})}
        followingUserId={followingUserId ?? null}
      />
      <Button size="sm" variant="ghost" onClick={handleCopyMarkdown} data-testid="canvas-copy-markdown">
        {copied ? 'Copied' : 'Copy markdown'}
      </Button>
    </>
  );

  return (
    <CanvasDocumentView
      isCanvas={canvas.isCanvas}
      body={canvas.body}
      onConvert={handleConvert}
      unsupported={unsupported}
      // The empty canvas body, so the convert click has a LIVE schema to
      // materialise through — and only once the page has cleared the section
      // list out of the way, because the two editors cannot coexist.
      // `materialize` then writes into this same root, in one transaction.
      schemaProbe={!canvas.isCanvas && armed ? ydoc.getXmlFragment(CANVAS_BODY_KEY) : null}
      ydoc={ydoc}
      provider={provider}
      user={user}
      editable={editable}
      extensions={CANVAS_EXTENSIONS}
      toolbarActions={toolbarActions}
      gutterItems={gutterItems}
      onFocusGutterItem={setFocusedThreadId}
      gutterVisible={gutter.visible}
      onToggleGutter={gutter.toggle}
      onEditorReady={(e) => handleEditorReady(e as Editor | null)}
      data-testid="canvas-document"
    />
  );
}
