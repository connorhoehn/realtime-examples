// frontend/src/editor/suggestions/SuggestionModeContext.tsx
//
// Document-level suggestion ("track changes") mode.
//
// A document renders N independent section editors, each with its own
// ProseMirror state — so "suggestion mode is on for this document" has to
// be fanned out to all of them. Each editor registers itself here via the
// SuggestChanges extension's `register` option (the host adapter exposes no
// editor handle), and this provider issues the command to every registered
// editor when the mode flips.
//
// The extension array is built ONCE and shared: schema-affecting extensions
// are read only at editor construction, so a new array identity per render
// would be pointless at best. `enabled` is only the initial value — the
// live state lives in each editor's plugin state and is driven by command.

import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from 'react';
import type { Editor } from '@tiptap/core';
import type { Extensions } from '@tiptap/react';
import { SuggestChanges, type SuggestionUser } from './SuggestChanges';
import { listSuggestions, type SuggestionSummary } from './listSuggestions';
import { viewModeClassName, type SuggestionViewMode } from './viewModes';

// The stylesheet that colours the <ins>/<del> marks ProseMirror renders.
//
// It used to be imported by `./index.ts` alone — and NOTHING imports
// `./index.ts`; every consumer reaches for `./SuggestionModeContext` directly.
// So the marks reached the document and were painted with the browser's default
// underline/strikethrough: no author colour, no tint, no hover attribution. The
// import belongs on the module that is actually loaded.
import './suggestions.css';

/**
 * The section id the CANVAS document body registers under.
 *
 * A canvas has no sections — it is one editor over `meta.body` — but the
 * registry is keyed by section id, so it needs a name. Constant rather than a
 * literal at the call site because the pane that registers it and the panes
 * that look it up are in different files.
 */
export const CANVAS_SUGGESTION_SECTION_ID = 'canvas:body';

/** One suggestion, plus which section editor holds it. */
export interface DocumentSuggestion extends SuggestionSummary {
  sectionId: string;
}

/**
 * A verdict somebody reached in the DOCUMENT — the margin bubble, the
 * Suggestions pane — rather than on the run card in the conversation.
 *
 * Accepting or rejecting in the margin is an ordinary editor transaction: it
 * replicates through Yjs and every reader sees the marks resolve. What it did
 * NOT do is tell anyone, so the run card that proposed the change went on
 * offering Accept and Reject for a suggestion that was no longer in the
 * document — and pressing Accept there wrote `review: { decision: 'accept' }`
 * onto a run whose change had been REJECTED, then said so in green.
 *
 * So the resolve is announced. Whoever tracks the runs (the conversation panel:
 * it is the only thing that knows which run wrote which suggestion key) listens
 * and records the verdict on those runs. The provider deliberately does not do
 * the recording itself — it has no token, no run list, and no business holding
 * either.
 */
export interface SuggestionResolution {
  /** `${user}@${date}` — the same string a run reports as its `suggestion.key`. */
  suggestionKey: string;
  decision: 'accept' | 'reject';
  /** The section editor whose marks were just resolved. */
  sectionId: string;
  /**
   * Marks under this key are still in OTHER sections of the document.
   *
   * One key can span several section editors, and each is resolved on its own,
   * so a person can accept the run's change in one section and reject it in
   * another. The listener needs to know that the verdict it is being handed is
   * not the whole story.
   *
   * Read from the MOUNTED editors, which is all this registry can see. Marks in
   * a section that is collapsed or scrolled out of a virtualised list do not
   * count, so this can say `false` when part of the run's change is in fact
   * still in the document. It never says `true` wrongly.
   */
  partial: boolean;
}

/** Told about every accept/reject that happens in the document itself. */
export type SuggestionResolveListener = (resolution: SuggestionResolution) => void;

export interface SuggestionModeValue {
  /** Whether suggestion mode is on for this document. */
  enabled: boolean;
  setEnabled: (next: boolean) => void;
  toggle: () => void;
  /**
   * Pass to a section editor's `extensions` prop.
   *
   * Per-section rather than one shared array, because an AI proposal names ONE
   * section and something has to be able to reach that section's editor. The
   * registration callback is the only channel through which an editor instance
   * escapes the host adapter (realtime-modules' TiptapEditor exposes no handle),
   * so the section id has to be baked into the callback — which means a distinct
   * configured extension per section.
   *
   * Identity is stable per section id, which is what actually matters:
   * schema-affecting extensions are read once at editor construction, so an
   * array that changed identity on every render would rebuild nothing and an
   * array shared between sections would tell us nothing about which is which.
   */
  extensionsFor: (sectionId: string) => Extensions;
  /**
   * The live editor for a section, or null when it is not mounted.
   *
   * Null is a real and common answer: a collapsed section, one scrolled out of a
   * virtualised list, or a read-only view has no editor. Callers must handle it
   * rather than assume the document is fully materialised.
   */
  editorFor: (sectionId: string) => Editor | null;
  /** Accept/reject across every section editor in the document. */
  acceptAll: () => void;
  rejectAll: () => void;
  /** Live editor count — useful for tests and empty-state UI. */
  editorCount: () => number;
  /** Section ids with a mounted editor, in registration order. */
  registeredSections: () => string[];

  /**
   * Fires when anything a suggestion view renders from has changed: an editor
   * mounted or unmounted, or one of them dispatched a transaction.
   *
   * A transaction is the right granularity because it is also how a REMOTE
   * peer's suggestion arrives. y-prosemirror applies a peer's update as an
   * ordinary transaction on the local state, so a panel that re-reads here sees
   * the other person's proposal with no extra plumbing — which is the whole
   * requirement for suggestions to be visible to both people.
   */
  subscribe: (listener: () => void) => () => void;

  /**
   * Every suggestion in the document, in section-registration order, each
   * tagged with the section that holds it.
   *
   * A snapshot, not a hook: call it from a `subscribe` callback. Suggestions
   * live in N independent ProseMirror states and there is no single doc to
   * read, so this is the only place they can be brought together.
   */
  suggestions: () => DocumentSuggestion[];

  /** Accept/reject one suggestion, routed to the editor that actually holds it. */
  acceptOne: (suggestion: DocumentSuggestion) => void;
  rejectOne: (suggestion: DocumentSuggestion) => void;
  /** Put the caret on a suggestion, so the reader can see it in context. */
  focusOne: (suggestion: DocumentSuggestion) => void;

  /**
   * Listen for verdicts reached in the document. Returns an unsubscribe.
   *
   * Called synchronously from `acceptOne`/`rejectOne`, AFTER the editor
   * transaction has run — so a listener that re-reads `suggestions()` sees the
   * document as it now is, which is what `partial` is computed from. A throwing
   * listener is contained: recording a verdict must never be able to break
   * resolving one.
   */
  onResolved: (listener: SuggestionResolveListener) => () => void;

  /**
   * The suggestions in the document under one key, across every section.
   *
   * The lookup a run card needs before it decides how to review itself: a card
   * whose suggestion is still in the open document resolves it HERE, through
   * the editor, rather than asking the server to send an agent in to do it.
   */
  suggestionsWithKey: (suggestionKey: string) => DocumentSuggestion[];

  /**
   * Word's review views. Only the two that render the LIVE document are
   * settable here: 'all-markup' (every mark visible) and 'simple-markup' (the
   * result reads clean). 'final' and 'original' render a derived throwaway doc
   * and need a second read-only EditorView the host owns — see viewModes.ts.
   */
  viewMode: SuggestionViewMode;
  setViewMode: (mode: SuggestionViewMode) => void;
  /** Class the editor container carries so the CSS for `viewMode` applies. */
  viewClassName: string;
}

const SuggestionModeContext = createContext<SuggestionModeValue | null>(null);

/**
 * Mount the registry, unless one is already mounted above.
 *
 * A document opened BESIDE a conversation (the chat page's side panel) renders
 * `DocumentEditorPage`, which mounts this provider — and the conversation's run
 * cards are outside it, in the page's other column. A second, nested registry
 * there would be its own island: the margin's resolves would be announced to
 * listeners nobody in the conversation had registered on, and the cards would
 * go on being wrong. So the outermost provider on a page wins and everything on
 * that page — the margin, the pane, the conversation — shares one registry.
 *
 * Passing through is safe because `user` is the signed-in viewer either way;
 * there is no second identity a nested provider could be carrying.
 */
export function SuggestionModeProvider({
  user,
  children,
}: {
  user: SuggestionUser;
  children: ReactNode;
}) {
  const outer = useContext(SuggestionModeContext);
  if (outer) return <>{children}</>;
  return <SuggestionModeRegistry user={user}>{children}</SuggestionModeRegistry>;
}

function SuggestionModeRegistry({
  user,
  children,
}: {
  user: SuggestionUser;
  children: ReactNode;
}) {
  const [enabled, setEnabledState] = useState(false);
  const [viewMode, setViewMode] = useState<SuggestionViewMode>('all-markup');
  // Panels that want to re-render when a suggestion appears, disappears or is
  // resolved. A plain Set, not React state: it is written from an editor event
  // handler on every keystroke and going through setState there would re-render
  // the entire document subtree per character.
  const listenersRef = useRef(new Set<() => void>());
  // Who to tell when a suggestion is resolved in the document. Separate from
  // `listenersRef` because these carry the verdict, not just "something moved",
  // and they fire only on an accept/reject — never on a keystroke.
  const resolveListenersRef = useRef(new Set<SuggestionResolveListener>());
  // sectionId -> live editor. A Map rather than the Set this used to be: without
  // the key there is no way to answer "which editor holds section 3", which is
  // the exact question an AI proposal asks, since a proposal names one section.
  const editorsRef = useRef(new Map<string, Editor>());
  // Extension arrays are cached per section so their identity is stable across
  // renders; the array is read only at editor construction, so a fresh one per
  // render would be silently ignored while looking like it did something.
  const extensionCacheRef = useRef(new Map<string, Extensions>());
  // Read through a ref so the extension arrays never have to change identity
  // when the mode flips — rebuilding them would be a no-op for existing editors.
  const enabledRef = useRef(enabled);

  const userId = user.id;
  const userName = user.name;

  const notify = useCallback(() => {
    for (const listener of listenersRef.current) listener();
  }, []);

  const subscribe = useCallback((listener: () => void) => {
    listenersRef.current.add(listener);
    return () => {
      listenersRef.current.delete(listener);
    };
  }, []);

  const register = useCallback(
    (sectionId: string, editor: Editor) => {
      editorsRef.current.set(sectionId, editor);
      // A section that mounts while the mode is already on must come up in
      // suggestion mode too, or edits in a newly-added section would land as
      // direct changes while every other section tracked them.
      if (enabledRef.current) {
        editor.commands.setSuggestionMode(true);
      }
      // `on`/`off` are guarded because a test double is a plausible editor here
      // and the registry must not require the full Tiptap surface just to hold
      // a reference.
      const canListen = typeof editor.on === 'function' && typeof editor.off === 'function';
      if (canListen) editor.on('transaction', notify);
      notify();
      return () => {
        if (canListen) editor.off('transaction', notify);
        // Only delete if we are still the current holder. A remount can register
        // the new editor before the old one's destroy hook runs, and an
        // unconditional delete would drop the live editor and leave the section
        // unreachable.
        if (editorsRef.current.get(sectionId) === editor) {
          editorsRef.current.delete(sectionId);
        }
        notify();
      };
    },
    [notify],
  );

  const extensionsFor = useCallback(
    (sectionId: string): Extensions => {
      const cached = extensionCacheRef.current.get(sectionId);
      if (cached) return cached;
      const built: Extensions = [
        // SuggestChanges brings the three suggestion marks with it via
        // `addExtensions`, so this one entry registers the whole feature. It
        // did not always: this array once held SuggestChanges alone, the marks
        // never reached the schema, and the plugin's per-render decoration pass
        // threw on every document. Do not spread `SuggestionMarks` here as
        // well — Tiptap warns on duplicate extension names rather than
        // de-duplicating them.
        SuggestChanges.configure({
          user: { id: userId, name: userName },
          enabled: false,
          register: (editor: Editor) => register(sectionId, editor),
        }),
      ];
      extensionCacheRef.current.set(sectionId, built);
      return built;
    },
    [userId, userName, register],
  );

  // The configured user is baked into each cached array, so a change of identity
  // has to invalidate the cache or every already-built section would keep
  // attributing suggestions to the previous user.
  //
  // The separator is U+0000 written as an ESCAPE, not as a literal NUL byte. It
  // has to be a character no id or display name can contain, or `ab` + `c` and
  // `a` + `bc` would collide and a rename would go unnoticed — but a raw NUL in
  // the source makes git classify this file as binary and stop producing diffs
  // for it, which cost this area its review history once already.
  const identityKey = `${userId}\u0000${userName}`;
  const lastIdentityRef = useRef(identityKey);
  if (lastIdentityRef.current !== identityKey) {
    lastIdentityRef.current = identityKey;
    extensionCacheRef.current.clear();
  }

  const editorFor = useCallback((sectionId: string): Editor | null => {
    const editor = editorsRef.current.get(sectionId);
    if (!editor || editor.isDestroyed) return null;
    return editor;
  }, []);

  const registeredSections = useCallback(() => [...editorsRef.current.keys()], []);

  const setEnabled = useCallback(
    (next: boolean) => {
      enabledRef.current = next;
      setEnabledState(next);
      for (const editor of editorsRef.current.values()) {
        // A destroyed editor that outlived its unregister would throw here and
        // strand the rest of the document in the old mode.
        if (!editor.isDestroyed) editor.commands.setSuggestionMode(next);
      }
      notify();
    },
    [notify],
  );

  const toggle = useCallback(() => setEnabled(!enabledRef.current), [setEnabled]);

  const acceptAll = useCallback(() => {
    for (const editor of editorsRef.current.values()) {
      if (!editor.isDestroyed) editor.commands.acceptAllSuggestions();
    }
    notify();
  }, [notify]);

  const rejectAll = useCallback(() => {
    for (const editor of editorsRef.current.values()) {
      if (!editor.isDestroyed) editor.commands.rejectAllSuggestions();
    }
    notify();
  }, [notify]);

  const editorCount = useCallback(() => editorsRef.current.size, []);

  const suggestions = useCallback((): DocumentSuggestion[] => {
    const all: DocumentSuggestion[] = [];
    for (const [sectionId, editor] of editorsRef.current) {
      if (editor.isDestroyed) continue;
      // A stand-in editor with no state contributes nothing rather than
      // throwing: the registry is also how AI proposals find a section, and
      // that path must not depend on this one.
      const doc = editor.state?.doc;
      if (!doc) continue;
      for (const summary of listSuggestions(doc)) {
        all.push({ ...summary, sectionId });
      }
    }
    return all;
  }, []);

  const suggestionsWithKey = useCallback(
    (suggestionKey: string) => suggestions().filter((s) => s.key === suggestionKey),
    [suggestions],
  );

  const onResolved = useCallback((listener: SuggestionResolveListener) => {
    resolveListenersRef.current.add(listener);
    return () => {
      resolveListenersRef.current.delete(listener);
    };
  }, []);

  const announceResolved = useCallback((resolution: SuggestionResolution) => {
    for (const listener of resolveListenersRef.current) {
      // One listener's failure — an offline recorder, a panel mid-unmount —
      // must not stop the next one, and must never surface as "your accept
      // failed" when the accept is already in the document.
      try {
        listener(resolution);
      } catch {
        /* the verdict is in the document either way */
      }
    }
  }, []);

  const resolve = useCallback(
    (suggestion: DocumentSuggestion, how: 'accept' | 'reject' | 'focus') => {
      const editor = editorsRef.current.get(suggestion.sectionId);
      // Silently doing nothing is the one outcome this feature cannot afford,
      // so an unroutable suggestion is loud. It means the section unmounted
      // between render and click — a collapsed section, a remote delete.
      if (!editor || editor.isDestroyed) {
        throw new Error(
          `Cannot ${how} a suggestion in section "${suggestion.sectionId}": its editor is not mounted.`,
        );
      }
      const chain = editor.chain().focus();
      if (how === 'accept') chain.acceptSuggestion(suggestion.id).run();
      else if (how === 'reject') chain.rejectSuggestion(suggestion.id).run();
      else chain.selectSuggestion(suggestion.id).run();
      notify();
      if (how === 'focus') return;
      // After the transaction, so `partial` describes the document as it now
      // is: what is left under this key lives in some OTHER section, and this
      // verdict therefore covers only part of what the run proposed.
      announceResolved({
        suggestionKey: suggestion.key,
        decision: how,
        sectionId: suggestion.sectionId,
        partial: suggestionsWithKey(suggestion.key).length > 0,
      });
    },
    [notify, announceResolved, suggestionsWithKey],
  );

  const acceptOne = useCallback(
    (s: DocumentSuggestion) => resolve(s, 'accept'),
    [resolve],
  );
  const rejectOne = useCallback(
    (s: DocumentSuggestion) => resolve(s, 'reject'),
    [resolve],
  );
  const focusOne = useCallback((s: DocumentSuggestion) => resolve(s, 'focus'), [resolve]);

  const value = useMemo<SuggestionModeValue>(
    () => ({
      enabled,
      setEnabled,
      toggle,
      extensionsFor,
      editorFor,
      acceptAll,
      rejectAll,
      editorCount,
      registeredSections,
      subscribe,
      suggestions,
      acceptOne,
      rejectOne,
      focusOne,
      onResolved,
      suggestionsWithKey,
      viewMode,
      setViewMode,
      viewClassName: viewModeClassName(viewMode),
    }),
    [
      enabled,
      setEnabled,
      toggle,
      extensionsFor,
      editorFor,
      acceptAll,
      rejectAll,
      editorCount,
      registeredSections,
      subscribe,
      suggestions,
      acceptOne,
      rejectOne,
      focusOne,
      onResolved,
      suggestionsWithKey,
      viewMode,
    ],
  );

  return (
    <SuggestionModeContext.Provider value={value}>{children}</SuggestionModeContext.Provider>
  );
}

/** Null when no provider is mounted — suggestion mode is opt-in per surface. */
export function useSuggestionModeOptional(): SuggestionModeValue | null {
  return useContext(SuggestionModeContext);
}

/**
 * Every suggestion in the document, re-read whenever any section editor changes.
 *
 * Deliberately NOT `useSyncExternalStore`: that requires a cached snapshot with
 * referential stability, and the snapshot here is a fresh array walked out of N
 * ProseMirror docs. Recomputing into state on notification is the same
 * correctness with none of the caching, and it keeps the "re-read on every
 * transaction" property that makes a REMOTE peer's suggestion appear.
 */
export function useDocumentSuggestions(): DocumentSuggestion[] {
  const ctx = useSuggestionModeOptional();
  const [list, setList] = useState<DocumentSuggestion[]>([]);

  useEffect(() => {
    if (!ctx) {
      setList([]);
      return;
    }
    const sync = () => setList(ctx.suggestions());
    sync();
    return ctx.subscribe(sync);
  }, [ctx]);

  return list;
}
