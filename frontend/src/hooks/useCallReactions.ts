// frontend/src/hooks/useCallReactions.ts
//
// In-call reactions ADAPTER — rides @connorhoehn/realtime-modules'
// library useReactions (subscribe/send on the gateway reaction service,
// via GatewayContext like the chat adapter) and maps the wire Reaction
// onto the shape ui-components' <ReactionOverlay> renders.
//
// Two call-specific concerns live here:
//   1. metadata.lobbyName — attached to every send so the gateway's
//      durable capture (`call:reaction.recorded` → call-reactions table →
//      transcript merge) always records the REAL lobby, even when the
//      wire channel is a hashed fallback for over-long names.
//   2. identity fields — the gateway stamps userId/displayName
//      server-side (rm 0.24.0 identityResolver); the library's client
//      Reaction type predates those fields, so we read them defensively.

import { useCallback, useMemo } from 'react';
import { useReactions as useLibraryReactions } from '@connorhoehn/realtime-modules/client';
import type { Reaction as WireReaction } from '@connorhoehn/realtime-modules/client';

export interface CallReaction {
  id: string;
  emoji: string;
  userId?: string;
  displayName?: string;
}

/** Emoji offered in calls — the intersection of ui-components' picker set
 *  and the gateway ReactionService catalog (which REJECTS unknown emoji;
 *  notably 👏 is in the picker default but NOT in the service catalog). */
export const CALL_REACTION_EMOJIS = ['👍', '❤️', '🔥', '😂', '🎉', '😮', '💯', '🚀'];

export function useCallReactions(
  channel: string,
  lobbyName: string,
): { reactions: CallReaction[]; react: (emoji: string) => void } {
  const { reactions: wireReactions, react: libraryReact } = useLibraryReactions(channel);

  const reactions = useMemo<CallReaction[]>(
    () =>
      wireReactions.map((r: WireReaction) => {
        const extra = r as WireReaction & { userId?: string | null; displayName?: string };
        return {
          id: r.id,
          emoji: r.emoji,
          ...(extra.userId ? { userId: extra.userId } : {}),
          ...(extra.displayName ? { displayName: extra.displayName } : {}),
        };
      }),
    [wireReactions],
  );

  const react = useCallback(
    (emoji: string) => {
      libraryReact(emoji, { metadata: { lobbyName } });
    },
    [libraryReact, lobbyName],
  );

  return { reactions, react };
}
