// frontend/src/components/social/ChatColumnSurface.tsx
//
// THE ONE PLACE THE COMPOSE BOX'S BACKDROP IS DECIDED.
//
// Switching the composer to Agent or Terminal changes what Enter does: the
// message stops being a message and becomes an instruction to something that
// goes away and works. The compose box says so — it crossfades to the
// near-black console surface with the WebGL star field drifting behind it,
// and back again when the mode returns to Chat. The transcript above it is
// unaffected: it stays the ordinary light surface in every mode, because a
// message you are reading does not become an instruction just because the
// box below it did.
//
// All of that lives in `ChatColumnBackdrop` (ui-components 2.343.0), which
// carries `data-theme="dark"` plus `.uic-chat-console` over the subtree so
// every composite inside resolves to its night tokens without a single
// component change. This file stays because it is the seam the page wraps
// ONLY the composer's node with (MessagesPage's `composer={…}` prop to
// ChatPanel, not the panel itself) — and because the host's own `working`
// rule is decided here rather than inside a 4,000-line page.

import type { ReactNode } from 'react';
import { ChatColumnBackdrop } from '@connorhoehn/ui-components';

export type ChatColumnMode = 'chat' | 'agent' | 'terminal';

export interface ChatColumnSurfaceProps {
  /** What the composer is for. `agent` and `terminal` are the dark states. */
  mode: ChatColumnMode;
  /** Whether a loop this conversation started is working right now. */
  working: boolean;
  /** The composer's own node — QuoteBlock/Banner/RichChatSurface, not the transcript. */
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
      // `shrink-0`, not `h-full flex-1`: this wraps the compose box now, not
      // the column, so it sizes to its own content instead of stretching to
      // fill the slot underneath it. `rounded-lg overflow-hidden` matches
      // RichChatComposer's own frame (its `chat-composer` div is `rounded-lg`
      // too) so the console backdrop's particle field is clipped to the same
      // rounded box rather than showing hard square corners past it.
      className="shrink-0 rounded-lg overflow-hidden"
      data-testid="chat-column-surface"
    >
      {children}
    </ChatColumnBackdrop>
  );
}

export default ChatColumnSurface;
