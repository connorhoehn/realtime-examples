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
import { lobbyForChannel } from '@connorhoehn/realtime-modules/call';

/** LVS's own words for where the compose job got to. */
export type RecordingComposeStatus =
  | 'queued' | 'running' | 'ok' | 'degraded' | 'failed' | 'skipped';

export interface ChannelRecording {
  recordingId: string;
  startedAt?: string;
  durationMs?: number;
  participantCount?: number;
  participants?: Array<{ userId: string; displayName?: string }>;
  thumbnailUrl?: string;
  composeStatus?: RecordingComposeStatus;
  playable?: boolean;
}

/**
 * One row per recording.
 *
 * `/api/recordings` has returned the same call twice: the server's fan-out
 * index keys on `${startedAt}#${recordingId}`, `startedAt` used to be
 * synthesized from the receiver's own clock, and a redelivered webhook
 * therefore wrote a SECOND row 30ms away from the first. Observed live:
 * eight rows, seven recordings, `…10-30-33-757Z-4b2365cf` listed twice with
 * every other field identical.
 *
 * The cause is fixed server-side — LVS sends the real `startedAt` now, the
 * write path evicts its own stale keys, and the query dedupes. This stays
 * anyway. Rendering one call as two is a bug the user sees directly, the
 * check is O(n) over at most fifty rows, and a list is the wrong place to
 * find out that an upstream invariant slipped.
 *
 * First occurrence wins: the API returns newest-first, and among rows that
 * differ only in a synthesized timestamp the newest is the most recently
 * written.
 */
export function dedupeRecordings(rows: ChannelRecording[]): ChannelRecording[] {
  const seen = new Set<string>();
  const out: ChannelRecording[] = [];
  for (const r of rows) {
    if (seen.has(r.recordingId)) continue;
    seen.add(r.recordingId);
    out.push(r);
  }
  return out;
}

/**
 * Can this row be opened?
 *
 * NOT `!!composedUrl`, which is what this used to ask: platform-api never
 * assigns `composedUrl` (its own source says so), so that test marked every
 * recording unplayable — the exact opposite of the failure it was written to
 * prevent, and it would have hidden all ten recordings in this workspace.
 *
 * `composeStatus` is the real signal, and the rule splits three ways:
 *   ok / degraded      → composed; degraded is imperfect, not absent
 *   queued / running   → not yet, and saying so beats an empty player
 *   failed / skipped   → never
 *
 * An ABSENT status opens. Half the rows here predate the field, the detail
 * view resolves the true state on selection anyway, and hiding a working
 * recording is a worse error than opening one that turns out not to be there.
 */
export function isRecordingPlayable(status?: RecordingComposeStatus): boolean {
  if (!status) return true;
  return status === 'ok' || status === 'degraded';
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

// The lobby ↔ channel rule now lives in realtime-modules, in both
// directions, because the gateway needs the inverse to post a finished call
// into its thread and two copies of one rule drift silently. Re-exported here
// so this module's existing importers are unaffected.
export { lobbyForChannel };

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
          dedupeRecordings((body.items ?? []).map((r) => ({
            recordingId: String(r.recordingId ?? ''),
            startedAt: typeof r.startedAt === 'string' ? r.startedAt : undefined,
            durationMs: typeof r.durationMs === 'number' ? r.durationMs : undefined,
            participantCount: typeof r.participantCount === 'number' ? r.participantCount : undefined,
            participants: Array.isArray(r.participants)
              ? (r.participants as Array<{ userId: string; displayName?: string }>)
              : undefined,
            thumbnailUrl: typeof r.thumbnailUrl === 'string' ? r.thumbnailUrl : undefined,
            composeStatus: typeof r.composeStatus === 'string'
              ? (r.composeStatus as RecordingComposeStatus)
              : undefined,
            playable: isRecordingPlayable(
              typeof r.composeStatus === 'string'
                ? (r.composeStatus as RecordingComposeStatus)
                : undefined,
            ),
          })).filter((r) => r.recordingId)),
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
