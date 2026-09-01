// frontend/src/components/doc-editor/canvas/editorLifecycle.ts
//
// Is this editor safe to touch?
//
// THE TRAP, because it has now bitten twice in two different files:
//
//   if (!editor) return;          // guards NULL
//   editor.commands.doThing();    // still throws
//
//   const dom = editor?.view?.dom; // LOOKS like it guards
//                                  // still throws
//
// Tiptap's `view` is a GETTER that THROWS when the view is not mounted:
//
//   [tiptap error]: The editor view is not available. Cannot access view['dom'].
//
// and `commands` dereferences that same view, giving
//
//   TypeError: Cannot read properties of null (reading 'commands')
//
// Optional chaining guards a null VALUE, not a throwing ACCESSOR — `editor?.view`
// invokes the getter the moment `editor` is non-null. And a null check on
// `editor` says nothing about whether its view still exists.
//
// WHEN IT ACTUALLY FIRES: navigating from a canvas document to a sectioned one.
// `CanvasDocumentPane` stays mounted (it renders the conversion prompt for a
// legacy document), so its effects re-run against an editor whose view has just
// been torn down. Both throws happen inside PASSIVE EFFECTS, which React does not
// contain — they escape to the page's ErrorBoundary and take out the whole
// document route rather than one gutter or one highlight.
//
// The two navigation directions are not symmetric, which is why this was easy to
// miss: canvas -> canvas re-uses a live view, and sections -> canvas builds a
// fresh one. Only canvas -> sections leaves a mounted component holding a dead
// editor.

import type { Editor } from '@tiptap/react';

/**
 * The editor's DOM, or null when there is no mounted view.
 *
 * Use this instead of `editor?.view?.dom` anywhere that runs in an effect.
 */
export function viewDom(editor: Editor | null): HTMLElement | null {
  if (!editor || editor.isDestroyed) return null;
  try {
    return (editor.view?.dom as HTMLElement) ?? null;
  } catch {
    return null; // view not mounted — nothing to measure, not an error
  }
}

/**
 * True when `editor.commands` / `editor.state` can be touched safely.
 *
 * Probes the view through the same try/catch rather than trusting `isDestroyed`,
 * because "destroyed" and "not yet mounted" are different states and only one of
 * them has a flag.
 */
export function isEditorLive(editor: Editor | null): editor is Editor {
  return viewDom(editor) !== null;
}
