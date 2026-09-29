// frontend/src/hooks/useDocumentAvailability.ts
//
// Whether a document someone points at can still be opened.
//
// A message keeps its document chip forever; the document does not. A probe
// document deleted days later still had a live card in the DM, and opening it
// mounted the editor on an id nothing answers for — an empty pane with no word
// of why. This is the one place that asks, once per document, and says which
// of three things is true: it opens, it is gone, or it is not yours to read.
//
// The signals, in order of authority:
//   1. platform-api's read of the document (`GET /api/documents/:id/lifecycle`,
//      behind `requireDocumentRead`). 401/403 → forbidden. 404 → the server
//      will not show it — but platform-api answers 404 for BOTH "no such
//      document" and "exists, not shared with you" (a stranger learns nothing),
//      so a 404 alone cannot tell the two apart.
//   2. the gateway's broadcast documents list, which lists every document in
//      the org. A 404 on a document the list still carries means it exists and
//      the reader may not read it (forbidden); a 404 on one the list does not
//      carry means it is gone. A 404 on a listed document the READER created is
//      a document so new platform-api has no row for it yet — it opens.
//
// One request per document id per session (cached across every card and the
// pane); a failed request (offline, 5xx) is not cached and does not block —
// the editor opens as it always did.

import { useEffect, useMemo, useState } from 'react';
import type { DocumentUnavailableReason } from '@connorhoehn/ui-components/social';
import { PLATFORM_API_URL } from '../utils/platformApi';
import { useDocumentsDomainOptional } from '../providers/DocumentsDomainProvider';

/** What platform-api said about one document. */
export type DocumentProbe = 'ok' | 'not-found' | 'forbidden' | 'unknown';

/** What the reader gets. `checking`: unknown to the list and not yet asked. */
export type DocumentAvailability = 'available' | 'checking' | DocumentUnavailableReason;

const probes = new Map<string, Promise<DocumentProbe>>();

/** Test seam: forget every cached answer. */
export function resetDocumentProbes(): void {
  probes.clear();
}

/** Ask platform-api once whether `userId` may read `documentId`. Cached per (user, document). */
export function probeDocument(documentId: string, userId: string, idToken: string): Promise<DocumentProbe> {
  const key = `${userId}|${documentId}`;
  const hit = probes.get(key);
  if (hit) return hit;
  const ask = fetch(`${PLATFORM_API_URL}/api/documents/${encodeURIComponent(documentId)}/lifecycle`, {
    headers: { Authorization: `Bearer ${idToken}` },
  }).then(
    (res): DocumentProbe => {
      if (res.ok) return 'ok';
      if (res.status === 404) return 'not-found';
      if (res.status === 401 || res.status === 403) return 'forbidden';
      return 'unknown';
    },
    (): DocumentProbe => 'unknown',
  );
  probes.set(key, ask);
  // A blip is not an answer: the next open asks again.
  void ask.then((probe) => { if (probe === 'unknown') probes.delete(key); });
  return ask;
}

/** The listed copy of a document, as far as this decision needs it. */
export interface ListedDocument { createdBy?: string }

/** Combine platform-api's answer with the broadcast list. See the header. */
export function resolveDocumentAvailability(
  probe: DocumentProbe | undefined,
  listed: ListedDocument | undefined,
  me: string,
): DocumentAvailability {
  if (probe === undefined) return listed ? 'available' : 'checking';
  if (probe === 'ok' || probe === 'unknown') return 'available';
  if (probe === 'forbidden') return 'forbidden';
  if (!listed) return 'gone';
  return listed.createdBy && listed.createdBy === me ? 'available' : 'forbidden';
}

/** Who is asking. Without a token there is nobody to ask as, and nothing is asked. */
export interface DocumentReader { userId: string; idToken?: string | null }

function useProbes(ids: readonly string[], reader: DocumentReader): { probes: Record<string, DocumentProbe>; me: string; listed: (id: string) => ListedDocument | undefined; asking: boolean } {
  const me = reader.userId;
  const idToken = reader.idToken ?? null;
  const documents = useDocumentsDomainOptional()?.documents;
  const trashed = useDocumentsDomainOptional()?.trashedDocuments;
  const listed = useMemo(() => {
    const byId = new Map<string, ListedDocument>();
    for (const d of trashed ?? []) byId.set(d.id, d);
    for (const d of documents ?? []) byId.set(d.id, d);
    return (id: string) => byId.get(id);
  }, [documents, trashed]);
  const [answers, setAnswers] = useState<Record<string, DocumentProbe>>({});
  const key = ids.join('\n');
  // Without a token there is nobody to ask as; the editor keeps its old behaviour.
  const asking = !!idToken && !!me;

  useEffect(() => {
    if (!idToken || !me) return;
    let live = true;
    for (const id of key ? key.split('\n') : []) {
      void probeDocument(id, me, idToken).then((probe) => {
        if (!live) return;
        setAnswers((prev) => (prev[id] === probe ? prev : { ...prev, [id]: probe }));
      });
    }
    return () => { live = false; };
  }, [key, me, idToken]);

  return { probes: answers, me, listed, asking };
}

/** One document — the side pane. */
export function useDocumentAvailability(documentId: string, reader: DocumentReader): DocumentAvailability {
  const ids = useMemo(() => [documentId], [documentId]);
  const { probes: answers, me, listed, asking } = useProbes(ids, reader);
  if (!asking) return 'available';
  return resolveDocumentAvailability(answers[documentId], listed(documentId), me);
}

/**
 * Many documents — the cards and chips in a transcript. Returns the reason a
 * document cannot be opened, or `undefined` while it can (or is still being
 * asked about: a card is not greyed out on a guess). A document the reader
 * created and the list still carries is never asked about.
 */
export function useDocumentsUnavailable(documentIds: readonly string[], reader: DocumentReader): (documentId: string) => DocumentUnavailableReason | undefined {
  const me = reader.userId;
  const documents = useDocumentsDomainOptional()?.documents;
  const toAsk = useMemo(() => {
    const mine = new Set((documents ?? []).filter((d) => d.createdBy && d.createdBy === me).map((d) => d.id));
    return [...new Set(documentIds)].filter((id) => id && !mine.has(id)).sort();
  }, [documentIds, documents, me]);
  const { probes: answers, listed, asking } = useProbes(toAsk, reader);
  return useMemo(() => (id: string) => {
    if (!asking) return undefined;
    const state = resolveDocumentAvailability(answers[id], listed(id), me);
    return state === 'gone' || state === 'forbidden' ? state : undefined;
  }, [answers, listed, me, asking]);
}
