// usePlaybackReactions — fetches the captured in-call reactions for a
// recording (call-reactions table via GET /api/video/reactions) and maps
// them onto ui-components' TimedReaction shape: offsetMs relative to the
// recording's startedAt, ready for <PlaybackReactionsLayer>.
//
// Reactions are queried by lobbyName over the recording's [startedAt,
// endedAt] window — the same join the backend transcript merge uses.
// Failures degrade to an empty list (playback must never break because
// the reactions query hiccuped).

import { useEffect, useState } from 'react';
import type { TimedReaction } from '@connorhoehn/ui-components/video';

const PLATFORM_API_URL =
  (import.meta.env as Record<string, string | undefined>).VITE_PLATFORM_API_URL ?? '/api';

interface CapturedReaction {
  reactionId: string;
  emoji: string;
  displayName?: string;
  userId?: string | null;
  at: string;
}

export function usePlaybackReactions(
  recording: { lobbyName?: string; startedAt: string; endedAt: string } | null,
  idToken: string | null,
): TimedReaction[] {
  const [reactions, setReactions] = useState<TimedReaction[]>([]);

  const lobbyName = recording?.lobbyName ?? null;
  const startedAt = recording?.startedAt ?? null;
  const endedAt = recording?.endedAt ?? null;

  useEffect(() => {
    setReactions([]);
    if (!lobbyName || !startedAt || !endedAt || !idToken) return;
    let cancelled = false;
    (async () => {
      try {
        const qs = new URLSearchParams({
          lobbyName,
          from: startedAt,
          to: endedAt,
        });
        const r = await fetch(`${PLATFORM_API_URL}/api/video/reactions?${qs}`, {
          headers: { Authorization: `Bearer ${idToken}` },
        });
        if (!r.ok || cancelled) return;
        const body = (await r.json()) as { reactions?: CapturedReaction[] };
        const startMs = Date.parse(startedAt);
        const mapped: TimedReaction[] = (body.reactions ?? []).map((row) => ({
          id: row.reactionId,
          emoji: row.emoji,
          offsetMs: Math.max(0, Date.parse(row.at) - startMs),
          ...(row.displayName ? { displayName: row.displayName } : {}),
        }));
        if (!cancelled) setReactions(mapped);
      } catch {
        // Soft-fail: no reactions overlay is better than a broken player.
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [lobbyName, startedAt, endedAt, idToken]);

  return reactions;
}
