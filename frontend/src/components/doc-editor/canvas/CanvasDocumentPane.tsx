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

import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { Editor } from '@tiptap/react';
import type * as Y from 'yjs';
import { isEditorLive, viewDom } from './editorLifecycle';
import { handOffComment, startCommentReply, useCommentReplyTarget } from './commentAgentHandoff';
import type { CommentReplyRequest } from './useCanvasGutterItems';
import type { CommentAsk } from './useCanvasGutterItems';
import {
  CanvasDocumentView,
  CommentGhostPopover,
  type CanvasUnsupportedForm,
} from '@connorhoehn/ui-components/doc-editor';
import { FileUploadDrop, PresenceAvatars } from '@connorhoehn/ui-components/shared';
import { DiagramMacro, ActionItemsMacro, HitlMacro, DecisionMacro, FieldMacro, LinksMacro, AttachmentMacro, DocumentLinkClick, refreshMacroViews, type DiagramMacroContext, type Attachment } from '@connorhoehn/ui-components/diagram';
import type { HitlMirror } from '../../../hooks/useHitlMirror';
import type { ActionItemMirror } from '../../../hooks/useActionItemMirror';
import { useCanvasDocument, CANVAS_BODY_KEY, useGateway } from '@connorhoehn/realtime-modules/client';
import type { UploadedFile } from '../../../hooks/useDocumentImageUpload';
import {
  createCanvasExtensions,
  MacroNode,
  HeadingAnchor,
  MarkdownClipboard,
  Callout,
  CanvasTextAlign,
  CommentHighlight,
  type CanvasAnchor,
} from '@connorhoehn/realtime-modules/adapters/tiptap';
import { TextStyleKit } from '@tiptap/extension-text-style';
import { AuthedImage, GatewayDocumentImages } from './AuthedImage';
import { TableKit } from '@tiptap/extension-table';
import {
  useSuggestionModeOptional,
  CANVAS_SUGGESTION_SECTION_ID,
} from '../../../editor/suggestions/SuggestionModeContext';
import type { CommentThread, DocumentMeta, Participant, Section } from '../../../types/document';
import { buildLegacyCanvasModel } from './legacyDocModel';
import { useEditorShellBinding } from '../editorShellBinding';
import CanvasCommentComposer from './CanvasCommentComposer';
import { useCanvasGutterItems } from './useCanvasGutterItems';
import { useSuggestionGutterItems } from './useSuggestionGutterItems';
import { registerCanvasEditor, type SampleableEditor } from '../../../voice/canvasContextSource';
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
 *
 * EXPORTED because the schema this list builds is the schema a bulk migration
 * has to write through. `materialize()` writes into a live ProseMirror schema,
 * so a probe built from a shorter list has no `macro` node and no `callout`
 * node, and every action item, decision and field it produces comes back
 * `unsupported` and lands on the page as plain text. The migration used to
 * keep its own copy of this array with a comment admitting it was a drift
 * hazard; an extension added here and not there degraded every bulk-converted
 * document, silently.
 */
export const CANVAS_EXTENSIONS = createCanvasExtensions({
  MacroNode, HeadingAnchor, MarkdownClipboard, Callout, CanvasTextAlign,
  TextStyleKit, Image: AuthedImage, TableKit,
});

/**
 * The comment highlight's stable half.
 *
 * `CommentHighlight` reads `onCommentClick` off the options it was CONFIGURED
 * with, and ProseMirror builds its plugin list once at editor construction — so
 * a fresh closure per render would be captured and then never consulted again.
 * A module-scope indirection through a per-instance ref is the documented
 * escape hatch: the extension holds one function forever, and that function
 * asks the component what to do right now.
 *
 * The Y.Doc is deliberately NOT baked in here. It varies per document and is
 * pushed in later with `setCommentHighlightDocument`, which routes through
 * plugin state — the one place the command half and the plugin half can agree
 * on a value.
 */
type CommentClickHandler = (id: string, event: MouseEvent) => void;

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
  /** Pinned to the top of the gutter — the document's call dock. */
  gutterLead?: React.ReactNode;
  /** Show the outline column beside the page. */
  showOutline?: boolean;
  /**
   * Hands the insert-diagram action to whoever draws the menus. The editor
   * lives in here, so the action cannot be built outside; the alternative was
   * a permanent toolbar button for something used occasionally.
   */
  registerInsertDiagram?: (fn: (() => void) | null) => void;
  /**
   * Same contract as `registerInsertDiagram`, for the action-items macro.
   *
   * Separate rather than one generic "register insert macro" registrar: the
   * host puts each in its own menu row with its own words, and a registry
   * keyed by macro name would make the menu's copy come from the library
   * instead of from the page that owns the menu.
   */
  registerInsertActionItems?: (fn: (() => void) | null) => void;
  /** Same contract again, for the agent-callout macro. */
  registerInsertHitl?: (fn: (() => void) | null) => void;
  /**
   * The bridge between an agent callout in this page and the queue a person
   * answers it from. See `useHitlMirror` — it owns the whole contract.
   *
   * Optional, and its absence is a real mode rather than a degraded one: the
   * macro then behaves exactly as it did before this existed, which is honest
   * as long as the document is the only reader of a callout. What it must
   * never be is present-but-broken — a page that reports an agent unblocked
   * while the row an inbox polls still says pending — which is why the seam is
   * all-or-nothing rather than a set of independent callbacks.
   */
  hitlMirror?: HitlMirror;
  /**
   * Projects assigned action items out to rows the inbox can query. Optional
   * for the same reason `hitlMirror` is: with no host reading rows, the block
   * is document-only and honest about it.
   */
  actionItemMirror?: ActionItemMirror;
  registerInsertDecision?: (fn: (() => void) | null) => void;
  /**
   * Same contract again, for the typed-field macro — the last of the three
   * citizens `MacroNode`'s header names.
   */
  registerInsertField?: (fn: (() => void) | null) => void;
  /** Same contract again, for the reference list. */
  registerInsertLinks?: (fn: (() => void) | null) => void;
  /**
   * Puts a picture on the page: takes the file, returns the URL to point at.
   *
   * The pane owns WHEN an image is inserted — a toolbar click, a paste, a
   * drop — and nothing about WHERE the bytes go. Its absence disables all
   * three: no button, and a pasted screenshot falls through to ProseMirror's
   * own handling (which drops it) rather than being swallowed by a handler
   * that has nowhere to send it.
   */
  uploadImage?: (file: File) => Promise<string>;
  /** Told about a failed upload, so the page can say so where the user is looking. */
  onImageError?: (message: string) => void;
  /**
   * Puts a FILE on the page as a card: takes the bytes, returns what the card
   * needs. Same ownership split as `uploadImage` — the pane decides when (a
   * toolbar click, a drop of something that is not a picture), the host
   * decides where the bytes go. Its absence means a dropped PDF falls through
   * to ProseMirror, which drops it, rather than into a handler with nowhere
   * to send it.
   */
  uploadFile?: (file: File) => Promise<UploadedFile>;
  registerInsertAttachment?: (fn: (() => void) | null) => void;
  user: { name: string; color: string };
  /** A document shown inside something else: no ruler, a compact toolbar, the sheet fitted to the pane. */
  compact?: boolean;
  /**
   * `parent`: fill the box the page gives the sheet instead of measuring to the
   * bottom of the window. The page editor inside `EditorShell` passes it, so
   * the workspace ends above the floating composer rather than under it.
   */
  fitHeight?: 'viewport' | 'parent';
  /** Host controls that belong on the toolbar's right side — the Editing / Suggesting / Viewing choice. */
  toolbarExtras?: React.ReactNode;
  /** Between the ruler and the page, full editor-column width (the in-call follow bar, mockup 02). */
  belowRuler?: React.ReactNode;
  /** False makes the page REALLY read-only — no toolbar, no typing. */
  editable: boolean;
  /** May this reader comment even when they may not type? Defaults to `editable`. */
  canComment?: boolean;
  /** Legacy substrate, read only to build the conversion's starting model. */
  meta: DocumentMeta | null;
  sections: readonly Section[];
  getSectionFragment: (sectionId: string) => Y.XmlFragment | null;
  /** `sectionId -> threads`, from useDocumentComments. */
  comments: Record<string, CommentThread[]>;
  participants: readonly Participant[];
  /**
   * Writes a comment.
   *
   * `sectionId` is empty for a comment on this page: a canvas has no sections,
   * and the position is the `anchor` instead — a Y.js relative-position range
   * over the words the user selected. Replies carry neither; they are
   * positioned by the thread they belong to.
   */
  onAddComment: (
    sectionId: string,
    text: string,
    parentCommentId?: string | null,
    anchor?: CanvasAnchor | null,
  ) => void;
  onResolveThread: (sectionId: string, commentId: string) => void;
  onUnresolveThread: (sectionId: string, commentId: string) => void;
  onFollowUser?: (userId: string) => void;
  followingUserId?: string | null;
  /** Fired once the conversion succeeds, so the page can record it. */
  onConverted?: (report: { sectionsConverted: number; dropped: number }) => void;
  /**
   * Toolbar element to portal the "Convert to page" button into. Without it the
   * legacy document gets the full-width block prompt above its content.
   */
  convertSlot?: HTMLElement | null;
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
  /**
   * WS-J lane B: the page has a docked agent composer, so a margin comment can
   * be handed to it ("Ask agent", ⌥2 on a focused card, `/agent` in a reply).
   */
  agentHandoff?: boolean;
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
  agentHandoff = false,
  ydoc,
  provider,
  user,
  compact = false,
  fitHeight = 'viewport',
  toolbarExtras,
  belowRuler,
  editable,
  canComment,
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
  convertSlot = null,
  armed = false,
  onArm,
  gutterLead,
  showOutline,
  registerInsertDiagram,
  registerInsertActionItems,
  registerInsertHitl,
  hitlMirror,
  actionItemMirror,
  registerInsertDecision,
  registerInsertField,
  registerInsertLinks,
  uploadImage,
  onImageError,
  uploadFile,
  registerInsertAttachment,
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
  // WS-J: the card under the pointer paints its range as strongly as a focused one.
  const [hoveredThreadId, setHoveredThreadId] = useState<string | null>(null);

  const gutter = useGutterPreference();

  const askCommentAgent = useCallback((ask: CommentAsk, instruction?: string) => {
    if (!meta) return;
    handOffComment({
      documentId: meta.id, commentId: ask.commentId, author: ask.author, text: ask.text,
      ...(ask.quote ? { quote: ask.quote } : {}),
      ...(instruction ? { instruction } : {}),
    });
  }, [meta]);

  // A card's Reply puts the docked composer into Reply mode (the dock is
  // mounted exactly when `agentHandoff` is set); the card being answered
  // stays highlighted while the reply is written.
  const replyTarget = useCommentReplyTarget(agentHandoff ? meta?.id : null);
  const replyingTo = useMemo(
    () => (replyTarget ? { threadId: replyTarget.threadId, commentId: replyTarget.commentId } : null),
    [replyTarget],
  );
  const requestReply = useCallback((request: CommentReplyRequest) => {
    if (!meta) return;
    startCommentReply({ documentId: meta.id, ...request });
  }, [meta]);

  const {
    items: gutterItems,
    highlights,
    ghosts,
    askAgent: askCommentThread,
  } = useCanvasGutterItems({
    comments,
    editor,
    ydoc,
    fragmentKey: CANVAS_BODY_KEY,
    participants,
    focusedId: focusedThreadId,
    hoveredId: hoveredThreadId,
    onReply: onAddComment,
    onResolveThread,
    onUnresolveThread,
    ...(agentHandoff ? { onAskAgent: askCommentAgent, onReplyRequest: requestReply, replyingTo } : {}),
  });

  // WS-J lane B: ⌥2 — the composer's Agent shortcut — while a margin card is
  // the focused one hands that comment to the agent. The dock's own ⌥2 switches
  // it to Agent; this adds the comment. Opening a card moves the caret to its
  // range in the page, so "focused" is the card the page has open, not DOM
  // focus; typing in the composer itself keeps ⌥2 the dock's alone.
  const askFocusedRef = useRef<() => boolean>(() => false);
  askFocusedRef.current = () => {
    if (!focusedThreadId) return false;
    const active = typeof document !== 'undefined' ? document.activeElement : null;
    if (active?.closest('[data-testid="page-composer-dock"]')) return false;
    return askCommentThread(focusedThreadId);
  };
  useEffect(() => {
    if (!agentHandoff) return;
    const onKey = (e: KeyboardEvent) => {
      if (!e.altKey || e.metaKey || e.ctrlKey || e.code !== 'Digit2') return;
      if (askFocusedRef.current()) e.preventDefault();
    };
    window.addEventListener('keydown', onKey, true);
    return () => window.removeEventListener('keydown', onKey, true);
  }, [agentHandoff]);

  // Proposed changes sit in the same margin as comments, beside the text
  // they change. The side column's Suggestions tab remains the bulk view.
  const suggestionGutter = useSuggestionGutterItems({
    editor,
    canResolve: editable,
    focusedId: focusedThreadId,
  });
  // Concatenated, not interleaved — the gutter sorts by anchor offset itself.
  // Both sides label their items' `kind`, which is what lets the toolbar's
  // toggle call a margin of proposed edits "Suggestions" instead of counting
  // them as discussion nobody had.
  const allGutterItems = useMemo(
    () => (suggestionGutter.items.length === 0 ? gutterItems : [...gutterItems, ...suggestionGutter.items]),
    [gutterItems, suggestionGutter.items],
  );
  const focusGutterItem = useCallback((id: string) => {
    setFocusedThreadId(id);
    suggestionGutter.focus(id);
    // WS-J: clicking a card takes the page to the text it is about. `nearest`
    // — a mark already on screen (the usual case, since the card sits beside
    // it) does not move; one pushed off by a tall stack of cards comes back.
    const mark = viewDom(editorRef.current)
      ?.closest('.doc-page')
      ?.querySelector<HTMLElement>(`[data-comment-id="${CSS.escape(id)}"]`);
    mark?.scrollIntoView({ block: 'nearest', behavior: 'smooth' });
  }, [suggestionGutter]);

  // ------------------------------------------------------------------------
  // Comment marks in the prose
  // ------------------------------------------------------------------------

  /**
   * What a click on a painted mark does, held in a ref so the extension can
   * hold ONE function for the editor's whole life while still reaching the
   * current render's behaviour. See `CommentClickHandler`.
   *
   * FOCUS ONLY. Opening the ghost card is `CommentGhostPopover`'s job, and it
   * already does it: the card cannot be a React prop on a ProseMirror
   * decoration, so the popover delegates its own click listener on the sheet
   * and matches `[data-comment-id]`. Calling `openComment` from here as well
   * made both paths handle the same click — the extension opened the card and
   * the delegated listener, finding that id already open, treated it as a
   * second click and closed it again. The card appeared and vanished within
   * one frame, which reads exactly like a feature that does not work.
   */
  const commentClickRef = useRef<CommentClickHandler>(() => {});
  commentClickRef.current = (id: string) => {
    setFocusedThreadId(id);
  };

  // ------------------------------------------------------------------------
  // Diagrams
  // ------------------------------------------------------------------------

  /**
   * What a `macro:diagram` block needs that the document does not carry.
   *
   * Same ref indirection, same reason as `commentClickRef`: the extension list
   * is built once, so a Y.Doc baked into `DiagramMacro.configure` would be the
   * one this component saw on its first render and would still be the one a
   * diagram binds to after navigating to another document.
   *
   * The RAW provider's awareness, deliberately. A diagram's pointers are a
   * sibling key (`diagram`) on the same awareness channel the carets use — one
   * socket, one presence path — and the section cursor gate would drop them for
   * carrying no `sectionId`.
   */
  const diagramContextRef = useRef<DiagramMacroContext>({ ydoc, user });
  diagramContextRef.current = {
    ydoc,
    awareness: (provider as { awareness?: unknown } | null)?.awareness as never,
    user: { name: user.name, color: user.color },
  };

  /**
   * The mirror seam, behind the same ref indirection as the diagram context
   * and for the same reason: the extension list is built once, so a mirror
   * baked into `HitlMacro.configure` would be the one this component saw on
   * its first render and would still be the one a callout wrote to after
   * navigating to another document.
   */
  const hitlMirrorRef = useRef<HitlMirror | undefined>(hitlMirror);
  hitlMirrorRef.current = hitlMirror;
  const actionItemMirrorRef = useRef<ActionItemMirror | undefined>(actionItemMirror);
  actionItemMirrorRef.current = actionItemMirror;

  /**
   * Bring the assignee picker in when the directory finishes loading.
   *
   * A macro node view repaints only when its own TEXT changes, which is right
   * for a payload and wrong for a roster read from outside the document. The
   * directory is a fetch, so on a normal page load it lands AFTER the editor
   * is built, and without this the picker stayed missing until somebody
   * happened to edit that particular block.
   */
  const macroPeopleKey = (hitlMirror?.people() ?? []).map((p) => p.id).join(',');
  useEffect(() => {
    if (!editor || !isEditorLive(editor)) return;
    refreshMacroViews(editor.view);
  }, [editor, macroPeopleKey]);

  // The editor an inbox answer is written into. Told once each way, so the
  // catch-up pass runs when the page opens and nothing writes into a view that
  // has been torn down.
  useEffect(() => {
    if (!hitlMirror) return;
    hitlMirror.attachEditor(editor as unknown as Parameters<HitlMirror['attachEditor']>[0]);
    return () => hitlMirror.attachEditor(null);
  }, [hitlMirror, editor]);

  /**
   * Publish this editor to the voice-capture sampler.
   *
   * Push-to-talk asks `buildDictationSample()` what was on screen at the
   * instant the button went down, synchronously and from outside React. On a
   * canvas there are no section nodes, so the old sampler had nothing to
   * report but the route — which resolves to confidence 'low' and files every
   * spoken remark in the inbox rather than on the document you were looking
   * at. Registering the live editor is what lets it read the actual selection.
   *
   * Registered on the EDITOR, not on mount: before `onEditorReady` fires there
   * is no selection to sample, and registering a null editor would make the
   * sampler dereference it. The cleanup is not optional — the sampler
   * cross-checks `documentId` against the route, but a registration left
   * behind by a torn-down view would still be read during the window before
   * the next page registers.
   */
  useEffect(() => {
    (window as any).__REGDBG = { ran: true, hasEditor: !!editor, metaId: meta?.id ?? null, hasYdoc: !!ydoc };
    if (!editor || !meta?.id) return;
    (window as any).__REGDBG.registered = true;
    return registerCanvasEditor({
      editor: editor as unknown as SampleableEditor,
      ydoc,
      fragmentKey: CANVAS_BODY_KEY,
      documentId: meta.id,
    });
  }, [editor, ydoc, meta?.id]);

  /**
   * The extension set, built ONCE.
   *
   * ProseMirror builds its schema and its plugin list at editor construction,
   * so a new array here would either be ignored or — worse, if the editor
   * remounted — re-register a keyed plugin. Empty deps is the whole point: the
   * only per-render values (the Y.Doc, the thread list, the click handler)
   * reach the plugin through commands and a ref rather than through this array.
   */
  // Suggestion mode on the canvas.
  //
  // Without this the whole redlining feature is a control that does nothing on
  // a page-shaped document — which is the shape this app now creates. The
  // array is stable per section id and ProseMirror reads extensions ONCE at
  // construction, so a ref keeps the empty dep list below honest rather than
  // pretending the set can change.
  const suggestionMode = useSuggestionModeOptional();
  const suggestionExtensionsRef = useRef(
    suggestionMode?.extensionsFor(CANVAS_SUGGESTION_SECTION_ID) ?? [],
  );

  const shellBinding = useEditorShellBinding();
  const openDocumentPathRef = useRef<(path: string) => void>(() => {});
  openDocumentPathRef.current = (path) => {
    if (shellBinding) shellBinding.openPath(path);
    else window.location.assign(path);
  };

  const extensions = useMemo(
    () => [
      ...CANVAS_EXTENSIONS,
      ...suggestionExtensionsRef.current,
      // The diagram block. It registers a node view on the `macro` node rather
      // than adding a node of its own, so a document containing a diagram still
      // opens in a client that lacks this extension — as a YAML fence, which is
      // what the macro format promises. See ui-components' `DiagramMacro.tsx`.
      DiagramMacro.configure({ getContext: () => diagramContextRef.current }),
      // The second macro renderer, and the reason the registry exists. Both
      // register through one node view on `macro` that dispatches by name, so
      // order here does not matter and neither claims the node. A `macro`
      // nobody renders still shows its YAML fence, which is what makes an
      // unknown macro survive a client that has never heard of it.
      // Configured now, where it used to be registered bare. `assignee:` has
      // been in this format since it was written and the block DISPLAYED it,
      // but nothing could SET it — so an action item on a canvas page could
      // not be given to anybody, and the inbox's Tasks lane could never fill
      // from a document. The roster is the HITL one deliberately: an assignee
      // and a callout addressee are the same kind of thing (an auth subject,
      // never a display name), and two directories would drift.
      ActionItemsMacro.configure({
        people: () => hitlMirrorRef.current?.people() ?? [],
        // The row half. Without it an assigned item is visible only to
        // somebody who already has this page open — which is nobody, if they
        // do not know which document the work is in.
        onItemChanged: (row) => actionItemMirrorRef.current?.projectItem(row),
      }),
      // The third renderer, and the one that proves the registry was worth
      // building: an agent's question rendered where it was asked.
      //
      // Now configured with the whole mirror seam, because the producer it was
      // waiting for exists: `useHitlMirror` writes the section-item row the
      // inbox reads, so `onAnswered` can be wired without the page reporting
      // an agent unblocked while the row the inbox polls still said pending.
      // The four options are one contract and are passed together — see
      // `hitlMirror`'s prop doc for why it is all-or-nothing:
      //
      //   onCalloutChanged  the ask, projected out to the row
      //   onAnswered        the answer, and whether it STUCK (a refusal
      //                     retracts the document edit and says why)
      //   people            who the callout may be addressed to
      //   answeredBy        the identity, not the display name — `assignee` is
      //                     an identity and the two fields have to compare
      //
      // With no mirror it degrades to exactly what it was: document-only, and
      // honest, because then nothing outside the page is reading the callout.
      HitlMacro.configure({
        onCalloutChanged: (callout) => hitlMirrorRef.current?.projectCallout(callout),
        onAnswered: (event) => hitlMirrorRef.current?.mirrorAnswer(event),
        people: () => hitlMirrorRef.current?.people() ?? [],
        answeredBy: () => hitlMirrorRef.current?.answeredBy(),
      }),
      // The fourth renderer. Unlike HitlMacro above it IS configured, because
      // a decision has no second reader to keep honest — attribution is the
      // whole of its wiring, and writing `decidedBy` from the signed-in user
      // is the difference between a status change and a record.
      DecisionMacro.configure({ decidedBy: () => user.name }),
      // The fifth renderer, and the last of the three citizens `MacroNode`'s
      // header names ("action item, decision, typed field"). Registered with
      // NO options at all, unlike the two above it: nothing polls a field and
      // nobody is credited for typing a budget, so there is no second reader
      // to keep honest and no attribution to write. An options bag added for
      // symmetry would be a seam with nothing on the other side.
      //
      // It closes the same shape of gap `decision` just closed: the SECTION
      // world has had typed scalars (text/date/number/boolean) for a long
      // time and they do nothing at all on a page-shaped document, so until
      // now a canvas page could not hold a typed value AT ALL.
      FieldMacro,
      // The sixth renderer, and the one that closes the LAST implemented
      // section renderer with no page representation: `link-block` has existed
      // in the sectioned world for a long time and does nothing on a canvas.
      // Configured with nothing for the same reason `FieldMacro` is — a list
      // of links has no lifecycle, addresses nobody and is polled by nothing.
      LinksMacro,
      // The seventh renderer, and the first whose whole difficulty is on THIS
      // side: the bytes it points at are behind the reader's credentials and a
      // node view has none. So the pane lends them — the same fetch-with-bearer
      // `AuthedImage` does for the image node, one node over — through two
      // seams read via a ref, because the extension is configured once and
      // the token is not.
      AttachmentMacro.configure({
        open: (a) => attachmentHostRef.current.open(a),
        resolve: (a) => attachmentHostRef.current.resolve(a),
      }),
      // R5: "Sources: Release plan · Auth architecture" — a click on a link to
      // another document opens it here, in the explorer, not in a new tab.
      // Read through a ref: the extension is configured once, the route is not.
      DocumentLinkClick.configure({ onOpen: (path) => openDocumentPathRef.current(path) }),
      CommentHighlight.configure({
        ydoc: null,
        fragmentKey: CANVAS_BODY_KEY,
        comments: [],
        // Resolved threads stay painted, quietly. A resolved highlight is the
        // evidence that a decision was made about this sentence, and deleting
        // that evidence on resolve is how a document loses its own history.
        hideResolved: false,
        classPrefix: 'canvas-comment',
        onCommentClick: (id: string, event: MouseEvent) => commentClickRef.current(id, event),
      }),
    ],
    [],
  );

  // Point the extension at this document's Y.Doc. Separate from the thread
  // sync below because it is a different lifecycle — the doc changes when the
  // page navigates, the threads change when anyone comments.
  useEffect(() => {
    // isEditorLive, not `!editor`: a null check says nothing about whether the
    // view still exists, and `editor.commands` dereferences it. See
    // editorLifecycle.ts — this threw for real navigating canvas -> sections.
    if (!isEditorLive(editor)) return;
    editor.commands.setCommentHighlightDocument(ydoc);
  }, [editor, ydoc]);

  // Push the resolved threads in. This is also what repairs a highlight after
  // an undo: an ordinary edit MAPS the decorations (a delete drops them), and
  // only a fresh build re-reads the anchors.
  useEffect(() => {
    if (!isEditorLive(editor)) return;
    editor.commands.setCommentHighlights([...highlights]);
  }, [editor, highlights]);

  // The sheet the marks are painted in, for the ghost popover's event
  // delegation. Held in state and mirrored into a fresh ref object so that the
  // popover's listener effect actually re-binds when the element appears —
  // a stable ref whose `.current` changes silently would leave it bound to
  // nothing.
  const [pageEl, setPageEl] = useState<HTMLElement | null>(null);
  const pageRef = useMemo(() => ({ current: pageEl }), [pageEl]);
  useEffect(() => {
    const dom = editor?.view?.dom;
    if (!dom) {
      setPageEl(null);
      return;
    }
    const find = () => setPageEl((dom.closest('.doc-page') as HTMLElement | null) ?? null);
    find();
    // The sheet exists by the time the editor does, but one deferred pass
    // costs nothing and covers a first paint that has not committed yet.
    const raf = requestAnimationFrame(find);
    return () => cancelAnimationFrame(raf);
  }, [editor]);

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


  /**
   * A comment on the current selection.
   *
   * The empty section id is the honest one: a canvas page has no sections, so
   * this comment's position is its ANCHOR and nothing else. `useDocumentComments`
   * omits an empty section id from the request and the API accepts a comment
   * carrying an anchor instead.
   */
  const handleAnchoredComment = useCallback(
    (text: string, anchor: CanvasAnchor) => {
      onAddComment('', text, null, anchor);
    },
    [onAddComment],
  );

  /**
   * Puts a diagram on the page.
   *
   * The toolbar's `actions` slot is the documented home for "insert-macro
   * menus", and it is already only rendered when the page is editable and the
   * editor is live — so this is the smallest honest affordance rather than a
   * new control surface. `isEditorLive` because a click can land during the
   * teardown that navigating away triggers, and `editor.chain()` dereferences
   * a view that is already gone.
   */
  const handleInsertDiagram = useCallback(() => {
    if (!isEditorLive(editor)) return;
    editor.chain().focus().insertDiagram().run();
  }, [editor]);

  useEffect(() => {
    registerInsertDiagram?.(handleInsertDiagram);
    return () => registerInsertDiagram?.(null);
  }, [registerInsertDiagram, handleInsertDiagram]);

  /**
   * Puts a checklist on the page.
   *
   * Until this existed an `action-items` macro could only appear by someone
   * hand-typing its YAML fence — the renderer shipped with no way to create
   * what it renders. Same `isEditorLive` guard and the same reason: a click
   * can land during the teardown that navigating away triggers, and
   * `editor.chain()` dereferences a view that is already gone.
   */
  const handleInsertActionItems = useCallback(() => {
    if (!isEditorLive(editor)) return;
    editor.chain().focus().insertActionItems().run();
  }, [editor]);

  useEffect(() => {
    registerInsertActionItems?.(handleInsertActionItems);
    return () => registerInsertActionItems?.(null);
  }, [registerInsertActionItems, handleInsertActionItems]);

  /**
   * Puts an agent callout on the page — a question with a human's answer
   * pending. Same shape as the two above, and the same reason each renderer
   * needs one: a macro nobody can insert is a renderer for a block that never
   * appears.
   */
  const handleInsertHitl = useCallback(() => {
    if (!isEditorLive(editor)) return;
    const mirror = hitlMirrorRef.current;
    // A seed, not a blank. Unlike a checklist — where an empty first item is
    // an obvious invitation — a callout with no question is not recognisable
    // as one, and the payload requires a question anyway. Approve/Reject is
    // the shape most of these take; both the question and the options are
    // ordinary text the author edits in place.
    //
    // TWO seeded fields are not cosmetic, and a callout without either exists
    // only on this page:
    //
    //   `id`        is what the mirror row is keyed on — it is the join
    //               between the block here and the row an inbox answers. It is
    //               minted here rather than server-side because the body is
    //               the record and the row follows it.
    //   `assignee`  is the ONLY field the cross-document query is keyed on, so
    //               an unaddressed callout is in nobody's inbox and — the
    //               answer endpoint refuses everyone but the addressee —
    //               answerable by nobody. Seeded to the author because that is
    //               the one addressee we can name without guessing; the card's
    //               picker is how it becomes somebody else's, and it is right
    //               there on the block.
    editor.chain().focus().insertHitl({
      id: `hitl-${crypto.randomUUID()}`,
      question: 'What should we do?',
      askedBy: user.name,
      ...(mirror ? { assignee: mirror.answeredBy() } : {}),
      options: ['Approve', 'Reject'],
    }).run();
  }, [editor, user.name]);

  useEffect(() => {
    registerInsertHitl?.(handleInsertHitl);
    return () => registerInsertHitl?.(null);
  }, [registerInsertHitl, handleInsertHitl]);

  /**
   * Record a decision at the caret.
   *
   * A seed rather than a blank, for the same reason the callout gets one: a
   * card with no claim on it is not recognisable as a decision, and the
   * payload requires one anyway. It seeds `proposed` and NOT `accepted` —
   * pre-marking someone's decision as in force is a claim the author has not
   * made yet, and the status buttons are one click away.
   */
  const handleInsertDecision = useCallback(() => {
    if (!isEditorLive(editor)) return;
    editor.chain().focus().insertDecision({
      decision: 'We will …',
      rationale: 'Because …',
      status: 'proposed',
    }).run();
  }, [editor]);

  useEffect(() => {
    registerInsertDecision?.(handleInsertDecision);
    return () => registerInsertDecision?.(null);
  }, [registerInsertDecision, handleInsertDecision]);

  /**
   * Put one named, typed value on the page.
   *
   * Seeded NAMED but UNANSWERED, and the two halves have different reasons.
   * Named because `label:` is required — an unnamed value is not a field, it
   * is a number lying on the floor — and because the seeded words land in the
   * label box as the instruction to replace them. Unanswered because "not yet
   * filled in" is the honest state of a field a moment old, and it is stored
   * by the ABSENCE of `value:`, never by a written 0 or false. Writing a
   * placeholder value would be the same lie as rendering an unanswered
   * Velocity as a confident zero.
   *
   * `text` because it is the type that refuses nothing, and the picker sitting
   * on the row is one click away when it is actually a date.
   */
  const handleInsertField = useCallback(() => {
    if (!isEditorLive(editor)) return;
    editor.chain().focus().insertField({ label: 'Field name', type: 'text' }).run();
  }, [editor]);

  useEffect(() => {
    registerInsertField?.(handleInsertField);
    return () => registerInsertField?.(null);
  }, [registerInsertField, handleInsertField]);

  /**
   * Put a reference list on the page.
   *
   * Seeded as ONE empty row rather than an empty list, for the reason the
   * checklist is: an empty row is a visible invitation with the caret's target
   * already on screen, where `links: []` is a panel saying "No links yet" that
   * asks for a second click before anything can be typed.
   */
  const handleInsertLinks = useCallback(() => {
    if (!isEditorLive(editor)) return;
    editor.chain().focus().insertLinks().run();
  }, [editor]);

  useEffect(() => {
    registerInsertLinks?.(handleInsertLinks);
    return () => registerInsertLinks?.(null);
  }, [registerInsertLinks, handleInsertLinks]);

  // -------------------------------------------------------------------------
  // Files
  // -------------------------------------------------------------------------
  //
  // A `macro:attachment` stores `/api/uploads/<id>`, and the gateway serves
  // that only to the uploader or a member of the channel it went to. Right
  // rule, same consequence `AuthedImage` documents: an anonymous request is a
  // 403. So the card opens and previews through fetches made HERE, with the
  // bearer the socket authenticated with, and the credential never touches the
  // document.

  const onImageErrorRef = useRef(onImageError);
  const { authToken } = useGateway();
  const authTokenRef = useRef(authToken);
  useEffect(() => {
    authTokenRef.current = authToken;
    onImageErrorRef.current = onImageError;
  });

  const fetchAttachment = useCallback(async (a: Attachment): Promise<Blob> => {
    const token = authTokenRef.current;
    const res = await fetch(a.url, { headers: token ? { Authorization: `Bearer ${token}` } : {} });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    return res.blob();
  }, []);

  const attachmentHostRef = useRef({
    open: (_a: Attachment): void => {},
    resolve: async (_a: Attachment): Promise<string | null> => null,
  });
  attachmentHostRef.current = {
    // A new tab on an object URL: the browser's own viewer for a PDF or an
    // image, and a download prompt for anything it cannot show. Revoked a
    // minute later — the tab has the bytes by then, and holding every opened
    // file in memory for the life of the page is a leak with a clear cause.
    open: (a) => {
      void fetchAttachment(a)
        .then((blob) => {
          const url = URL.createObjectURL(blob);
          window.open(url, '_blank', 'noopener,noreferrer');
          setTimeout(() => URL.revokeObjectURL(url), 60_000);
        })
        .catch(() => onImageErrorRef.current?.(`Could not open ${a.name}`));
    },
    // Object URLs for previews are intentionally not revoked: the card shows
    // them for as long as the page is open, and a revoke on the next repaint
    // blanks the picture. They die with the page.
    resolve: async (a) => {
      try {
        return URL.createObjectURL(await fetchAttachment(a));
      } catch {
        return null;
      }
    },
  };

  const attachmentInputHostRef = useRef<HTMLDivElement | null>(null);
  const uploadFileRef = useRef(uploadFile);
  useEffect(() => {
    uploadFileRef.current = uploadFile;
  });

  /** Uploads each file and puts a card on the page as it lands. Sequential, like pictures. */
  const insertAttachments = useCallback(async (files: readonly File[]) => {
    const upload = uploadFileRef.current;
    if (!upload) return;
    for (const file of files) {
      try {
        const uploaded = await upload(file);
        if (!isEditorLive(editor)) return;
        editor.chain().focus().insertAttachment(uploaded).run();
      } catch (err) {
        onImageErrorRef.current?.((err as Error).message || `Could not upload ${file.name}`);
      }
    }
  }, [editor]);

  const handleInsertAttachment = useCallback(() => {
    attachmentInputHostRef.current?.querySelector<HTMLInputElement>('input')?.click();
  }, []);

  useEffect(() => {
    registerInsertAttachment?.(uploadFile ? handleInsertAttachment : null);
    return () => registerInsertAttachment?.(null);
  }, [registerInsertAttachment, handleInsertAttachment, uploadFile]);

  // -------------------------------------------------------------------------
  // Pictures
  // -------------------------------------------------------------------------
  //
  // Three ways in, one path through: the toolbar button, a paste, and a drop
  // all end at `insertImages`. Google Docs answers all three the same way and
  // so does this; a page where ⌘V works but dragging does not is a page that
  // feels broken in a way no error message explains.

  const fileInputHostRef = useRef<HTMLDivElement | null>(null);
  const uploadImageRef = useRef(uploadImage);
  useEffect(() => {
    uploadImageRef.current = uploadImage;
  });

  /**
   * Uploads each file and puts it on the page as it lands.
   *
   * Sequential on purpose. Uploads race each other for the same socket, and
   * more importantly the insertion point moves: inserting at the caret after
   * an await means the second image lands wherever the first one left the
   * cursor, which is the order the user chose the files in. Parallel uploads
   * would arrive in completion order — i.e. smallest first.
   */
  const insertImages = useCallback(async (files: readonly File[]) => {
    const upload = uploadImageRef.current;
    if (!upload) return;
    for (const file of files) {
      try {
        const src = await upload(file);
        // Re-checked per file, not once up front: an upload takes seconds and
        // the user can navigate away inside one.
        if (!isEditorLive(editor)) return;
        editor.chain().focus().setImage({ src, alt: file.name }).run();
      } catch (err) {
        onImageErrorRef.current?.((err as Error).message || `Could not upload ${file.name}`);
      }
    }
  }, [editor]);

  const handleInsertImage = useCallback(() => {
    fileInputHostRef.current?.querySelector<HTMLInputElement>('input')?.click();
  }, []);

  // Paste and drop, straight onto the editor's own DOM node.
  //
  // Capture phase, because ProseMirror's own handlers are bound to this same
  // element and a pasted image otherwise reaches them first — where it is
  // dropped silently, since the schema will not accept a file. Only calls
  // preventDefault when there is actually an image to take, so pasting TEXT
  // still goes through ProseMirror (and MarkdownClipboard) untouched.
  useEffect(() => {
    if (!uploadImage) return;
    const dom = editor?.view?.dom;
    if (!dom || !editable) return;

    // Pictures become pictures; everything else becomes a file card, when the
    // host can take one. A dropped PDF used to fall through to ProseMirror and
    // vanish — the second most destructive default after navigating away.
    const split = (list: FileList | null | undefined) => {
      const all = [...(list ?? [])];
      return {
        images: all.filter((f) => f.type.startsWith('image/')),
        files: uploadFileRef.current ? all.filter((f) => !f.type.startsWith('image/')) : [],
      };
    };
    const take = (event: Event, list: FileList | null | undefined) => {
      const { images, files } = split(list);
      if (images.length === 0 && files.length === 0) return;
      event.preventDefault();
      if (images.length > 0) void insertImages(images);
      if (files.length > 0) void insertAttachments(files);
    };

    const onPaste = (event: ClipboardEvent) => take(event, event.clipboardData?.files);
    const onDrop = (event: DragEvent) => take(event, event.dataTransfer?.files);
    // Without this the browser NAVIGATES to the dropped file and the document
    // disappears — the single most destructive default on the page.
    const onDragOver = (event: DragEvent) => {
      if ((event.dataTransfer?.types ?? []).includes('Files')) event.preventDefault();
    };

    dom.addEventListener('paste', onPaste as EventListener, true);
    dom.addEventListener('drop', onDrop as EventListener, true);
    dom.addEventListener('dragover', onDragOver as EventListener, true);
    return () => {
      dom.removeEventListener('paste', onPaste as EventListener, true);
      dom.removeEventListener('drop', onDrop as EventListener, true);
      dom.removeEventListener('dragover', onDragOver as EventListener, true);
    };
  }, [editor, editable, uploadImage, insertImages, insertAttachments]);

  // Insert-diagram and Copy-markdown are gone from this bar.
  //
  // Copy markdown duplicated "Export → Markdown", already in the document's ⋯
  // menu — two controls for one outcome, which is the kind of thing that makes
  // a toolbar unreadable. Insert diagram is real but occasional, so it moved
  // into that same menu rather than holding a permanent slot next to the
  // formatting controls people use constantly.
  const toolbarActions = (
    <>
      {toolbarExtras}
      <PresenceAvatars
        users={presenceUsers}
        size={24}
        {...(onFollowUser ? { onFollowUser } : {})}
        followingUserId={followingUserId ?? null}
      />
      <CanvasCommentComposer
        editor={editor}
        ydoc={ydoc}
        fragmentKey={CANVAS_BODY_KEY}
        editable={editable}
        onSubmit={handleAnchoredComment}
      />
    </>
  );

  return (
    <GatewayDocumentImages>
    <CanvasDocumentView
      {...(belowRuler ? { belowRuler } : {})}
      isCanvas={canvas.isCanvas}
      body={canvas.body}
      onConvert={handleConvert}
      convertSlot={convertSlot}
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
      extensions={extensions}
      toolbarActions={toolbarActions}
      showRuler={!compact}
      // No status bar on the page (the Folders mockup has none): zoom moves to
      // the toolbar's ⋯ overflow via `zoomControl`, which the view hands the
      // toolbar whenever the bar is off.
      showStatusBar={false}
      // The toolbar as the Folders mockup's white card (ui-components 2.386.5).
      toolbarStyle="card"
      pageMargin={compact ? 'normal' : 'narrow'}
      zoomMode={compact ? 'fit' : 'remembered'}
      fitHeight={fitHeight}
      toolbarDensity={compact ? 'compact' : 'full'}
      gutterItems={allGutterItems}
      gutterLead={gutterLead}
      showOutline={showOutline}
      onFocusGutterItem={focusGutterItem}
      onHoverGutterItem={setHoveredThreadId}
      gutterVisible={gutter.visible}
      onToggleGutter={gutter.toggle}
      {...(uploadImage && editable ? { onInsertImage: handleInsertImage } : {})}
      onEditorReady={(e) => handleEditorReady(e as Editor | null)}
      data-testid="canvas-document"
    />

    {/* The picker behind the toolbar's image button. `handleInsertImage`
        reaches into this host and clicks the drop zone's own hidden input —
        the OS file dialog is the control every user already knows, and the
        zone resets its input's value on each change, so the same file can be
        chosen twice in a row. */}
    {uploadImage && editable && (
      <div ref={fileInputHostRef} className="hidden">
        <FileUploadDrop
          accept="image/*"
          multiple
          inputTestId="canvas-document-image-input"
          onFiles={(files) => {
            if (files.length > 0) void insertImages(files);
          }}
        />
      </div>
    )}

    {/* The picker behind "Insert attachment". Any type: the card is for the
        files a page cannot show inline. */}
    {uploadFile && editable && (
      <div ref={attachmentInputHostRef} className="hidden">
        <FileUploadDrop
          multiple
          inputTestId="canvas-document-attachment-input"
          onFiles={(files) => {
            if (files.length > 0) void insertAttachments(files);
          }}
        />
      </div>
    )}

    {/* Review mode: read-only, and still commentable.
        The composer above lives in `toolbarActions`, and no toolbar renders on
        a read-only page — so hanging commenting off the toolbar made the one
        mode named for REVIEWING the only mode you could not leave a remark in.
        This mount has no toolbar button; the margin affordance is the whole
        interface. */}
    {!editable && canComment && (
      <CanvasCommentComposer
        editor={editor}
        ydoc={ydoc}
        fragmentKey={CANVAS_BODY_KEY}
        editable={false}
        canComment
        showInlineTrigger={false}
        onSubmit={handleAnchoredComment}
      />
    )}

    {/* The ghosts — how a discussion stays discoverable once the margin is
        gone. The marks in the prose are painted whether the gutter is on or
        off (hiding threads is a LAYOUT preference and must not double as a
        censor), and this is the card they open into.

        Hover is enabled only when the page is read-only. InlinePopover moves
        focus into the panel on open, so a card that appeared because the
        pointer drifted across a commented word would yank the caret out of the
        sentence someone was typing. In an editing page, click is the way in. */}
    <CommentGhostPopover
      // The ghost is what the gutter's ABSENCE needs. With the margin on
      // screen the thread is already there in full, and a popover over the
      // sentence would cover the prose to repeat a card the reader can see —
      // so the popover is given no threads to recognise, and its documented
      // behaviour for an unknown id is to leave the mark alone. Clicking a
      // mark then only focuses its gutter card, which is the right answer.
      threads={gutter.visible ? [] : ghosts}
      containerRef={pageRef}
      hoverEnabled={!editable}
      onOpenChange={setFocusedThreadId}
      // Opening the thread means showing the margin: the ghost card is a
      // preview, and the full discussion — with its replies and its composer —
      // only exists in the gutter.
      onOpenThread={(id) => {
        setFocusedThreadId(id);
        if (!gutter.visible) gutter.toggle();
      }}
      onResolve={(id) => onResolveThread('', id)}
      data-testid="canvas-comment-ghost"
    />
    </GatewayDocumentImages>
  );
}
