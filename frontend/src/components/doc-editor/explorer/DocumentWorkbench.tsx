// frontend/src/components/doc-editor/explorer/DocumentWorkbench.tsx
//
// The library `Workbench`, bound to the file that is open: the agent task
// working on it, and Comments / Activity / Details. It lives in the explorer's
// `ContextColumn` (REVIEW.md §3.6), so it stays put when the pane swaps from a
// page to a deck — only what it says changes.
//
// ## Where each part comes from (all live, none polled)
//
//   task       (none while a run-draft run is live — the Run draft pane
//              shows that one) a page's own report through the binding's `reportTask` (WS4),
//              else — for a deck — `useDeckReviseStatus`, the
//              `pipeline:run:deck-revise:<id>` frames the platform publishes on
//              the Redis relay while ANY tab revises this deck. Phase only: the
//              run reports no percentage, so none is drawn. No task → no card.
//   Comments   pages: `useDocumentComments` (REST snapshot, then the gateway's
//              `doc:comment_*` frames), with Reply and Resolve wired to the same
//              calls the gutter uses. Decks have no comment store yet (§3.8):
//              an empty state says so rather than an input that goes nowhere.
//   Activity   the app's one `activity:broadcast` subscription (useActivityBus,
//              already open for the whole app), filtered to this document.
//   Details    the documents list (the gateway's `crdt` list + its
//              `documentMetaUpdated` broadcasts) plus, for a deck, ONE
//              `GET /revisions` for the selected deck — revisions, slide
//              count, what the newest revision was built from.

import { useMemo } from 'react';
import { useNavigate } from 'react-router';
import {
  ActivityFeed,
  Button,
  Chip,
  DetailSection,
  EmptyState,
  FILE_KIND_LABELS,
  Inline,
  InlinePlaceholder,
  MetaLine,
  Stack,
  type AgentTaskStatus,
  NoAccessState,
} from '@connorhoehn/ui-components/shared';
import { AgentTaskCard, Workbench, type WorkbenchTab } from '@connorhoehn/ui-components/shared';
import { CommentThreadNode } from '@connorhoehn/ui-components/doc-editor';
import {
  useDeckReviseStatus,
  deckRevisePhaseLabel,
  type DeckReviseActivity,
} from '@connorhoehn/realtime-modules/client';
import { useWebSocketContext } from '../../../contexts/WebSocketContext';
import { useDocumentComments } from '../../../hooks/useDocumentComments';
import type { ActivityEvent } from '../../../hooks/useActivityBus';
import type { CommentThread } from '../../../types/document';
import { usePresentationDocument } from '../presentationDocument';
import { useCarryDevIdentity } from '../../../utils/devIdentityLink';
import type { DocumentInfo } from '../DocumentListPage';
import {
  fileKindOf,
  folderLabelOf,
  useWorkbenchState,
  type StoredDocumentTask,
  type WorkbenchStore,
  type WorkbenchTabId,
} from '../editorShellBinding';
import { activityForDocument } from './activityForDocument';
import { useRunDraftLiveRun } from './RunDraftPane';

export interface DocumentWorkbenchProps {
  documentId: string;
  /** The `?type=` the URL carries — the only kind a document outside the list has. */
  documentType?: string;
  documents: readonly DocumentInfo[];
  activityEvents: readonly ActivityEvent[];
  idToken: string | null;
  store: WorkbenchStore;
  /** Folds the column. */
  onClose?: () => void;
}

function relative(ms: number): string {
  const d = Date.now() - ms;
  if (!Number.isFinite(d) || d < 0) return 'just now';
  const m = Math.floor(d / 60_000);
  if (m < 1) return 'just now';
  if (m < 60) return `${m}m ago`;
  const h = Math.floor(m / 60);
  if (h < 24) return `${h}h ago`;
  return `${Math.floor(h / 24)}d ago`;
}

function day(iso: string | undefined): string | null {
  if (!iso) return null;
  const t = Date.parse(iso);
  return Number.isFinite(t) ? new Date(t).toLocaleDateString(undefined, { month: 'short', day: 'numeric', year: 'numeric' }) : null;
}

/** How long a finished deck revise stays on the card. */
const SETTLED_TASK_MS = 5 * 60_000;

const TARGET_LABEL: Record<string, string> = {
  title: 'title', eyebrow: 'eyebrow', subtitle: 'subtitle', bullets: 'bullets', columns: 'columns',
  chart: 'chart', quote: 'quote', image: 'image', notes: 'speaker notes',
};

/** A deck revise as the card shows it. Exported for tests. */
export function taskFromDeckRevise(activity: DeckReviseActivity | undefined, now = Date.now()): StoredDocumentTask | null {
  if (!activity) return null;
  const settled = activity.phase === 'completed' || activity.phase === 'failed' || !!activity.stale;
  if (settled && now - activity.updatedAt > SETTLED_TASK_MS) return null;
  const part = activity.target ? TARGET_LABEL[activity.target.field] ?? activity.target.field : null;
  const title = activity.scope === 'slide'
    ? (part ? `Revise the ${part} of a slide` : 'Revise a slide')
    : (part ? `Revise the deck ${part}` : 'Revise the deck');
  const status: AgentTaskStatus = activity.phase === 'completed' ? 'done'
    : activity.phase === 'failed' ? 'failed'
      : activity.stale ? 'stopped'
        : 'running';
  return {
    title,
    status,
    phase: activity.stale ? 'No word from the agent for a minute' : (activity.label || deckRevisePhaseLabel(activity.phase)),
    startedAt: activity.startedAt,
    ...(activity.phase === 'failed' && activity.reason ? { description: activity.reason } : {}),
    ...(activity.phase === 'completed' && activity.changedSlideIds
      ? { description: `${activity.changedSlideIds.length} slide${activity.changedSlideIds.length === 1 ? '' : 's'} changed. Save to keep it.` }
      : {}),
    canStop: false,
  };
}

function PageComments({ documentId, idToken }: { documentId: string; idToken: string | null }) {
  const ws = useWebSocketContext();
  const { comments, addComment, resolveThread, unresolveThread, loading } = useDocumentComments({
    documentId,
    idToken,
    sendMessage: ws.sendMessage,
    onMessage: ws.onMessage,
    connectionState: ws.connectionState,
  });
  // Every thread with the section it lives in — Reply and Resolve need it.
  const threads = useMemo(() => {
    const all: Array<{ sectionId: string; thread: CommentThread }> = [];
    for (const [sectionId, list] of Object.entries(comments)) for (const thread of list) all.push({ sectionId, thread });
    // Open threads first, newest first within each.
    return all.sort((a, b) => Number(!!a.thread.resolved) - Number(!!b.thread.resolved) || b.thread.timestamp.localeCompare(a.thread.timestamp));
  }, [comments]);

  if (loading && threads.length === 0) return <InlinePlaceholder>Loading comments…</InlinePlaceholder>;
  if (threads.length === 0) {
    return <EmptyState title="No comments yet" body="Select text on the page and comment on it; threads show up here." />;
  }
  return (
    <Stack gap="sm" data-testid="workbench-comments">
      {threads.map(({ sectionId, thread }) => (
        <CommentThreadNode
          key={thread.id}
          comment={thread}
          depth={0}
          mentionUsers={[]}
          onReply={(parentId, text) => { void addComment(sectionId, text, parentId); }}
          onResolveThread={(id) => { void resolveThread(sectionId, id); }}
          onUnresolveThread={(id) => { void unresolveThread(sectionId, id); }}
        />
      ))}
    </Stack>
  );
}

function DeckDetails({ doc, documentId, idToken }: { doc: DocumentInfo | undefined; documentId: string; idToken: string | null }) {
  const deck = usePresentationDocument({ documentId, idToken });
  const newest = deck.revisions[deck.revisions.length - 1];
  if (deck.state === 'loading') return <InlinePlaceholder>Reading revisions…</InlinePlaceholder>;
  if (deck.state === 'no-access') return <NoAccessState resource="this presentation" ownerName={doc?.createdByName ?? null} size="sm" testId="workbench-details-no-access" />;
  if (deck.state === 'error') return <InlinePlaceholder>{`Revisions could not be read: ${deck.error ?? 'unknown error'}`}</InlinePlaceholder>;
  return (
    <>
      <DetailSection title="Revisions" data-testid="workbench-details-revisions">
        <MetaLine
          size="sm"
          tone="secondary"
          items={[
            `${deck.total} revision${deck.total === 1 ? '' : 's'}`,
            newest ? `newest ${newest.label}` : null,
            newest ? `${newest.slideCount} slide${newest.slideCount === 1 ? '' : 's'}` : null,
            newest ? day(newest.createdAt) : null,
          ]}
        />
      </DetailSection>
      {newest?.sources && newest.sources.length > 0 && (
        <DetailSection title="Built from" hint={newest.label} data-testid="workbench-details-sources">
          <Inline gap="xs" wrap>
            {newest.sources.map((source) => (
              <Chip key={source.documentId} size="xs" tone="neutral">{source.title}</Chip>
            ))}
          </Inline>
        </DetailSection>
      )}
      {!doc && <InlinePlaceholder>Shared with you — not in your documents list.</InlinePlaceholder>}
    </>
  );
}

export function DocumentWorkbench({ documentId, documentType, documents, activityEvents, idToken, store, onClose }: DocumentWorkbenchProps) {
  const navigate = useNavigate();
  const withIdentity = useCarryDevIdentity();
  const { tab, tasks, kinds, openComments } = useWorkbenchState(store);
  const openThreads = openComments[documentId] ?? 0;
  const doc = documents.find((d) => d.id === documentId);
  const reportedKind = kinds[documentId];
  const kind = reportedKind?.kind ?? fileKindOf(doc?.type ?? documentType);
  const kindLabel = reportedKind?.label ?? FILE_KIND_LABELS[kind];
  const isDeck = kind === 'presentation';

  // A deck's revise progress arrives on its own channel whichever tab (or
  // person) asked; a page has no run source of its own yet.
  const revise = useDeckReviseStatus(isDeck ? documentId : null);
  const reported = tasks[documentId];
  // A run dispatched from this document's run draft is shown, live, in the
  // Run draft pane (with Stop and Open run). While it runs, that is the one
  // task card: the workbench does not draw a second.
  const draftRun = useRunDraftLiveRun(documentId);
  const task = draftRun ? null : (reported ?? taskFromDeckRevise(revise.active[0] ?? revise.latest));

  const titles = useMemo(
    () => Object.fromEntries(documents.map((d) => [d.id, d.title])) as Record<string, string>,
    [documents],
  );
  const feed = useMemo(() => activityForDocument(activityEvents, documentId, titles), [activityEvents, documentId, titles]);
  const parent = doc?.parentId ? documents.find((d) => d.id === doc.parentId) : undefined;
  const owner = doc?.createdByName?.trim() || doc?.createdBy;

  const tabs: WorkbenchTab[] = [
    {
      id: 'comments',
      label: 'Comments',
      ...(openThreads > 0 ? { count: openThreads } : {}),
      content: isDeck
        ? <EmptyState title="No comments on presentations yet" body="Decks have no comment store in this pass; comment on the page a deck was built from." />
        : <PageComments documentId={documentId} idToken={idToken} />,
    },
    {
      id: 'activity',
      label: 'Activity',
      content: feed.length > 0
        ? <ActivityFeed items={feed} visibleCount={10} rotateMs={0} />
        : <EmptyState title="Nothing yet" body="Edits, comments and decisions on this file appear here as they happen." />,
    },
    {
      id: 'details',
      label: 'Details',
      content: (
        <Stack gap="none" data-testid="workbench-details">
          <DetailSection title="File" first>
            <MetaLine size="sm" tone="secondary" items={[kindLabel, !isDeck && folderLabelOf(doc) ? `Type: ${folderLabelOf(doc)}` : null, doc?.status]} />
          </DetailSection>
          {doc && (
            <DetailSection title="Owner">
              <MetaLine size="sm" tone="secondary" items={[owner, day(doc.createdAt) ? `created ${day(doc.createdAt)}` : null]} />
            </DetailSection>
          )}
          {doc && (
            <DetailSection title="Updated">
              <MetaLine size="sm" tone="secondary" items={[relative(Date.parse(doc.updatedAt))]} />
            </DetailSection>
          )}
          {parent && (
            <DetailSection title="Lives under">
              <MetaLine size="sm" tone="secondary" items={[parent.title || 'Untitled']} />
            </DetailSection>
          )}
          {isDeck && <DeckDetails doc={doc} documentId={documentId} idToken={idToken} />}
        </Stack>
      ),
    },
  ];

  const taskCard = task ? (
    <AgentTaskCard
      title={task.title}
      status={task.status}
      {...(task.phase ? { phase: task.phase } : {})}
      {...(task.percent !== undefined ? { percent: task.percent } : {})}
      {...(task.startedAt ? { startedLabel: `Started ${relative(task.startedAt)}` } : {})}
      {...(task.description ? { description: task.description } : {})}
      {...(task.canStop || task.runHref
        ? {
            actions: (
              <>
                {task.runHref && <Button size="sm" variant="secondary" onClick={() => navigate(withIdentity(task.runHref!))}>Open run</Button>}
                {task.canStop && <Button size="sm" variant="ghost" onClick={() => store.stop(documentId)}>Stop</Button>}
              </>
            ),
          }
        : {})}
      data-testid="workbench-task-card"
    />
  ) : undefined;

  return (
    <Workbench
      title={doc?.title || 'Untitled'}
      subtitle={`${kindLabel}${doc ? ` · updated ${relative(Date.parse(doc.updatedAt))}` : ''}`}
      kind={kind}
      {...(taskCard ? { task: taskCard } : {})}
      tabs={tabs}
      activeTab={tab}
      onTabChange={(id) => store.setTab(id as WorkbenchTabId)}
      {...(onClose ? { onClose } : {})}
      label="File workbench"
      data-testid="document-workbench"
    />
  );
}

export default DocumentWorkbench;
