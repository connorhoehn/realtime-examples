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
  updateMeta?: ((partial: { activeCallSessionId: string }) => void) | undefined;
  titleOf: (documentId: string) => string | undefined;
  enabled: boolean;
}

export interface DocumentCallPageFollow {
  /** The awareness id the page should follow (the call's follow target), or null. */
  userId: string | null;
  /** "Session flow" — the section they are in, for the follow bar. */
  location: string | undefined;
  stop: () => void;
}

export function useDocumentCallPage(input: UseDocumentCallPageInput): DocumentCallPageFollow {
  const ctx = useDocumentCallOptional();
  const reportPage = ctx?.reportPage;
  const { documentId, title, participants, sectionTitleOf, updateMeta, titleOf, enabled } = input;

  const awareness = useMemo<DocumentCallAwarenessParticipant[]>(() => participants
    .filter((p) => !!p.userId)
    .map((p) => ({
      userId: p.userId,
      displayName: p.displayName,
      color: p.color,
      documentId,
      currentSectionId: p.currentSectionId,
      currentSectionTitle: p.currentSectionId ? sectionTitleOf(p.currentSectionId) ?? null : null,
    })), [participants, documentId, sectionTitleOf]);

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
  return {
    userId: following?.userId ?? null,
    location: copy?.location,
    stop: () => follow?.(null),
  };
}
