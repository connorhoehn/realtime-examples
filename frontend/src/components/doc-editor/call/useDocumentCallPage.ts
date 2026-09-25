// frontend/src/components/doc-editor/call/useDocumentCallPage.ts
//
// The document page's half of the call: it reports what only the page knows
// (Y awareness with section titles, the meta writer, document titles) to the
// app-wide controller, and it reads back who the call has you following, so
// the page's own follow (scroll to their section, the follow bar) runs off the
// call's follow target.

import { useEffect, useMemo } from 'react';
import type { DocumentCallAwarenessParticipant } from '@connorhoehn/realtime-modules/client/video';
import type { Participant } from '../../../types/document';
import { useDocumentCallOptional } from './documentCallContext';
import { followBarCopy } from './documentCallModel';

export interface UseDocumentCallPageInput {
  documentId: string;
  title: string;
  participants: readonly Participant[];
  sectionTitleOf: (sectionId: string) => string | undefined;
  /** A canvas page's caret heading, by awareness client id (useCallLocation). */
  locationOf?: (clientId: string) => string | undefined;
  updateMeta?: ((partial: { activeCallSessionId: string }) => void) | undefined;
  titleOf: (documentId: string) => string | undefined;
  enabled: boolean;
}

export interface DocumentCallPageFollow {
  /** The page participant id (awareness) to follow — the call's follow target, or null when they are not on this page. */
  userId: string | null;
  /** "Session flow" — the section they are in, for the follow bar. */
  location: string | undefined;
  stop: () => void;
}

export function useDocumentCallPage(input: UseDocumentCallPageInput): DocumentCallPageFollow {
  const ctx = useDocumentCallOptional();
  const reportPage = ctx?.reportPage;
  const { documentId, title, participants, sectionTitleOf, locationOf, updateMeta, titleOf, enabled } = input;

  // Awareness carries the per-tab socket id; the call speaks stable person
  // ids (`dev-alice`). Resolve by name through the directory — the same
  // fallback the head byline uses (`participantById`).
  const directory = ctx?.directory;
  const stableIdOf = useMemo(() => {
    const byName = new Map((directory ?? []).map((d) => [d.displayName, d.userId]));
    const known = new Set((directory ?? []).map((d) => d.userId));
    return (p: Participant) => (known.has(p.userId) ? p.userId : byName.get(p.displayName) ?? p.userId);
  }, [directory]);

  const awareness = useMemo<DocumentCallAwarenessParticipant[]>(() => participants
    .filter((p) => !!p.userId)
    .map((p) => ({
      userId: stableIdOf(p),
      displayName: p.displayName,
      color: p.color,
      documentId,
      currentSectionId: p.currentSectionId,
      // A canvas page has one untitled section; its caret heading comes from callLocation. Empty means unknown.
      currentSectionTitle: (p.currentSectionId ? sectionTitleOf(p.currentSectionId) : undefined) || locationOf?.(p.clientId) || null,
    })), [participants, documentId, sectionTitleOf, locationOf, stableIdOf]);

  useEffect(() => {
    if (!reportPage || !enabled) return;
    reportPage({ documentId, title, awareness, ...(updateMeta ? { updateMeta } : {}), titleOf });
  }, [reportPage, enabled, documentId, title, awareness, updateMeta, titleOf]);
  useEffect(() => {
    if (!reportPage || !enabled) return;
    return () => reportPage(null);
  }, [reportPage, enabled]);

  const following = ctx?.call.following ?? null;
  const copy = ctx ? followBarCopy(following, ctx.call.participants) : null;
  const follow = ctx?.call.follow;
  // The page follows by ITS participant id; find the awareness entry for the call's target.
  const followedPageId = useMemo(() => {
    if (!following) return null;
    const p = participants.find((x) => stableIdOf(x) === following.userId);
    return p ? (p.userId || p.clientId) : null;
  }, [following, participants, stableIdOf]);
  return {
    userId: followedPageId,
    location: copy?.location,
    stop: () => follow?.(null),
  };
}
