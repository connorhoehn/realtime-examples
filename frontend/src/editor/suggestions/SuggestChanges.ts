// frontend/src/editor/suggestions/SuggestChanges.ts
//
// Suggestion mode ("track changes") as a Tiptap extension.
//
// With the mode ON, every ordinary edit — typing, deleting, formatting, pasting
// — is rewritten before it is dispatched so that it SUGGESTS the change instead
// of making it. With the mode OFF the editor behaves exactly as it does today;
// the rewrite is bypassed entirely.

import { Extension, type Editor } from '@tiptap/core';

import {
  applySuggestion,
  applySuggestions,
  createSuggestionIdentity,
  isSuggestChangesEnabled,
  revertSuggestion,
  revertSuggestions,
  selectSuggestion,
  shouldSkipSuggestChanges,
  suggestChanges,
  suggestChangesKey,
  transformToSuggestionTransaction,
  type SuggestionIdentity,
} from '../../vendor/prosemirror-suggest-changes';

export interface SuggestionUser {
  /** Stable user id — the attribution key. */
  id: string;
  /** Display name. */
  name: string;
}

export interface SuggestChangesOptions {
  /** Author every suggestion made through this editor is attributed to. */
  user: SuggestionUser;
  /** Whether suggestion mode starts on. */
  enabled: boolean;
  /** Clock seam, so tests can drive the ten-minute bucketing deterministically. */
  now: () => number;
  /**
   * Called with this editor instance on create; the returned function runs on
   * destroy. This is how a DOCUMENT-level suggestion toggle reaches every
   * section: a document renders N independent section editors, suggestion
   * mode lives in each one's ProseMirror plugin state, and the host adapter
   * (realtime-modules' TiptapEditor) exposes no editor handle. Registering
   * from inside the extension keeps that coordination here instead of
   * requiring a new prop on the adapter.
   */
  register?: (editor: Editor) => (() => void) | void;
}

declare module '@tiptap/core' {
  interface Commands<ReturnType> {
    suggestChanges: {
      /** Turn suggestion mode on or off. */
      setSuggestionMode: (enabled: boolean) => ReturnType;
      /** Flip suggestion mode. */
      toggleSuggestionMode: () => ReturnType;
      /** Accept one suggestion: keep its insertions, remove its deletions. */
      acceptSuggestion: (id: SuggestionIdentity) => ReturnType;
      /** Reject one suggestion: drop its insertions, restore its deletions. */
      rejectSuggestion: (id: SuggestionIdentity) => ReturnType;
      /** Accept every suggestion in the document. */
      acceptAllSuggestions: () => ReturnType;
      /** Reject every suggestion in the document. */
      rejectAllSuggestions: () => ReturnType;
      /** Move the selection onto a suggestion. */
      selectSuggestion: (id: SuggestionIdentity) => ReturnType;
    };
  }
}

export const SuggestChanges = Extension.create<SuggestChangesOptions>({
  name: 'suggestChanges',

  addOptions() {
    return {
      user: { id: 'anonymous', name: 'Anonymous' },
      enabled: false,
      now: () => Date.now(),
    };
  },

  addProseMirrorPlugins() {
    return [suggestChanges(this.options.enabled)];
  },

  onCreate() {
    const unregister = this.options.register?.(this.editor);
    if (typeof unregister === 'function') {
      this.storage.unregister = unregister;
    }
  },

  onDestroy() {
    const unregister = this.storage.unregister as (() => void) | undefined;
    if (unregister) {
      unregister();
      this.storage.unregister = undefined;
    }
  },

  /**
   * Tiptap's extension-level dispatch hook. This is the whole mechanism: the
   * transaction the editor was about to apply is swapped for one that records
   * the same edit as a suggestion.
   *
   * `shouldSkipSuggestChanges` is what keeps this safe under Yjs — a remote
   * peer's update arrives here as an ordinary transaction, and re-tracking it
   * would duplicate their edit as our own suggestion.
   */
  dispatchTransaction({ transaction, next }) {
    const state = this.editor.state;
    if (!isSuggestChangesEnabled(state) || shouldSkipSuggestChanges(transaction)) {
      next(transaction);
      return;
    }
    const { user, now } = this.options;
    next(
      transformToSuggestionTransaction(transaction, state, () =>
        createSuggestionIdentity(user.id, user.name, now()),
      ),
    );
  },

  addCommands() {
    return {
      setSuggestionMode:
        (enabled: boolean) =>
        ({ state, dispatch }) => {
          if (!suggestChangesKey.getState(state)) return false;
          // `skip: true` so this control transaction is never itself tracked.
          dispatch?.(state.tr.setMeta(suggestChangesKey, { skip: true, enabled }));
          return true;
        },

      toggleSuggestionMode:
        () =>
        ({ state, dispatch }) => {
          const pluginState = suggestChangesKey.getState(state);
          if (!pluginState) return false;
          dispatch?.(
            state.tr.setMeta(suggestChangesKey, { skip: true, enabled: !pluginState.enabled }),
          );
          return true;
        },

      acceptSuggestion:
        (id: SuggestionIdentity) =>
        ({ state, dispatch }) =>
          applySuggestion(id)(state, dispatch),

      rejectSuggestion:
        (id: SuggestionIdentity) =>
        ({ state, dispatch }) =>
          revertSuggestion(id)(state, dispatch),

      acceptAllSuggestions:
        () =>
        ({ state, dispatch }) =>
          applySuggestions(state, dispatch),

      rejectAllSuggestions:
        () =>
        ({ state, dispatch }) =>
          revertSuggestions(state, dispatch),

      selectSuggestion:
        (id: SuggestionIdentity) =>
        ({ state, dispatch }) =>
          selectSuggestion(id)(state, dispatch),
    };
  },

  addKeyboardShortcuts() {
    return {
      // Word uses Ctrl+Shift+E for the same thing.
      'Mod-Shift-e': () => this.editor.commands.toggleSuggestionMode(),
    };
  },
});
