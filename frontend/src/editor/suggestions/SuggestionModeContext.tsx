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
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from 'react';
import type { Editor } from '@tiptap/core';
import type { Extensions } from '@tiptap/react';
import { SuggestChanges, type SuggestionUser } from './SuggestChanges';

export interface SuggestionModeValue {
  /** Whether suggestion mode is on for this document. */
  enabled: boolean;
  setEnabled: (next: boolean) => void;
  toggle: () => void;
  /** Pass to every EDITABLE section editor's `extensions` prop. */
  extensions: Extensions;
  /** Accept/reject across every section editor in the document. */
  acceptAll: () => void;
  rejectAll: () => void;
  /** Live editor count — useful for tests and empty-state UI. */
  editorCount: () => number;
}

const SuggestionModeContext = createContext<SuggestionModeValue | null>(null);

export function SuggestionModeProvider({
  user,
  children,
}: {
  user: SuggestionUser;
  children: ReactNode;
}) {
  const [enabled, setEnabledState] = useState(false);
  const editorsRef = useRef(new Set<Editor>());
  // Read through a ref so `extensions` never has to change identity when the
  // mode flips — rebuilding it would be a no-op for existing editors anyway.
  const enabledRef = useRef(enabled);

  const register = useCallback((editor: Editor) => {
    editorsRef.current.add(editor);
    // A section that mounts while the mode is already on must come up in
    // suggestion mode too, or edits in a newly-added section would land as
    // direct changes while every other section tracked them.
    if (enabledRef.current) {
      editor.commands.setSuggestionMode(true);
    }
    return () => {
      editorsRef.current.delete(editor);
    };
  }, []);

  const userId = user.id;
  const userName = user.name;
  const extensions = useMemo<Extensions>(
    () => [
      SuggestChanges.configure({
        user: { id: userId, name: userName },
        enabled: false,
        register,
      }),
    ],
    [userId, userName, register],
  );

  const setEnabled = useCallback((next: boolean) => {
    enabledRef.current = next;
    setEnabledState(next);
    for (const editor of editorsRef.current) {
      // A destroyed editor that outlived its unregister would throw here and
      // strand the rest of the document in the old mode.
      if (!editor.isDestroyed) editor.commands.setSuggestionMode(next);
    }
  }, []);

  const toggle = useCallback(() => setEnabled(!enabledRef.current), [setEnabled]);

  const acceptAll = useCallback(() => {
    for (const editor of editorsRef.current) {
      if (!editor.isDestroyed) editor.commands.acceptAllSuggestions();
    }
  }, []);

  const rejectAll = useCallback(() => {
    for (const editor of editorsRef.current) {
      if (!editor.isDestroyed) editor.commands.rejectAllSuggestions();
    }
  }, []);

  const editorCount = useCallback(() => editorsRef.current.size, []);

  const value = useMemo<SuggestionModeValue>(
    () => ({ enabled, setEnabled, toggle, extensions, acceptAll, rejectAll, editorCount }),
    [enabled, setEnabled, toggle, extensions, acceptAll, rejectAll, editorCount],
  );

  return (
    <SuggestionModeContext.Provider value={value}>{children}</SuggestionModeContext.Provider>
  );
}

/** Null when no provider is mounted — suggestion mode is opt-in per surface. */
export function useSuggestionModeOptional(): SuggestionModeValue | null {
  return useContext(SuggestionModeContext);
}
