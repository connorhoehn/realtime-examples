// frontend/src/components/social/ChatColumnSurface.tsx
//
// THE ONE PLACE THE CHAT COLUMN'S BACKDROP IS DECIDED.
//
// Switching the composer to Agent or Terminal changes what Enter does: the
// message stops being a message and becomes an instruction to something that
// goes away and works. The column says so — it crossfades to the near-black
// console surface with the WebGL star field drifting behind the transcript,
// and back again when the mode returns to Chat.
//
// All of that lives in `ChatColumnBackdrop` (ui-components 2.343.0), which
// carries `data-theme="dark"` plus `.uic-chat-console` over the subtree so
// every composite in the column resolves to its night tokens without a single
// component change. This file stays because it is the seam the page wraps
// both halves of the column with — the message list AND the composer — and
// because the host's own `working` rule is decided here rather than inside a
// 4,000-line page.

import type { ReactNode } from 'react';
import { ChatColumnBackdrop } from '@connorhoehn/ui-components';

export type ChatColumnMode = 'chat' | 'agent' | 'terminal';

export interface ChatColumnSurfaceProps {
  /** What the composer is for. `agent` and `terminal` are the dark states. */
  mode: ChatColumnMode;
  /** Whether a loop this conversation started is working right now. */
  working: boolean;
  children: ReactNode;
}

/** Whether this mode is one the backdrop is meant to darken. */
export function chatColumnIsDark(mode: ChatColumnMode): boolean {
  return mode === 'agent' || mode === 'terminal';
}

export function ChatColumnSurface({ mode, working, children }: ChatColumnSurfaceProps) {
  return (
    <ChatColumnBackdrop
      mode={mode}
      working={working}
      // `h-full`, not just `flex-1`: the slot this column sits in is a plain
      // block, so flex growth does nothing there and the box was only as tall
      // as the transcript. That was invisible while this wrapper painted
      // nothing; the moment it paints, a column that stops two thirds of the
      // way down with white underneath reads as a broken build.
      className="h-full min-h-0 flex-1"
      data-testid="chat-column-surface"
    >
      {children}
    </ChatColumnBackdrop>
  );
}

export default ChatColumnSurface;
