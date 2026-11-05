// frontend/src/components/doc-editor/brief/useBriefSections.ts
//
// The Brief tab's data: the typed work fields of a document (platform-api
// `document-work`, read and written through realtime-modules' `useDocumentWork`)
// mapped onto the library's section props — Outcome, Acceptance criteria,
// Dependencies & decisions — plus the meta bar (status, points, owner,
// priority) and the newest unresolved comment threads as planning notes.
//
// Nothing here is stored in the page or the Y.Doc: the criteria are a typed,
// server-readable list so a pipeline can read them (PLAN §1.5). The mappings
// are pure and exported for tests; the hooks only wire them to live data.

import { useCallback, useMemo } from 'react';
import type {
  ChecklistItem,
  CommentListItem,
  LinkableDocument,
  LinkedItem,
  WorkMetaOption,
  WorkPerson,
} from '@connorhoehn/ui-components/shared';
import type { FileKind, StatusPillTone } from '@connorhoehn/ui-components/shared';
import {
  newWorkItemId,
  orderedCriteria,
  rankAfter,
  useLinkedDocumentWork,
  type DocumentWork,
  type PipelineRunTransport,
  type UseDocumentWorkResult,
  type WorkLinkRelation,
  type WorkPriority,
  type WorkStatus,
} from '@connorhoehn/realtime-modules/client';
import { useWebSocketContextOptional } from '../../../contexts/WebSocketContext';
import type { CommentThread } from '../../../types/document';
import type { DocumentInfo } from '../DocumentListPage';

// ---------------------------------------------------------------------------
// The app socket as the documents hooks' transport
// ---------------------------------------------------------------------------

/**
 * The app's gateway socket in the `{send, onMessage}` shape the realtime-modules
 * documents hooks take. `null` (not `undefined`) without a socket, so the hook
 * does not reach for a GatewaySocketProvider this app does not mount.
 */
export function useDocumentsTransport(): PipelineRunTransport | null {
  const socket = useWebSocketContextOptional();
  return useMemo<PipelineRunTransport | null>(
    () => (socket ? { send: socket.sendMessage as PipelineRunTransport['send'], onMessage: socket.onMessage as PipelineRunTransport['onMessage'] } : null),
    [socket],
  );
}

/**
 * The socket's session epoch, to pass with `useDocumentsTransport()` to a hook
 * that subscribes on mount (0 = no session yet; the hook waits for it).
 */
export function useDocumentsSessionEpoch(): number | undefined {
  return useWebSocketContextOptional()?.ws.sessionEpoch;
}

// ---------------------------------------------------------------------------
// Meta bar options
// ---------------------------------------------------------------------------

/** Work status, in the Work column's words. Absent is "No status" (the bar's empty state). */
export const WORK_STATUS_OPTIONS: WorkMetaOption[] = [
  { value: 'next', label: 'Next up', tone: 'info' },
  { value: 'in_progress', label: 'In progress', tone: 'accent' },
  { value: 'in_review', label: 'In review', tone: 'warning' },
  { value: 'done', label: 'Done', tone: 'success' },
];

export const WORK_PRIORITY_OPTIONS: WorkMetaOption[] = [
  { value: 'urgent', label: 'Urgent', tone: 'danger' },
  { value: 'high', label: 'High', tone: 'danger' },
  { value: 'medium', label: 'Medium', tone: 'warning' },
  { value: 'low', label: 'Low', tone: 'neutral' },
];

const STATUS_VALUES = new Set(WORK_STATUS_OPTIONS.map((o) => o.value));
const PRIORITY_VALUES = new Set(WORK_PRIORITY_OPTIONS.map((o) => o.value));

export function isWorkStatus(value: string): value is WorkStatus { return STATUS_VALUES.has(value); }
export function isWorkPriority(value: string): value is WorkPriority { return PRIORITY_VALUES.has(value); }

// ---------------------------------------------------------------------------
// Pure mappings
// ---------------------------------------------------------------------------

/** The criteria in rank order, as checklist rows. */
export function checklistItemsOf(work: Pick<DocumentWork, 'criteria'> | null | undefined): ChecklistItem[] {
  if (!work) return [];
  return orderedCriteria(work).map((c) => ({ id: c.id, text: c.text, done: c.done }));
}

/**
 * A linked document's chip: its lifecycle "Approved" when the platform filled
 * `done` from an approved lifecycle, else its work status. Read from the
 * linked document's own row at request time, never copied into the link.
 */
export function linkStatusOf(work: (Pick<DocumentWork, 'status'> & { backfilled?: readonly string[] }) | null | undefined, type?: string | null): { label: string; tone: StatusPillTone } | null {
  if (!work?.status) return null;
  // A decision that is done has been approved (the Work mockup's ADR row).
  const fromLifecycle = (Array.isArray(work.backfilled) && work.backfilled.includes('status')) || type === 'decision';
  switch (work.status) {
    case 'done': return { label: fromLifecycle ? 'Approved' : 'Completed', tone: 'success' };
    case 'in_review': return { label: 'In review', tone: 'warning' };
    case 'in_progress': return { label: 'In progress', tone: 'info' };
    case 'next': return { label: 'Next up', tone: 'neutral' };
    default: return null;
  }
}

/** A linked item the viewer may not read: no title, no status, no link. */
export const RESTRICTED_LINK_TITLE = 'Restricted item';

export const LINK_RELATION_LABEL: Record<WorkLinkRelation, string> = {
  'depends-on': 'Depends on',
  'decided-by': 'Decided by',
};

/** The file kind the explorer would draw for a listed record. */
export function linkKindOf(doc: { type?: string | undefined } | undefined): FileKind {
  const type = (doc?.type ?? '').toLowerCase();
  if (type === 'presentation') return 'presentation';
  if (type === 'diagram') return 'diagram';
  return 'page';
}

/**
 * The newest unresolved top-level threads, newest first. A reply is part of
 * its thread, so only the thread's opening comment is listed.
 */
export function planningNotesOf(comments: Record<string, readonly CommentThread[]>, max = 3, people: readonly WorkPerson[] = []): { items: CommentListItem[]; total: number } {
  // The comment row carries the poster's display name as their login sent it
  // (often an email); the people directory has the name the rest of the page
  // uses, so prefer it.
  const nameOf = (t: CommentThread) => people.find((p) => p.id === t.userId)?.name || t.displayName || 'Someone';
  const avatarOf = (t: CommentThread) => people.find((p) => p.id === t.userId)?.avatarUrl;
  const open = Object.values(comments)
    .flat()
    .filter((t) => !t.resolved && !t.parentCommentId);
  const sorted = open.slice().sort((a, b) => Date.parse(b.timestamp) - Date.parse(a.timestamp));
  return {
    total: open.length,
    // The newest `max`, read top to bottom in the order they were written.
    items: sorted.slice(0, max).reverse().map((t) => ({
      id: t.id,
      author: { id: t.userId, name: nameOf(t), ...(avatarOf(t) ? { avatarUrl: avatarOf(t)! } : {}) },
      createdAt: t.timestamp,
      text: t.text,
    })),
  };
}

/** Case-insensitive search over the documents list, for the "Add link" picker. */
export function searchLinkableDocuments(documents: readonly DocumentInfo[], query: string, exclude: ReadonlySet<string>): LinkableDocument[] {
  const q = query.trim().toLowerCase();
  return documents
    .filter((d) => !exclude.has(d.id) && (!q || (d.title || '').toLowerCase().includes(q)))
    .slice(0, 12)
    .map((d) => ({ id: d.id, title: d.title || 'Untitled', kind: linkKindOf(d) }));
}

/** People search over the directory the app already holds. */
export function searchPeople(people: readonly WorkPerson[], query: string): WorkPerson[] {
  const q = query.trim().toLowerCase();
  return people.filter((p) => !q || p.name.toLowerCase().includes(q)).slice(0, 12);
}

// ---------------------------------------------------------------------------
// The hook
// ---------------------------------------------------------------------------

export interface BriefSectionsInput {
  documentId: string;
  work: UseDocumentWorkResult | null;
  documents: readonly DocumentInfo[];
  /** Why the viewer cannot change the work fields; absent when they can. */
  readOnlyReason?: string;
  apiBaseUrl: string;
  idToken: string | null;
  onOpenDocument: (documentId: string, type?: string) => void;
}

export interface BriefSections {
  outcome: { value: string | null; onChange?: (v: string) => void; readOnlyReason?: string; pending: boolean };
  checklist: {
    items: ChecklistItem[];
    onToggle?: (id: string, done: boolean) => void;
    onAdd?: (text: string) => void;
    onEdit?: (id: string, text: string) => void;
    onRemove?: (id: string) => void;
    readOnlyReason?: string;
  };
  links: {
    items: LinkedItem[];
    onSearchDocuments?: (q: string) => LinkableDocument[];
    onAdd?: (doc: LinkableDocument, relation: string) => void;
  };
}

/** Swallows the rejection an optimistic update already rolled back; the hook's `conflict`/`error` says why. */
function fire(p: Promise<unknown>): void { p.catch(() => undefined); }

export function useBriefSections({ documentId, work, documents, readOnlyReason, apiBaseUrl, idToken, onOpenDocument }: BriefSectionsInput): BriefSections {
  const row = work?.work ?? null;
  const update = work?.update;
  const canEdit = !!update && !readOnlyReason;

  // The linked documents' own rows, for the chips: each read behind the
  // viewer's own token and kept live on its `doc-work:<id>` channel, so a
  // status change on a linked item reaches this Brief (NFR #137). A linked
  // item the viewer may not read is `restricted`: never subscribed, and drawn
  // as a neutral "Restricted item" — the org-wide list may still carry its
  // title, so the list is not what decides.
  const transport = useDocumentsTransport();
  const linkIds = useMemo(() => Object.values(row?.links ?? {}).map((l) => l.documentId), [row?.links]);
  const { work: linkedWork, restricted } = useLinkedDocumentWork(linkIds, { apiBaseUrl, idToken, transport });

  const byId = useMemo(() => new Map(documents.map((d) => [d.id, d])), [documents]);

  const items = checklistItemsOf(row);
  const lastRank = row ? orderedCriteria(row).at(-1)?.rank : undefined;

  const onToggle = useCallback((id: string, done: boolean) => { if (update) fire(update({ criteria: [{ op: 'check', id, done }] })); }, [update]);
  const onAdd = useCallback((text: string) => {
    const t = text.trim();
    if (update && t) fire(update({ criteria: [{ op: 'add', id: newWorkItemId(), text: t, rank: rankAfter(lastRank) }] }));
  }, [update, lastRank]);
  const onEdit = useCallback((id: string, text: string) => { if (update && text.trim()) fire(update({ criteria: [{ op: 'edit', id, text: text.trim() }] })); }, [update]);
  const onRemove = useCallback((id: string) => { if (update) fire(update({ criteria: [{ op: 'remove', id }] })); }, [update]);
  const onOutcome = useCallback((v: string) => { if (update) fire(update({ set: { outcome: v.trim() ? v.slice(0, 2000) : null } })); }, [update]);

  const linkedItems: LinkedItem[] = Object.entries(row?.links ?? {}).map(([linkId, link]) => {
    const doc = byId.get(link.documentId);
    const remove = canEdit ? { onRemove: () => fire(update!({ links: [{ op: 'remove', id: linkId }] })) } : {};
    const relation = LINK_RELATION_LABEL[link.relation] ?? link.relation;
    if (!doc || restricted.has(link.documentId)) return { id: linkId, title: RESTRICTED_LINK_TITLE, relation, status: null, ...remove };
    return {
      id: linkId,
      title: doc.title || 'Untitled',
      kind: linkKindOf(doc),
      relation,
      status: linkStatusOf(linkedWork[link.documentId] as (DocumentWork & { backfilled?: string[] }) | undefined, doc.type),
      onOpen: () => onOpenDocument(doc.id, doc.type),
      ...remove,
    };
  });
  const linkedDocIds = useMemo(() => new Set([documentId, ...Object.values(row?.links ?? {}).map((l) => l.documentId)]), [documentId, row?.links]);

  return {
    outcome: {
      value: row?.outcome ?? null,
      ...(canEdit ? { onChange: onOutcome } : {}),
      ...(readOnlyReason ? { readOnlyReason } : {}),
      pending: (work?.pending ?? 0) > 0,
    },
    checklist: {
      items,
      ...(canEdit ? { onToggle, onAdd, onEdit, onRemove } : {}),
      ...(readOnlyReason ? { readOnlyReason } : {}),
    },
    links: {
      items: linkedItems,
      ...(canEdit ? {
        onSearchDocuments: (q: string) => searchLinkableDocuments(documents, q, linkedDocIds),
        onAdd: (doc: LinkableDocument, relation: string) => fire(update!({
          links: [{ op: 'add', id: newWorkItemId(), documentId: doc.id, relation: relation === 'decided-by' ? 'decided-by' : 'depends-on' }],
        })),
      } : {}),
    },
  };
}
