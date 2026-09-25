// frontend/src/components/doc-editor/call/useDocumentCallIndicators.ts
//
// `DocumentInfo.call` for the documents list (SPEC §2.7): which listed
// documents have a live call, and how many are on it. Platform-api has no
// batch route yet, so this reads `GET /api/video/sessions/document/:id` for
// the rows on screen only — capped, four at a time, cached for 30 s — and
// lets the call this browser already knows (the controller) win, since it is
// live rather than polled.

import { useEffect, useMemo, useRef, useState } from 'react';
import { toDocumentCallSession } from '@connorhoehn/realtime-modules/client/video';
import type { DocumentInfo } from '../../../hooks/useDocuments';
import { PLATFORM_API_URL } from '../../../utils/platformApi';
import { useDocumentCallOptional } from './documentCallContext';

export type DocumentCallIndicator = NonNullable<DocumentInfo['call']>;

const TTL_MS = 30_000;
const MAX_ROWS = 30;
const CONCURRENCY = 4;
const cache = new Map<string, { at: number; value: DocumentCallIndicator | null }>();

/** A live document-review row → the indicator, or null (ended, empty, other kinds). */
export function indicatorFromRows(rows: unknown[]): DocumentCallIndicator | null {
  let best: DocumentCallIndicator | null = null;
  for (const raw of rows) {
    if (!raw || typeof raw !== 'object') continue;
    const row = raw as Record<string, unknown>;
    if (row.kind !== undefined && row.kind !== 'document-review') continue;
    if (row.endedAt != null || row.status === 'ended') continue;
    const s = toDocumentCallSession(row);
    const count = typeof row.participantCount === 'number' ? row.participantCount : s?.participantCount ?? 0;
    if (!s || count <= 0) continue;
    if (!best || count > best.participantCount) best = { callId: s.sessionId, title: s.title, participantCount: count };
  }
  return best;
}

export function useDocumentCallIndicators(documentIds: readonly string[], idToken: string | null): ReadonlyMap<string, DocumentCallIndicator> {
  const ctx = useDocumentCallOptional();
  const [polled, setPolled] = useState<ReadonlyMap<string, DocumentCallIndicator>>(() => new Map());
  const ids = useMemo(() => documentIds.slice(0, MAX_ROWS), [documentIds]);
  const key = ids.join(',');
  const tokenRef = useRef(idToken);
  tokenRef.current = idToken;

  useEffect(() => {
    if (!idToken || ids.length === 0) return;
    let cancelled = false;
    const read = async () => {
      const queue = ids.filter((id) => { const c = cache.get(id); return !c || Date.now() - c.at > TTL_MS; });
      const work = async () => {
        for (let id = queue.shift(); id; id = queue.shift()) {
          try {
            const res = await fetch(`${PLATFORM_API_URL}/api/video/sessions/document/${encodeURIComponent(id)}`, {
              headers: { Authorization: `Bearer ${tokenRef.current ?? ''}` },
            });
            const body = res.ok ? await res.json() as { sessions?: unknown[] } : {};
            cache.set(id, { at: Date.now(), value: indicatorFromRows(Array.isArray(body.sessions) ? body.sessions : []) });
          } catch { cache.set(id, { at: Date.now(), value: null }); }
        }
      };
      await Promise.all(Array.from({ length: CONCURRENCY }, work));
      if (cancelled) return;
      const next = new Map<string, DocumentCallIndicator>();
      for (const id of ids) { const v = cache.get(id)?.value; if (v) next.set(id, v); }
      setPolled(next);
    };
    void read();
    const timer = setInterval(() => { void read(); }, TTL_MS);
    return () => { cancelled = true; clearInterval(timer); };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [key, idToken]);

  const known = ctx?.call.call ?? null;
  const knownCount = ctx?.call.inCallCount ?? 0;
  return useMemo(() => {
    if (!known || knownCount <= 0) return polled;
    const next = new Map(polled);
    const value = { callId: known.callId, title: known.title, participantCount: knownCount };
    for (const id of known.documentIds.length ? known.documentIds : [known.documentId]) next.set(id, value);
    return next;
  }, [polled, known, knownCount]);
}
