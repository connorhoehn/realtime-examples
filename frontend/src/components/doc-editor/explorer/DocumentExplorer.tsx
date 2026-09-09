// frontend/src/components/doc-editor/explorer/DocumentExplorer.tsx
//
// The document explorer: the frame every document route now lives inside.
//
// The shape is the one agentcore's `KnowledgeExplorer` and the assessment
// accelerator's `DocumentsExplorer` converged on independently — a left rail
// (a tree of the documents plus a "Views" block whose rows carry counts), a
// main pane, and a right-hand activity aside — because it is the shape a
// person managing a hundred documents actually needs: the tree stays put
// while the pane changes. Before this, `/documents` was a table and opening a
// document replaced the whole screen with the editor; getting to the next
// document meant Back, find, click. Now the rail is the way between them.
//
// ## What is deliberately NOT here
//
// The pane is an `<Outlet>`. The list, the inbox and the editor are the same
// route components they were, unchanged; this file owns the frame around
// them and nothing inside them. It forwards the parent outlet context on
// (`AppChromeContext` — the video dock, the sidebar) because a nested layout
// route's Outlet would otherwise shadow it and the editor's dock controls
// would read `undefined`.
//
// ## Grouping
//
// By document type. A type is the one grouping the data already carries on
// every record (`DocumentInfo.type`), it is what the kick-start flow makes a
// person choose, and it is what "Bug Report" and "Meeting Notes" mean to a
// reader scanning for the right one. Untyped documents sit under their own
// folder rather than being scattered as roots — a flat list of roots beside
// folders reads as two lists.
//
// ## Administering from the row
//
// Every document row in the tree carries the same ⋯ menu the table's rows do —
// open, open in a new tab, copy link, share into any conversation — through
// the same `useDocumentShare`, so the two surfaces can never offer different
// destinations. A failed share lands in a banner at the top of the rail, not
// on the row: the gateway answers up to ten seconds later, by which time the
// row can be scrolled away or the tree re-grouped.
//
// ## The Views block
//
// Rows a tree cannot express: the whole table, the inbox, and notices (review
// requests waiting on the reader). Each carries a live count, because the count
// is the reason to click — "Inbox" tells you nothing, "Inbox · 3" tells you
// there is work. The counts come from `useInboxItems`, the same query the inbox
// page runs, so the two can never disagree.

import { useEffect, useMemo } from 'react';
import { Outlet, useLocation, useNavigate, useOutletContext, useParams } from 'react-router';
import {
  ActivityFeed,
  Banner,
  Chip,
  DropdownMenu,
  ExplorerLayout,
  InlinePlaceholder,
  RailSection,
  TreeView,
  ViewportFillRegion,
  useToastOptional,
  type ActivityFeedItem,
  type DropdownMenuSection,
  type TreeNode,
} from '@connorhoehn/ui-components';
import { useDocumentShare, documentShareUrl } from '../../../hooks/useDocumentShare';
import type { DocumentInfo, PresenceInfo } from '../DocumentListPage';
import type { ActivityEvent } from '../../../hooks/useActivityBus';

/** Ids the Views tree uses. Prefixed so a document id can never collide. */
const VIEW_ALL = 'view:all';
const VIEW_INBOX = 'view:inbox';
const VIEW_NOTICES = 'view:notices';

/** The folder a typeless document sits under. A visible group, not a scatter of roots. */
const UNTYPED = 'type:__untyped';
const typeId = (type: string) => `type:${type}`;

export interface DocumentExplorerCounts {
  /** Decisions + tasks + mentions waiting on the reader. */
  inbox: number;
  /** Decisions + mentions: what a person or an agent asked of the reader. */
  notices: number;
}

export interface DocumentExplorerProps {
  documents: readonly DocumentInfo[];
  presence: Readonly<Record<string, PresenceInfo[]>>;
  counts: DocumentExplorerCounts;
  activityEvents: readonly ActivityEvent[];
}

/** `/documents/<id>` → the id; the list and the inbox have none. */
function selectedDocumentId(pathname: string, params: { documentId?: string }): string | null {
  if (params.documentId && params.documentId !== 'inbox') return params.documentId;
  const m = /^\/documents\/([^/?#]+)/.exec(pathname);
  return m && m[1] !== 'inbox' ? decodeURIComponent(m[1]!) : null;
}

/** Documents as a tree: one folder per type, documents as leaves, most recent first. */
export function documentTreeNodes(
  documents: readonly DocumentInfo[],
  presence: Readonly<Record<string, PresenceInfo[]>>,
): TreeNode[] {
  const byType = new Map<string, DocumentInfo[]>();
  for (const doc of documents) {
    const key = doc.type?.trim() ? doc.type.trim() : '';
    const list = byType.get(key) ?? [];
    list.push(doc);
    byType.set(key, list);
  }
  const types = [...byType.keys()].sort((a, b) => {
    if (a === '') return 1; // Untyped last
    if (b === '') return -1;
    return a.localeCompare(b);
  });
  const nodes: TreeNode[] = [];
  for (const type of types) {
    const docs = (byType.get(type) ?? []).slice().sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
    const id = type === '' ? UNTYPED : typeId(type);
    nodes.push({
      id,
      parentId: null,
      isDir: true,
      title: type === '' ? 'Untyped' : type,
      badge: <Chip size="xs" mono tone="neutral">{docs.length}</Chip>,
    });
    for (const doc of docs) {
      const here = presence[doc.id]?.length ?? 0;
      nodes.push({
        id: doc.id,
        parentId: id,
        title: doc.title || 'Untitled',
        ...(here > 0 ? { badge: <Chip size="xs" tone="info">{here} here</Chip> } : {}),
      });
    }
  }
  return nodes;
}

function viewNodes(counts: DocumentExplorerCounts, total: number): TreeNode[] {
  const count = (n: number, tone: 'neutral' | 'warning') =>
    n > 0 ? <Chip size="xs" mono tone={tone}>{n}</Chip> : undefined;
  return [
    { id: VIEW_ALL, parentId: null, title: 'All documents', badge: count(total, 'neutral') },
    { id: VIEW_INBOX, parentId: null, title: 'Inbox', badge: count(counts.inbox, 'warning') },
    { id: VIEW_NOTICES, parentId: null, title: 'Notices', badge: count(counts.notices, 'warning') },
  ];
}

function relative(iso: string): string {
  const ms = Date.now() - Date.parse(iso);
  if (!Number.isFinite(ms) || ms < 0) return '';
  const m = Math.floor(ms / 60_000);
  if (m < 1) return 'just now';
  if (m < 60) return `${m}m ago`;
  const h = Math.floor(m / 60);
  if (h < 24) return `${h}h ago`;
  return `${Math.floor(h / 24)}d ago`;
}

/** Bus events as feed rows. `detail.documentId` is the join to a document. */
export function activityForDocument(
  events: readonly ActivityEvent[],
  documentId: string | null,
  titles: Readonly<Record<string, string>>,
  limit = 12,
): ActivityFeedItem[] {
  return events
    .filter((e) => {
      const id = e.detail['documentId'];
      return documentId ? id === documentId : typeof id === 'string';
    })
    .slice(0, limit)
    .map((e) => {
      const id = e.detail['documentId'];
      const subject =
        (typeof e.detail['title'] === 'string' && e.detail['title']) ||
        (typeof id === 'string' && titles[id]) ||
        'a document';
      return {
        id: e.id,
        actor: e.displayName ?? 'Someone',
        action: e.eventType.replace(/[:_.]/g, ' '),
        subject,
        timeLabel: relative(e.timestamp),
        kind: e.eventType.includes('comment') ? 'comment' : e.eventType.includes('decision') ? 'decision' : 'status',
      };
    });
}

export function DocumentExplorer({ documents, presence, counts, activityEvents }: DocumentExplorerProps) {
  const navigate = useNavigate();
  const location = useLocation();
  const params = useParams<{ documentId?: string }>();
  // Forwarded verbatim, or the editor's dock controls read `undefined`.
  const chrome = useOutletContext<{ setFullBleed?: (on: boolean) => void } | undefined>();

  // An explorer is a full-bleed surface: the rail sits flush to the content
  // edge, and the frame ends where the window does. The shell's default
  // padding (1rem 2rem 1.5rem) would otherwise put a 24px scroll on every
  // document route — measured — so the frame claims the switch while mounted
  // and hands it back on the way out.
  const setFullBleed = chrome?.setFullBleed;
  useEffect(() => {
    setFullBleed?.(true);
    return () => setFullBleed?.(false);
  }, [setFullBleed]);

  const documentId = selectedDocumentId(location.pathname, params);
  // The Notices row IS the inbox on its notices lane, so the URL that lane
  // writes is what tells the two rows apart.
  const onNoticesLane = new URLSearchParams(location.search).get('lane') === 'notices';
  const activeView =
    location.pathname === '/documents/inbox'
      ? onNoticesLane
        ? VIEW_NOTICES
        : VIEW_INBOX
      : location.pathname === '/documents'
        ? VIEW_ALL
        : null;

  const tree = useMemo(() => documentTreeNodes(documents, presence), [documents, presence]);
  const views = useMemo(() => viewNodes(counts, documents.length), [counts, documents.length]);
  const titles = useMemo(
    () => Object.fromEntries(documents.map((d) => [d.id, d.title])) as Record<string, string>,
    [documents],
  );
  const feed = useMemo(
    () => activityForDocument(activityEvents, documentId, titles),
    [activityEvents, documentId, titles],
  );

  const openDocument = (id: string) => {
    if (id.startsWith('type:')) return; // a folder: the tree toggles it
    const doc = documents.find((d) => d.id === id);
    const typeParam = doc?.type ? `?type=${encodeURIComponent(doc.type)}` : '';
    navigate(`/documents/${id}${typeParam}`);
  };

  const share = useDocumentShare();
  const { toast } = useToastOptional() ?? {};
  const shareSection = (doc: DocumentInfo): DropdownMenuSection[] =>
    share.canShare
      ? [{
          label: 'Share to',
          items: share.destinations.map((dest) => ({
            label: dest.label,
            onSelect: () => void share.shareDocuments([{ id: doc.id, title: doc.title }], dest),
          })),
        }]
      : [];
  const copyLink = async (doc: DocumentInfo) => {
    try {
      await navigator.clipboard.writeText(documentShareUrl(doc.id));
      toast?.('Link copied', { type: 'success' });
    } catch {
      toast?.('Could not copy the link', { type: 'error' });
    }
  };
  const rowMenu = (node: TreeNode) => {
    const doc = documents.find((d) => d.id === node.id);
    if (!doc) return null; // a folder
    return (
      <span
        data-testid={`explorer-row-actions-${doc.id}`}
        className="opacity-0 group-hover:opacity-100 focus-within:opacity-100"
        onClick={(e) => e.stopPropagation()}
        onKeyDown={(e) => e.stopPropagation()}
      >
        <DropdownMenu
          trigger={<span aria-hidden="true">⋯</span>}
          triggerLabel={`Actions for ${doc.title.trim() || 'Untitled document'}`}
          triggerTitle="Row actions"
          align="end"
          data-testid="explorer-row-menu"
          sections={[
            {
              items: [
                { label: 'Open', onSelect: () => openDocument(doc.id) },
                { label: 'Open in new tab', onSelect: () => window.open(documentShareUrl(doc.id), '_blank', 'noopener,noreferrer') },
                { label: 'Copy link', onSelect: () => void copyLink(doc) },
              ],
            },
            ...shareSection(doc),
          ]}
        />
      </span>
    );
  };

  const openView = (id: string) => {
    if (id === VIEW_INBOX) navigate('/documents/inbox');
    else if (id === VIEW_NOTICES) navigate('/documents/inbox?lane=notices');
    else navigate('/documents');
  };

  const rail = (
    <>
      {share.failure ? (
        <div className="px-3.5 pt-3">
          <Banner variant="error" data-testid="explorer-share-failure" onDismiss={share.clearFailure}>
            {share.failure}
          </Banner>
        </div>
      ) : null}
      <RailSection title="Views">
        <TreeView nodes={views} selectedId={activeView} onSelect={openView} data-testid="explorer-views" />
      </RailSection>
      <RailSection title={`Documents · ${documents.length}`}>
        {tree.length === 0 ? (
          <InlinePlaceholder>Nothing here yet.</InlinePlaceholder>
        ) : (
          <TreeView
            nodes={tree}
            selectedId={documentId}
            onSelect={openDocument}
            // The first folder open on arrival, so the rail is a list of
            // documents and not a list of closed folders.
            defaultExpanded={tree[0] ? [tree[0].id] : []}
            renderTrailing={rowMenu}
            data-testid="explorer-documents"
          />
        )}
      </RailSection>
    </>
  );

  const aside = (
    <RailSection title={documentId ? 'Activity on this document' : 'Recent activity'}>
      {feed.length === 0 ? (
        <InlinePlaceholder>Nothing yet.</InlinePlaceholder>
      ) : (
        <ActivityFeed items={feed} visibleCount={8} rotateMs={0} />
      )}
    </RailSection>
  );

  return (
    <ViewportFillRegion data-testid="document-explorer">
      <ExplorerLayout rail={rail} aside={aside} panePadding="none" data-testid="document-explorer-frame">
        <Outlet context={chrome} />
      </ExplorerLayout>
    </ViewportFillRegion>
  );
}

export default DocumentExplorer;
