// The live half of a recording card in chat.
//
// The chat message stamps what was true when the recording was saved
// (`metadata.kind === 'recording'`). What is true NOW — has compose finished,
// is there a thumbnail, a transcript, a summary, when does it expire — lives
// in GET /api/recordings/:id. This reads it for every recording card in a
// thread and keeps reading while the pipeline is still working, the way
// useAgentRunStatus does for run cards, so the message never has to be
// rewritten as the recording moves through the pipeline.

import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { RecordingCardStatus, RecordingParticipant, RecordingStage } from '@connorhoehn/ui-components/social';
import { PLATFORM_API_URL } from '../utils/platformApi';

export interface RecordingPerson {
  displayName?: string;
  avatarUrl?: string;
}

export interface RecordingDetail {
  recordingId: string;
  stage?: RecordingStage;
  startedAt?: string;
  durationMs?: number;
  thumbnailUrl?: string | null;
  participants?: Array<{ userId: string; displayName?: string }>;
  participantCount?: number;
  startedBy?: string;
  transcriptStatus?: 'pending' | 'processing' | 'ready' | 'failed';
  summaryStatus?: 'pending' | 'processing' | 'ready' | 'failed' | 'skipped';
  expiresAt?: string | null;
  composedUrl?: string | null;
  lobbyName?: string;
}

export interface UseRecordingCardsOptions {
  idToken: string | null;
  /** Names and avatars for the people in the call — the directory the chat already has. */
  resolvePerson?: (userId: string) => RecordingPerson | undefined;
  /** How often to re-read a recording that is still being processed. */
  pollMs?: number;
}

/** The recording ids the cards in a thread refer to, in thread order, once each. */
export function recordingIdsFromMessages(messages: ReadonlyArray<{ metadata?: Record<string, unknown> | undefined }>): string[] {
  const out: string[] = [];
  const seen = new Set<string>();
  for (const m of messages) {
    const md = m.metadata;
    if (!md || md.kind !== 'recording' || typeof md.recordingId !== 'string' || !md.recordingId) continue;
    if (seen.has(md.recordingId)) continue;
    seen.add(md.recordingId);
    out.push(md.recordingId);
  }
  return out;
}

/** The expiry the chat message stamped on a recording card, when the API has nothing newer. */
export function stampedRecordingExpiry(messages: ReadonlyArray<{ metadata?: Record<string, unknown> | undefined }>, recordingId: string): string | undefined {
  for (const m of messages) {
    const md = m.metadata;
    if (md?.kind === 'recording' && md.recordingId === recordingId && typeof md.expiresAt === 'string') return md.expiresAt;
  }
  return undefined;
}

const SETTLED: ReadonlySet<RecordingStage> = new Set<RecordingStage>(['ready', 'failed']);

/** The API's row as the card wants it. */
export function toRecordingCardStatus(d: RecordingDetail, resolvePerson?: UseRecordingCardsOptions['resolvePerson']): RecordingCardStatus {
  const participants: RecordingParticipant[] = (d.participants ?? []).map((p) => {
    const known = resolvePerson?.(p.userId);
    return {
      id: p.userId,
      name: known?.displayName ?? p.displayName ?? p.userId,
      ...(known?.avatarUrl ? { avatarUrl: known.avatarUrl } : {}),
    };
  });
  const by = d.startedBy ? (resolvePerson?.(d.startedBy)?.displayName ?? d.participants?.find((p) => p.userId === d.startedBy)?.displayName) : undefined;
  return {
    ...(d.stage ? { stage: d.stage } : {}),
    ...(d.startedAt ? { startedAt: d.startedAt } : {}),
    ...(typeof d.durationMs === 'number' && d.durationMs > 0 ? { durationMs: d.durationMs } : {}),
    ...(d.thumbnailUrl ? { thumbnailUrl: d.thumbnailUrl } : {}),
    ...(participants.length ? { participants } : {}),
    ...(typeof d.participantCount === 'number' ? { participantCount: d.participantCount } : {}),
    ...(by ? { recordedBy: by } : {}),
    transcriptReady: d.transcriptStatus === 'ready',
    summaryReady: d.summaryStatus === 'ready',
    ...(d.expiresAt ? { expiresAt: d.expiresAt } : {}),
  };
}

export function useRecordingCards(recordingIds: readonly string[], { idToken, resolvePerson, pollMs = 10_000 }: UseRecordingCardsOptions) {
  const [details, setDetails] = useState<Record<string, RecordingDetail | null>>({});
  const detailsRef = useRef(details);
  detailsRef.current = details;
  // One key for the set, so the effect re-runs on membership, not identity.
  const idsKey = recordingIds.join('\n');

  useEffect(() => {
    if (!idsKey) return;
    const ids = idsKey.split('\n');
    let cancelled = false;
    let timer: ReturnType<typeof setTimeout> | null = null;

    const read = async () => {
      const pending = ids.filter((id) => {
        const known = detailsRef.current[id];
        // `null` is a 404 — the API has no such recording (a card from a
        // demo, or a row already expired). Asking again will not change it.
        if (known === null) return false;
        return !known || !known.stage || !SETTLED.has(known.stage);
      });
      if (pending.length === 0) return;
      const results = await Promise.all(pending.map(async (id): Promise<[string, RecordingDetail | null | undefined]> => {
        try {
          const res = await fetch(`${PLATFORM_API_URL}/api/recordings/${encodeURIComponent(id)}`, {
            headers: idToken ? { Authorization: `Bearer ${idToken}` } : {},
          });
          if (res.status === 404) return [id, null];
          if (!res.ok) return [id, undefined];
          return [id, (await res.json()) as RecordingDetail];
        } catch {
          return [id, undefined];
        }
      }));
      if (cancelled) return;
      setDetails((prev) => {
        let next = prev;
        for (const [id, d] of results) {
          if (d === undefined) continue;
          if (next === prev) next = { ...prev };
          next[id] = d;
        }
        return next;
      });
      const stillWorking = results.some(([, d]) => d === undefined || (d && (!d.stage || !SETTLED.has(d.stage))));
      if (stillWorking) timer = setTimeout(read, pollMs);
    };

    void read();
    return () => {
      cancelled = true;
      if (timer) clearTimeout(timer);
    };
  }, [idsKey, idToken, pollMs]);

  const statuses = useMemo(() => {
    const out = new Map<string, RecordingCardStatus>();
    for (const [id, d] of Object.entries(details)) {
      // A 404 is an answer: the recording expired or was removed. The card
      // says so rather than offering a play button and an expiry to change.
      out.set(id, d ? toRecordingCardStatus(d, resolvePerson) : { stage: 'gone' });
    }
    return out;
  }, [details, resolvePerson]);

  const statusFor = useCallback((id: string) => statuses.get(id), [statuses]);
  const detailFor = useCallback((id: string) => details[id] ?? undefined, [details]);
  /** Fold a change the client just made (an expiry, say) into what the cards show, without a refetch. */
  const applyDetail = useCallback((id: string, patch: Partial<RecordingDetail>) => {
    setDetails((prev) => ({ ...prev, [id]: { ...(prev[id] ?? { recordingId: id }), ...patch } }));
  }, []);
  return { statusFor, detailFor, applyDetail };
}

/** Sets when the recording expires (ISO), or `null` to keep it. Throws with the server's reason. */
export async function setRecordingExpiry(idToken: string | null, recordingId: string, expiresAt: string | null): Promise<string | null> {
  const res = await fetch(`${PLATFORM_API_URL}/api/recordings/${encodeURIComponent(recordingId)}/expiry`, {
    method: 'PATCH',
    headers: { 'Content-Type': 'application/json', ...(idToken ? { Authorization: `Bearer ${idToken}` } : {}) },
    body: JSON.stringify({ expiresAt }),
  });
  if (!res.ok) {
    const body = (await res.json().catch(() => ({}))) as { error?: string };
    throw new Error(body.error ?? `Could not change the expiry (${res.status})`);
  }
  const out = (await res.json()) as { expiresAt: string | null };
  return out.expiresAt;
}

/** Mints a share link for the recording and returns it absolute. Throws with the server's reason. */
export async function mintRecordingShareLink(idToken: string | null, recordingId: string, ttlSeconds?: number): Promise<string> {
  const res = await fetch(`${PLATFORM_API_URL}/api/recordings/${encodeURIComponent(recordingId)}/share`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', ...(idToken ? { Authorization: `Bearer ${idToken}` } : {}) },
    body: JSON.stringify(ttlSeconds ? { ttlSeconds } : {}),
  });
  if (!res.ok) {
    const body = (await res.json().catch(() => ({}))) as { error?: string };
    throw new Error(body.error ?? `Could not create a share link (${res.status})`);
  }
  const { shareUrl } = (await res.json()) as { shareUrl?: string };
  if (!shareUrl) throw new Error('The server returned no share link');
  return new URL(shareUrl, window.location.origin).toString();
}

/** The recording's own page — player, transcript, summary. */
export function recordingPagePath(recordingId: string, tab?: 'transcript' | 'summary'): string {
  const base = `/social/recordings/${encodeURIComponent(recordingId)}`;
  return tab ? `${base}?tab=${tab}` : base;
}

export default useRecordingCards;
