// frontend/src/components/pipelines/canvas/useEditorKeybindings.ts
//
// Centralized keyboard-shortcut hook for the pipeline editor surface.
//
// Owns the page-level shortcuts that authors expect to "just work":
//   ⌘/Ctrl + S          save the pipeline (whatever the toolbar Save does)
//   ⌘/Ctrl + Enter      trigger a run (whatever the toolbar Run does)
//   ⌘/Ctrl + .          cancel the active run (if one is in flight)
//   ⌘/Ctrl + Z          undo
//   ⌘/Ctrl + Shift + Z  redo
//   Escape              deselect the currently selected node — this also
//                       unmounts the ConfigPanel, since the editor renders it
//                       conditionally on `selectedNodeId !== null`.
//
// xyflow ships its own Backspace/Delete/copy/paste defaults on the canvas;
// we deliberately do not bind those here so xyflow keeps owning them.
//
// The handler bails when the keydown target is an `<input>`, `<textarea>`,
// `<select>`, or `contenteditable` element so authors typing in the prompt
// textarea (or any other field) never accidentally trigger save/run/escape.

import { useEffect } from 'react';
import { isEditableTarget } from './PipelineCanvas';

export interface UseEditorKeybindingsParams {
  /** Persist the current pipeline definition. */
  save: () => void;
  /** Trigger a run (same path as the toolbar Run button). */
  runPipeline: () => void | Promise<void>;
  /** Cancel the in-flight run, if any. */
  cancelRun: () => void;
  /** Deselect node — closes ConfigPanel as a side effect of unmounting. */
  deselectNode: () => void;
  /** Undo last edit. */
  undo: () => void;
  /** Redo last edit. */
  redo: () => void;
  /** Optional callback fired after a successful save (e.g. show a toast). */
  onAfterSave?: () => void;
}

export function useEditorKeybindings({
  save,
  runPipeline,
  cancelRun,
  deselectNode,
  undo,
  redo,
  onAfterSave,
}: UseEditorKeybindingsParams): void {
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      // Never hijack keystrokes inside form fields / contenteditable surfaces.
      if (isEditableTarget(e.target)) return;

      const mod = e.metaKey || e.ctrlKey;

      if (mod && e.key.toLowerCase() === 's') {
        e.preventDefault();
        save();
        onAfterSave?.();
        return;
      }
      if (mod && e.key === 'Enter') {
        e.preventDefault();
        void runPipeline();
        return;
      }
      if (mod && e.key === '.') {
        e.preventDefault();
        cancelRun();
        return;
      }
      if (mod && e.shiftKey && e.key.toLowerCase() === 'z') {
        e.preventDefault();
        redo();
        return;
      }
      if (mod && e.key.toLowerCase() === 'z') {
        e.preventDefault();
        undo();
        return;
      }
      if (e.key === 'Escape') {
        // Deselecting the node also closes the ConfigPanel because the
        // editor only mounts ConfigPanel while `selectedNodeId !== null`.
        deselectNode();
        return;
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [save, runPipeline, cancelRun, deselectNode, undo, redo, onAfterSave]);
}
