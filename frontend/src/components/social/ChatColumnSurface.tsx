// frontend/src/components/social/ChatColumnSurface.tsx
//
// THE ONE PLACE THE CHAT COLUMN'S BACKDROP IS DECIDED.
//
// The agreed direction is that the chat column goes dark behind a WebGL
// particle star field while the composer is in Agent or Terminal mode — the
// column becomes the agent's surface, not just a chat with a different
// placeholder. The library piece for that (`ChatColumnBackdrop`, wrapping
// `ParticlesBackground`) is not in the pinned build yet.
//
// So this exists now, doing nothing visible, for one reason: when the pin
// lands, the change is this file and nothing else. Both halves of the column —
// the message list and the composer — are inside it, which is what makes the
// swap a wrapper rather than a hunt through a 4,000-line page.
//
// It is deliberately NOT a div with a dark class today. A half-built backdrop
// that darkens the column without the field behind it looks like a bug, and
// guessing at the palette here would be a second opinion the library then has
// to fight.

import type { ReactNode } from 'react';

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
    <div
      className="flex min-h-0 flex-1 flex-col"
      data-testid="chat-column-surface"
      data-mode={mode}
      data-working={working ? 'true' : 'false'}
      data-dark={chatColumnIsDark(mode) ? 'true' : 'false'}
    >
      {children}
    </div>
  );
}

export default ChatColumnSurface;
