// frontend/src/components/call/toolbarShortcuts.ts
//
// Bindings for the two consolidated toolbar controls, plus the focus rule
// that lets one of them coexist with the editor.
//
// The operator asked for ⌘I (transcribe) and ⌘C (call). Both were already
// taken:
//
//   ⌘I  — italic, in every Tiptap editor in this app.
//   ⌘C  — Copy. The pipeline canvas binds it too. Non-negotiable.
//
// What we do instead:
//
//   ⌘I         → Transcribe, but ONLY when focus is not in a text surface.
//                Inside an editor/input, we don't touch the event and
//                italic wins, because a writer typing ⌘I means italic.
//   ⌘⇧I        → Transcribe, unconditionally — the binding that still
//                works with the caret in a document.
//   ⌘⇧C        → Call picker. ⌘C stays Copy.
//
// Every one of these is spelled out in the buttons' `title`, which is the
// only place a user will ever discover them.

/** Cmd on macOS, Ctrl elsewhere. */
export function isCommandKey(e: KeyboardEvent): boolean {
  return e.metaKey || e.ctrlKey;
}

/**
 * True when the keystroke is landing in something the user is typing into
 * — a form field, or a rich-text editor (Tiptap renders `.ProseMirror`
 * contenteditables). These are the surfaces that own ⌘I for italic.
 */
export function isTextEntryTarget(target: EventTarget | null): boolean {
  const el = target as HTMLElement | null;
  if (!el || typeof el.tagName !== 'string') return false;
  const tag = el.tagName;
  if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT') return true;
  if (el.isContentEditable) return true;
  return typeof el.closest === 'function'
    ? !!el.closest('.ProseMirror, [contenteditable="true"]')
    : false;
}

export type ToolbarShortcut = 'call' | 'transcribe' | null;

/**
 * Which control (if any) a keydown should fire. Pure so the precedence
 * rules are testable without a DOM harness.
 */
export function matchToolbarShortcut(e: KeyboardEvent): ToolbarShortcut {
  if (!isCommandKey(e) || e.altKey || e.repeat) return null;
  // `e.key` is case-folded by Shift, so compare on `code`.
  const isI = e.code === 'KeyI' || e.key === 'i' || e.key === 'I';
  const isC = e.code === 'KeyC' || e.key === 'c' || e.key === 'C';

  if (e.shiftKey) {
    if (isC) return 'call';
    if (isI) return 'transcribe';
    return null;
  }
  // Plain ⌘I — yields to italic when the caret is in a text surface.
  if (isI && !isTextEntryTarget(e.target)) return 'transcribe';
  return null;
}

/** macOS renders the glyphs; everything else spells the keys out. */
export function shortcutLabels(): { call: string; transcribe: string } {
  const mac =
    typeof navigator !== 'undefined' && /Mac|iPhone|iPad/.test(navigator.platform || '');
  return mac
    ? { call: '⌘⇧C', transcribe: '⌘I (⌘⇧I in an editor)' }
    : { call: 'Ctrl+Shift+C', transcribe: 'Ctrl+I (Ctrl+Shift+I in an editor)' };
}
