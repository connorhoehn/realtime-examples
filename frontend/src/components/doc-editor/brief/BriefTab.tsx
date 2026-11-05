// frontend/src/components/doc-editor/brief/BriefTab.tsx
//
// The detail column's Brief tab and meta bar for a document that is a tracked
// work item (PLAN §1.5, WS-E): Outcome, Acceptance criteria, Dependencies &
// decisions and Planning notes, each a ui-components section, over the typed
// work fields `useDocumentWork` reads. The meta bar is the library's
// `WorkItemMetaBar` (status · points · owner · priority).
//
// Edits are optimistic in the hook and roll back on refusal. A viewer who may
// not edit sees every field read-only with the reason, from the same rule the
// platform enforces (document:edit — owner or editor).

import { useMemo } from 'react';
import { Banner, Stack } from '@connorhoehn/ui-components/shared';
import {
  ChecklistSection,
  CommentList,
  LinkedItemsSection,
  OutcomeSection,
  WorkItemMetaBar,
  type WorkPerson,
} from '@connorhoehn/ui-components/shared';
import type { UseDocumentWorkResult } from '@connorhoehn/realtime-modules/client';
import type { CommentThread } from '../../../types/document';
import type { DocumentInfo } from '../DocumentListPage';
import {
  WORK_PRIORITY_OPTIONS,
  WORK_STATUS_OPTIONS,
  isWorkPriority,
  isWorkStatus,
  planningNotesOf,
  searchPeople,
  useBriefSections,
} from './useBriefSections';

function fire(p: Promise<unknown> | undefined): void { p?.catch(() => undefined); }

// ---------------------------------------------------------------------------
// Meta bar
// ---------------------------------------------------------------------------

export interface WorkMetaBarProps {
  work: UseDocumentWorkResult;
  people: readonly WorkPerson[];
  readOnlyReason?: string;
}

/** `EditorShell.metaBar` for a tracked document. */
export function WorkMetaBar({ work, people, readOnlyReason }: WorkMetaBarProps) {
  const row = work.work;
  const canEdit = !readOnlyReason;
  const pending = work.pending > 0;
  const owner = useMemo<WorkPerson | null>(() => {
    if (!row?.ownerId) return null;
    return people.find((p) => p.id === row.ownerId) ?? { id: row.ownerId, name: row.ownerId };
  }, [row?.ownerId, people]);
  const conflictOn = (field: string) => !!work.conflict?.fields.includes(field);
  return (
    <WorkItemMetaBar
      appearance="boxed"
      data-testid="document-work-meta-bar"
      status={{
        value: row?.status ?? null,
        options: WORK_STATUS_OPTIONS,
        ...(canEdit ? { onChange: (v: string) => { if (isWorkStatus(v)) fire(work.update({ set: { status: v } })); } } : { readOnlyReason: readOnlyReason! }),
        pending: pending || conflictOn('status'),
      }}
      points={{
        value: row?.points ?? null,
        max: 100,
        ...(canEdit ? { onChange: (v: number | null) => fire(work.update({ set: { points: v == null ? null : Math.max(0, Math.min(100, Math.round(v))) } })) } : { readOnlyReason: readOnlyReason! }),
        pending,
      }}
      owner={{
        value: owner,
        ...(canEdit ? {
          onSearchPeople: (q: string) => searchPeople(people, q),
          onChange: (p: WorkPerson | null) => fire(work.update({ set: { ownerId: p ? p.id : null } })),
        } : { readOnlyReason: readOnlyReason! }),
        pending,
      }}
      priority={{
        value: row?.priority ?? null,
        options: WORK_PRIORITY_OPTIONS,
        ...(canEdit ? { onChange: (v: string) => { if (isWorkPriority(v)) fire(work.update({ set: { priority: v } })); } } : { readOnlyReason: readOnlyReason! }),
        pending,
      }}
    />
  );
}

// ---------------------------------------------------------------------------
// The tab
// ---------------------------------------------------------------------------

export interface BriefTabProps {
  documentId: string;
  work: UseDocumentWorkResult;
  documents: readonly DocumentInfo[];
  comments: Record<string, readonly CommentThread[]>;
  /** The people directory — names planning notes the way the meta bar names the owner. */
  people?: readonly WorkPerson[];
  readOnlyReason?: string;
  apiBaseUrl: string;
  idToken: string | null;
  onOpenDocument: (documentId: string, type?: string) => void;
  /** "View all" under Planning notes — the Discussion tab. */
  onViewDiscussion: () => void;
}

export function BriefTab({ documentId, work, documents, comments, people, readOnlyReason, apiBaseUrl, idToken, onOpenDocument, onViewDiscussion }: BriefTabProps) {
  const sections = useBriefSections({
    documentId, work, documents, apiBaseUrl, idToken, onOpenDocument,
    ...(readOnlyReason ? { readOnlyReason } : {}),
  });
  const notes = useMemo(() => planningNotesOf(comments, 3, people ?? []), [comments, people]);
  return (
    <Stack gap="md" className="w-full max-w-3xl px-5 pb-4 pt-3" data-testid="document-brief-tab">
      {work.conflict && (
        <Banner variant="warning" onDismiss={work.clearConflict} data-testid="document-brief-conflict">
          {work.conflict.message || 'Someone else changed this item. It now shows their version.'}
        </Banner>
      )}
      {work.error && !work.conflict && (
        <Banner variant="error" data-testid="document-brief-error">{work.error}</Banner>
      )}
      <OutcomeSection first data-testid="document-brief-outcome" {...sections.outcome} placeholder="What is true when this is done?" />
      <ChecklistSection
        title="Acceptance criteria"
        data-testid="document-brief-criteria"
        emptyLabel="No acceptance criteria yet"
        addPlaceholder="Add a criterion"
        {...sections.checklist}
      />
      <LinkedItemsSection
        title="Dependencies & decisions"
        data-testid="document-brief-links"
        emptyLabel="Nothing linked yet"
        {...sections.links}
      />
      <CommentList
        title="Planning notes"
        data-testid="document-brief-notes"
        comments={notes.items}
        total={notes.total}
        onViewAll={onViewDiscussion}
        emptyLabel="No open comments"
      />
    </Stack>
  );
}

export default BriefTab;
