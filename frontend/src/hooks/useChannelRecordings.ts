// useChannelRecordings — the calls recorded in one conversation.
//
// No new binding is needed for this. A DM chat channel is `chat:dm:<sorted
// userIds>` and the call it hosts uses the lobby `dm:<sorted userIds>` — the
// same string with the `chat:` prefix removed. The recordings API already
// filters by lobbyName, so the conversation's recordings are one derivation
// and one fetch away, and a call that happened in a thread stops being
// findable only from a separate top-level page.
//
// A channel with no lobby of its own (a named room, say) yields no lobby and
// the hook returns nothing rather than fetching the whole account's history
// and labelling it "this conversation".

import { useEffect, useRef, useState } from 'react';
import { PLATFORM_API_URL } from '../utils/platformApi';

export interface ChannelRecording {
  recordingId: string;
  startedAt?: string;
  durationMs?: number;
  participantCount?: number;
  participants?: Array<{ userId: string; displayName?: string }>;
  thumbnailUrl?: string;
  composedUrl?: string;
  playable?: boolean;
}

/**
 * The call lobby a chat channel's calls run in, or null when it has none.
 *
 *   `chat:dm:a:b` → `dm:a:b`   the DM's ring lobby, the same string minus the
 *                              `chat:` prefix
 *   `room:standup` → itself    a room's chat channel IS its lobby; one name
 *                              for one place
 *
 * Anything else has no lobby of its own, and returning null is what stops the
 * Calls tab fetching the whole account's history and labelling it "this
 * conversation".
 */
export function lobbyForChannel(channel: string | null): string | null {
  if (!channel) return null;
  if (channel.startsWith('chat:dm:')) return channel.slice('chat:'.length);
  if (channel.startsWith('room:')) return channel;
  return null;
}

export function useChannelRecordings(
  channel: string | null,
  idToken: string | null,
): { recordings: ChannelRecording[]; loading: boolean } {
  const [recordings, setRecordings] = useState<ChannelRecording[]>([]);
  const [loading, setLoading] = useState(false);
  const idTokenRef = useRef(idToken);
  useEffect(() => { idTokenRef.current = idToken; }, [idToken]);

  const lobby = lobbyForChannel(channel);

  useEffect(() => {
    // Another conversation's calls must never linger under this one's tab.
    setRecordings([]);
    if (!lobby || !idTokenRef.current) return;
    let cancelled = false;
    setLoading(true);
    void (async () => {
      try {
        const res = await fetch(
          `${PLATFORM_API_URL}/api/recordings?limit=50&lobbyName=${encodeURIComponent(lobby)}`,
          { headers: { Authorization: `Bearer ${idTokenRef.current}` } },
        );
        if (!res.ok) return;
        const body = (await res.json()) as { items?: Array<Record<string, unknown>> };
        if (cancelled) return;
        setRecordings(
          (body.items ?? []).map((r) => ({
            recordingId: String(r.recordingId ?? ''),
            startedAt: typeof r.startedAt === 'string' ? r.startedAt : undefined,
            durationMs: typeof r.durationMs === 'number' ? r.durationMs : undefined,
            participantCount: typeof r.participantCount === 'number' ? r.participantCount : undefined,
            participants: Array.isArray(r.participants)
              ? (r.participants as Array<{ userId: string; displayName?: string }>)
              : undefined,
            thumbnailUrl: typeof r.thumbnailUrl === 'string' ? r.thumbnailUrl : undefined,
            composedUrl: typeof r.composedUrl === 'string' ? r.composedUrl : undefined,
            // Most solo recordings in this stack never compose, and a row that
            // opens an empty player reads as a broken product. The list says
            // so instead.
            playable: typeof r.composedUrl === 'string' && r.composedUrl.length > 0,
          })).filter((r) => r.recordingId),
        );
      } catch {
        /* transient — an empty tab beats a broken page */
      } finally {
        if (!cancelled) setLoading(false);
      }
    })();
    return () => { cancelled = true; };
  }, [lobby]);

  return { recordings, loading };
}
