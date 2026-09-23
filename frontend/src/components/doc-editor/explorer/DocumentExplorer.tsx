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
// ## The tree, and what a drag means
//
// Two levels of structure. The TYPE folders are virtual — a type is the one
// grouping every record carries, it is what the kick-start flow makes a person
// choose, and it is what "Bug Report" means to a reader scanning for the right
// one. Under a type, documents nest by `parentId` the way Confluence pages do,
// ordered by `position`. Untyped documents sit under their own folder rather
// than scattered as roots — a flat list of roots beside folders reads as two
// lists.
//
// A drag is a write to the record, and what it writes depends on where it
// lands (`TreeView.onReorder` reports `into` / `before` / `after` as a target
// parent + sibling index):
//
//   onto a TYPE folder       → the document is RE-TYPED, and becomes a root
//                              of that type. A folder you can drag into but
//                              not out of would be a trap.
//   onto a DOCUMENT          → nested under it (same type as its new parent).
//   between two documents    → same parent as those siblings, at that index.
//
// ## The move is shown three ways
//
// Optimistically, then confirmed, then either settled or reverted. The row
// moves the instant it is dropped and is drawn TRANSLUCENT and inert
// (`status: 'pending'`); the server's `documentMetaUpdated` broadcast — the
// same frame every other tab receives — is what settles it, and the row
// flashes `moved` for a moment so the eye can find where it went. No answer
// within the window reverts the row to where it was and says so in the rail's
// banner. A drop the tree already knows is a no-op (same parent, same slot)
// writes nothing.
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
// ## Search
//
// A tree stops being scannable somewhere around fifty rows; this workspace has
// two hundred and one folder holds ninety. The rail therefore carries a search
// box above the tree. A query keeps every matching document AND its ancestors
// (a match under a parent has to be reachable, and the parent is how you know
// which one it is), opens every folder on the way, and drops everything else.
// Matching is on the title, case-insensitively — the same field the table
// searches, so the two never disagree about what "matches".
//
// ## The Views block
//
// Rows a tree cannot express: the whole table, the inbox, and notices (review
// requests waiting on the reader). Each carries a live count, because the count
// is the reason to click — "Inbox" tells you nothing, "Inbox · 3" tells you
// there is work. The counts come from `useInboxItems`, the same query the inbox
// page runs, so the two can never disagree.

import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Outlet, useLocation, useNavigate, useParams } from 'react-router';
import { useFullBleedRoute } from '../../AppLayout';
import { DocumentAsideContext, type DocumentAsideApi, type DocumentAsidePanel } from './documentAside';
import {
  ActivityFeed,
  ActivityIcon, AtIcon, DocumentIcon, FolderIcon, CodeIcon,
  ConversationShelf, RailSectionHeader, Stack,
  type ConversationShelfItem,
  Banner,
  Chip,
  ExplorerLayout,
  IconButton,
  PlusIcon,
  PresenceAvatars,
  ConfirmDialog,
  ContextColumn,
  FileKindMark,
  Input,
  type ContextColumnState,
  type ContextColumnPanel,
  InlinePlaceholder,
  RailSection,
  SearchInput,
  TreeView,
  ViewportFillRegion,
  useToastOptional,
  type DropdownMenuSection,
  type TreeNode,
} from '@connorhoehn/ui-components';
import { usePresenceContextOptional } from '../../../contexts/PresenceContext';
import { useOptionalIdentity } from '../../../contexts/IdentityContext';
import { useDocumentShare, documentShareUrl } from '../../../hooks/useDocumentShare';
import { useDocumentsDomainOptional } from '../../../providers/DocumentsDomainProvider';
import type { DocumentInfo, PresenceInfo } from '../DocumentListPage';
import type { ActivityEvent } from '../../../hooks/useActivityBus';
import { useCarryDevIdentity } from '../../../utils/devIdentityLink';
import { WORKBENCH_PANEL_ID, WorkbenchStoreContext, createWorkbenchStore, fileKindFor, useReportedFileKinds, useWorkbenchAttention, type WorkbenchState } from '../editorShellBinding';
import { readWorkbenchState, writeWorkbenchState, type WorkbenchSurface } from './workbenchPreference';
import { workbenchEntries, workbenchTabForEntry } from './workbenchEntries';
import { shellStorage } from '../../sidebarPreference';
import { useDeckRowSummaries } from '../deckApi';
import { DocumentWorkbench } from './DocumentWorkbench';
import { activityForDocument } from './activityForDocument';

/** Ids the Views tree uses. Prefixed so a document id can never collide. */
const VIEW_ALL = 'view:all';
const VIEW_INBOX = 'view:inbox';
const VIEW_NOTICES = 'view:notices';
const VIEW_TYPES = 'view:types';
const VIEW_DATA_TYPES = 'view:data-types';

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
  /** Platform bearer: the deck rows' `vN` and the workbench's reads. */
  idToken?: string | null;
  /** The viewer's stable id (`cognitoSub`) — what `createdBy` holds. Decides who may rename a deck. */
  personId?: string;
}

/** `/documents/<id>` → the id; the list and the inbox have none. */
const RAIL_PREF = 'documents:rail:collapsed';
// The column's own state keys live in `workbenchPreference.ts`.
const ACTIVE_PANEL_PREF = 'documents:column:panel';
function readPref(key: string): string | null {
  try { return window.localStorage.getItem(key); } catch { return null; }
}
function writePref(key: string, on: boolean): void {
  try { window.localStorage.setItem(key, on ? '1' : '0'); } catch { /* remembered next time, or not */ }
}

export function selectedDocumentId(pathname: string, params: { documentId?: string }): string | null {
  const reserved = new Set(['inbox', 'templates', 'data-types']);
  const segment = params.documentId ?? /^\/documents\/([^/?#]+)/.exec(pathname)?.[1];
  return segment && !reserved.has(segment) ? decodeURIComponent(segment) : null;
}

/** Sibling order: `position` first, then most recently touched. */
function byPosition(a: DocumentInfo, b: DocumentInfo): number {
  const pa = a.position ?? Number.POSITIVE_INFINITY;
  const pb = b.position ?? Number.POSITIVE_INFINITY;
  if (pa !== pb) return pa - pb;
  return b.updatedAt.localeCompare(a.updatedAt);
}

/** The type folder id a document belongs under. */
function folderOf(doc: DocumentInfo): string {
  const key = doc.type?.trim() ?? '';
  return key ? typeId(key) : UNTYPED;
}

/**
 * Documents as a tree: one virtual folder per type; under it, documents
 * nested by `parentId` and ordered by `position`.
 *
 * A `parentId` naming a document that is not in the list (deleted, or not
 * loaded) is treated as a root of its own type rather than dropped: the
 * document still exists and the person still needs to find it. Cycles cannot
 * be written (the server refuses self-parenting) but a stale pair could
 * arrive; `seen` stops a cycle from recursing forever.
 */
export function documentTreeNodes(
  documents: readonly DocumentInfo[],
  presence: Readonly<Record<string, PresenceInfo[]>>,
  status: Readonly<Record<string, 'pending' | 'moved'>> = {},
  currentUserId?: string,
  avatarUrls: Readonly<Record<string, string>> = {},
  /** documentId → its newest revision label (`v4`), for decks whose revisions were read. */
  revisionLabels: Readonly<Record<string, string>> = {},
  /** documentId → what its open page reported it is (a legacy sectioned doc, an Excalidraw board). */
  reportedKinds: WorkbenchState['kinds'] = {},
): TreeNode[] {
  const byId = new Map(documents.map((d) => [d.id, d]));
  const children = new Map<string, DocumentInfo[]>();
  const rootsByFolder = new Map<string, DocumentInfo[]>();
  for (const doc of documents) {
    const parent = doc.parentId && byId.has(doc.parentId) ? doc.parentId : null;
    if (parent) {
      const list = children.get(parent) ?? [];
      list.push(doc);
      children.set(parent, list);
    } else {
      const folder = folderOf(doc);
      const list = rootsByFolder.get(folder) ?? [];
      list.push(doc);
      rootsByFolder.set(folder, list);
    }
  }
  // A folder's count is every document of that type, nested or not.
  const countByFolder = new Map<string, number>();
  for (const doc of documents) countByFolder.set(folderOf(doc), (countByFolder.get(folderOf(doc)) ?? 0) + 1);

  const folders = [...countByFolder.keys()].sort((a, b) => {
    if (a === UNTYPED) return 1;
    if (b === UNTYPED) return -1;
    return a.localeCompare(b);
  });

  const nodes: TreeNode[] = [];
  const seen = new Set<string>();
  const leaf = (doc: DocumentInfo, parentId: string): TreeNode => {
    const others = [...new Map((presence[doc.id] ?? [])
      .filter((user) => user.userId && user.userId !== currentUserId)
      .map((user) => [user.userId, user])).values()];
    // Quiet until the row is hovered or focused: the version when one is
    // known (decks), else when it last changed.
    const updated = relativeAgo(doc.updatedAt);
    const hoverMeta = revisionLabels[doc.id] ?? (updated || undefined);
    return {
      id: doc.id,
      parentId,
      title: doc.title || 'Untitled',
      icon: <FileKindMark kind={fileKindFor(doc.id, doc.type, reportedKinds)} size="sm" />,
      ...(hoverMeta ? { hoverMeta } : {}),
      ...(others.length > 0 ? { badge: <PresenceAvatars size={20} maxVisible={3} users={others.map((user) => ({
        id: user.userId, name: user.displayName, color: user.color, idle: user.idle, avatarUrl: user.avatarUrl ?? avatarUrls[user.userId],
      }))} /> } : {}),
      ...(status[doc.id] ? { status: status[doc.id] } : {}),
    };
  };
  const walk = (doc: DocumentInfo, parentId: string) => {
    if (seen.has(doc.id)) return;
    seen.add(doc.id);
    nodes.push(leaf(doc, parentId));
    for (const child of (children.get(doc.id) ?? []).slice().sort(byPosition)) walk(child, doc.id);
  };
  for (const folder of folders) {
    nodes.push({
      id: folder,
      parentId: null,
      isDir: true,
      title: folder === UNTYPED ? 'Untyped' : folder.slice('type:'.length),
      icon: <FileKindMark kind="folder" size="sm" />,
      badge: <Chip size="xs" mono tone="neutral">{countByFolder.get(folder) ?? 0}</Chip>,
    });
    for (const doc of (rootsByFolder.get(folder) ?? []).slice().sort(byPosition)) walk(doc, folder);
  }
  return nodes;
}

/** "3h ago" from an ISO time; empty when the time is unreadable or in the future. */
function relativeAgo(iso: string): string {
  const ms = Date.now() - Date.parse(iso);
  if (!Number.isFinite(ms) || ms < 0) return '';
  const m = Math.floor(ms / 60_000);
  if (m < 1) return 'just now';
  if (m < 60) return `${m}m ago`;
  const h = Math.floor(m / 60);
  if (h < 24) return `${h}h ago`;
  return `${Math.floor(h / 24)}d ago`;
}

/** What a drop writes. Exported so the arithmetic is testable without a tree. */
export interface DocumentMove {
  parentId: string | null;
  position: number;
  /** Set when the drop re-types the document (landed on a type folder). */
  type?: string;
}

/**
 * Turns `TreeView.onReorder`'s (target parent, sibling index) into a record
 * write, or `null` when there is nothing to write.
 */
export function planMove(
  documents: readonly DocumentInfo[],
  id: string,
  targetParentId: string | null,
  index: number,
): DocumentMove | null {
  const doc = documents.find((d) => d.id === id);
  if (!doc || targetParentId === null) return null; // dropped between two type folders: not a place
  if (targetParentId === id) return null;

  if (targetParentId.startsWith('type:')) {
    const type = targetParentId === UNTYPED ? '' : targetParentId.slice('type:'.length);
    const move: DocumentMove = { parentId: null, position: index };
    if (type !== (doc.type ?? '')) move.type = type;
    // Already a root of this folder at this slot: nothing to write.
    if (move.type === undefined && (doc.parentId ?? null) === null && doc.position === index) return null;
    return move;
  }

  const parent = documents.find((d) => d.id === targetParentId);
  if (!parent) return null;
  // Under a document: it takes the parent's type, so a folder never shows a
  // child of another type. Cannot land under one of its own descendants.
  let cursor: DocumentInfo | undefined = parent;
  while (cursor) {
    if (cursor.id === id) return null;
    cursor = cursor.parentId ? documents.find((d) => d.id === cursor!.parentId) : undefined;
  }
  const move: DocumentMove = { parentId: parent.id, position: index };
  if ((parent.type ?? '') !== (doc.type ?? '')) move.type = parent.type ?? '';
  if (move.type === undefined && doc.parentId === parent.id && doc.position === index) return null;
  return move;
}

/** How long a move may wait for the server's broadcast before it is reverted. */
const MOVE_TIMEOUT_MS = 10_000;
/** How long a landed row stays tinted. */
const MOVED_FLASH_MS = 1_600;

/**
 * The documents a query keeps: every match, plus each match's ancestors so it
 * stays reachable. Empty query keeps everything. Exported for tests.
 */
export function filterDocumentsForQuery(
  documents: readonly DocumentInfo[],
  query: string,
): readonly DocumentInfo[] {
  const q = query.trim().toLowerCase();
  if (!q) return documents;
  const byId = new Map(documents.map((d) => [d.id, d]));
  const keep = new Set<string>();
  for (const doc of documents) {
    if (!(doc.title || 'Untitled').toLowerCase().includes(q)) continue;
    let cursor: DocumentInfo | undefined = doc;
    const seen = new Set<string>();
    while (cursor && !seen.has(cursor.id)) {
      seen.add(cursor.id);
      keep.add(cursor.id);
      cursor = cursor.parentId ? byId.get(cursor.parentId) : undefined;
    }
  }
  return documents.filter((d) => keep.has(d.id));
}

function viewNodes(counts: DocumentExplorerCounts, total: number): ConversationShelfItem[] {
  return [
    { id: VIEW_ALL, label: 'All documents', icon: <DocumentIcon />, count: total },
    { id: VIEW_INBOX, label: 'Inbox', icon: <ActivityIcon />, count: counts.inbox },
    { id: VIEW_NOTICES, label: 'Notices', icon: <AtIcon />, count: counts.notices },
  ];
}

// Re-exported: tests and callers import it from here.
export { activityForDocument } from './activityForDocument';

export function DocumentExplorer({ documents, presence, counts, activityEvents, idToken = null, personId }: DocumentExplorerProps) {
  const identity = useOptionalIdentity();
  const roster = usePresenceContextOptional();
  // The document service decides who is here. Global presence only enriches
  // those identities with profile photos; it never adds occupants to a row.
  const avatarUrls = useMemo(() => Object.fromEntries((roster?.presenceUsers ?? [])
    .filter(user => typeof user.metadata?.userId === 'string' && typeof user.metadata?.avatarUrl === 'string')
    .map(user => [user.metadata!.userId as string, user.metadata!.avatarUrl as string])), [roster?.presenceUsers]);
  const navigate = useNavigate();
  const location = useLocation();
  const withIdentity = useCarryDevIdentity();
  const params = useParams<{ documentId?: string }>();
  // The explorer IS the navigation for this surface, so the shell's sidebar —
  // with its own Documents list — starts folded here; that is the Documents
  // surface's DEFAULT (`sidebarPreference.ts`), not a claim made on mount, so
  // a user who expands it finds it expanded next time. This claims only the
  // frame (the shell's default padding put a 24px scroll on every document
  // route; measured) and puts the padding back on the way out. The context it
  // returns is forwarded to the Outlet verbatim, or the editor's dock controls
  // would read `undefined` through the new nesting.
  const chrome = useFullBleedRoute(true, { collapseSidebar: false });
  // The workbench's tab and the agent task a page reports — an external store
  // so a page reporting on every render never re-renders the route above it.
  const [workbenchStore] = useState(() => createWorkbenchStore());
  const reportedKinds = useReportedFileKinds(workbenchStore);
  const documentId = selectedDocumentId(location.pathname, params);
  const attention = useWorkbenchAttention(workbenchStore, documentId);
  const typeFromUrl = new URLSearchParams(location.search).get('type') ?? undefined;
  // The Notices row IS the inbox on its notices lane, so the URL that lane
  // writes is what tells the two rows apart.
  const onNoticesLane = new URLSearchParams(location.search).get('lane') === 'notices';
  const activeView =
    location.pathname === '/documents/inbox'
      ? onNoticesLane
        ? VIEW_NOTICES
        : VIEW_INBOX
      : location.pathname === '/documents/templates' ? VIEW_TYPES
      : location.pathname === '/documents/data-types' ? VIEW_DATA_TYPES
      : location.pathname === '/documents'
        ? VIEW_ALL
        : null;

  const [expanded, setExpanded] = useState<string[]>([]);
  const toggleExpanded = useCallback((id: string, open: boolean) => {
    setExpanded((prev) => (open ? (prev.includes(id) ? prev : [...prev, id]) : prev.filter((x) => x !== id)));
  }, []);

  // ---- Moves ---------------------------------------------------------------
  const domain = useDocumentsDomainOptional();
  const updateDocumentMeta = domain?.updateDocumentMeta;
  /** id → the fields we told the server, drawn as if already true. */
  const [pending, setPending] = useState<Record<string, DocumentMove>>({});
  const [landed, setLanded] = useState<Record<string, true>>({});
  const [moveFailure, setMoveFailure] = useState<string | null>(null);
  const timers = useRef(new Map<string, ReturnType<typeof setTimeout>>());

  // The server's broadcast settles a pending move: the record now carries what
  // we drew, so the overlay comes off and the row flashes as landed.
  useEffect(() => {
    for (const [id, move] of Object.entries(pending)) {
      const doc = documents.find((d) => d.id === id);
      if (!doc) continue;
      const settled =
        (doc.parentId ?? null) === move.parentId &&
        doc.position === move.position &&
        (move.type === undefined || (doc.type ?? '') === move.type);
      if (!settled) continue;
      const t = timers.current.get(id);
      if (t) clearTimeout(t);
      timers.current.delete(id);
      setPending((p) => {
        const { [id]: _done, ...rest } = p;
        return rest;
      });
      setLanded((l) => ({ ...l, [id]: true }));
      setTimeout(() => setLanded((l) => {
        const { [id]: _gone, ...rest } = l;
        return rest;
      }), MOVED_FLASH_MS);
    }
  }, [documents, pending]);

  useEffect(() => () => timers.current.forEach((t) => clearTimeout(t)), []);

  const handleReorder = useCallback((id: string, targetParentId: string | null, index: number) => {
    if (!updateDocumentMeta) return;
    const move = planMove(documents, id, targetParentId, index);
    if (!move) return;
    setMoveFailure(null);
    setPending((p) => ({ ...p, [id]: move }));
    // Where it went has to be on screen: open the parent it landed under.
    if (move.parentId) toggleExpanded(move.parentId, true);
    else if (targetParentId) toggleExpanded(targetParentId, true);
    updateDocumentMeta(id, { parentId: move.parentId, position: move.position, ...(move.type !== undefined ? { type: move.type } : {}) });
    // No broadcast inside the window: the record did not change, so the row
    // goes back where the record says, and the rail says why.
    const t = setTimeout(() => {
      timers.current.delete(id);
      setPending((p) => {
        if (!p[id]) return p;
        const { [id]: _gone, ...rest } = p;
        const title = documents.find((d) => d.id === id)?.title || 'Untitled document';
        setMoveFailure(`"${title}" could not be moved — the server did not confirm the change.`);
        return rest;
      });
    }, MOVE_TIMEOUT_MS);
    timers.current.set(id, t);
  }, [documents, updateDocumentMeta, toggleExpanded]);

  // The list as drawn: pending moves applied over the records.
  const drawn = useMemo(() => {
    if (Object.keys(pending).length === 0) return documents;
    return documents.map((d) => {
      const move = pending[d.id];
      return move ? { ...d, parentId: move.parentId, position: move.position, ...(move.type !== undefined ? { type: move.type } : {}) } : d;
    });
  }, [documents, pending]);
  const status = useMemo(() => {
    const out: Record<string, 'pending' | 'moved'> = {};
    for (const id of Object.keys(landed)) out[id] = 'moved';
    for (const id of Object.keys(pending)) out[id] = 'pending';
    return out;
  }, [pending, landed]);

  // `v4` per deck row — the same capped read the table's rows use, so the
  // rail and the table show the same number.
  const deckIds = useMemo(() => documents.filter((d) => d.type === 'presentation').map((d) => d.id), [documents]);
  const deckSummaries = useDeckRowSummaries(deckIds, idToken);
  const revisionLabels = useMemo(
    () => Object.fromEntries(Object.entries(deckSummaries).map(([id, summary]) => [id, summary.revisionLabel])) as Record<string, string>,
    [deckSummaries],
  );

  const [query, setQuery] = useState('');
  const shown = useMemo(() => filterDocumentsForQuery(drawn, query), [drawn, query]);
  const tree = useMemo(
    () => documentTreeNodes(shown, presence, status, identity?.userId, avatarUrls, revisionLabels, reportedKinds),
    [shown, presence, status, identity?.userId, avatarUrls, revisionLabels, reportedKinds],
  );
  // Under a query every folder and every kept parent is open: a match you
  // have to dig for is not a search result.
  const expandedForQuery = useMemo(
    () => (query.trim() ? tree.filter((n) => n.isDir || shown.some((d) => d.parentId === n.id)).map((n) => n.id) : null),
    [query, tree, shown],
  );

  // Expansion is the explorer's, not the tree's: a move INTO a parent must
  // open that parent, or the row lands somewhere the person cannot see — it
  // simply vanishes from under the pointer (measured: the moved row left the
  // DOM because its new parent was collapsed). The first folder starts open so
  // the rail is a list of documents rather than a list of closed folders.
  const seededExpansion = useRef(false);
  useEffect(() => {
    if (seededExpansion.current || tree.length === 0) return;
    seededExpansion.current = true;
    setExpanded([tree[0]!.id]);
  }, [tree]);
  const views = useMemo(() => viewNodes(counts, documents.length), [counts, documents.length]);
  const titles = useMemo(
    () => Object.fromEntries(documents.map((d) => [d.id, d.title])) as Record<string, string>,
    [documents],
  );
  const feed = useMemo(
    () => activityForDocument(activityEvents, documentId, titles),
    [activityEvents, documentId, titles],
  );

  const openDocument = (id: string, extra: Record<string, string> = {}) => {
    if (id.startsWith('type:')) return; // a folder: the tree toggles it
    const doc = documents.find((d) => d.id === id);
    const params = new URLSearchParams({ ...(doc?.type ? { type: doc.type } : {}), ...extra });
    const q = params.toString();
    navigate(withIdentity(`/documents/${id}${q ? `?${q}` : ''}`));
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
  // ---- The row menu --------------------------------------------------------
  // Version, Rename, Move, View details — each a real action on this record:
  // the versions tab of the editor, the gateway's `updateDocumentMeta` (title
  // for a rename, parent/position/type for a move — the same write a drag
  // makes, through the same pending/confirm path), and the workbench's
  // Details tab. Plus open / new tab / copy link / share, as before.
  const [renaming, setRenaming] = useState<{ id: string; title: string } | null>(null);
  const [renameDraft, setRenameDraft] = useState('');
  const canRename = (doc: DocumentInfo) =>
    !!updateDocumentMeta && (doc.type !== 'presentation' || (!!personId && doc.createdBy === personId));
  const commitRename = () => {
    const next = renameDraft.trim();
    if (renaming && updateDocumentMeta && next && next !== renaming.title) updateDocumentMeta(renaming.id, { title: next });
    setRenaming(null);
  };

  const folders = useMemo(() => {
    const seen = new Set<string>();
    for (const d of documents) seen.add(folderOf(d));
    return [...seen].sort((a, b) => (a === UNTYPED ? 1 : b === UNTYPED ? -1 : a.localeCompare(b)));
  }, [documents]);
  /** Lands a document at the END of a folder's roots, as a drop there would. */
  const moveToFolder = (doc: DocumentInfo, folder: string) => {
    const roots = documents.filter((d) => folderOf(d) === folder && !(d.parentId && documents.some((p) => p.id === d.parentId)) && d.id !== doc.id);
    handleReorder(doc.id, folder, roots.length);
  };
  const moveSection = (doc: DocumentInfo) => {
    if (!updateDocumentMeta) return [];
    const parent = doc.parentId ? documents.find((d) => d.id === doc.parentId) : undefined;
    const items = [
      ...(parent ? [{ label: `Out of “${parent.title || 'Untitled'}”`, onSelect: () => moveToFolder(doc, folderOf(doc)) }] : []),
      ...folders
        .filter((folder) => folder !== folderOf(doc))
        .map((folder) => ({
          label: folder === UNTYPED ? 'Untyped' : folder.slice('type:'.length),
          description: 'Re-types it, like dropping it on the folder',
          onSelect: () => moveToFolder(doc, folder),
        })),
    ];
    return items.length > 0 ? [{ label: 'Move to', submenu: [{ items }] }] : [];
  };

  const openDetails = (id: string) => {
    workbenchStore.setTab('details');
    if (id !== documentId) openDocument(id);
    openColumn(WORKBENCH_PANEL_ID);
  };

  const rowMenu = (node: TreeNode): DropdownMenuSection[] | null => {
    const doc = documents.find((d) => d.id === node.id);
    if (!doc) return null; // a folder
    const version = revisionLabels[doc.id];
    return [
      {
        items: [
          { label: 'Open', onSelect: () => openDocument(doc.id) },
          { label: 'Open in new tab', onSelect: () => window.open(documentShareUrl(doc.id), '_blank', 'noopener,noreferrer') },
          { label: 'Copy link', onSelect: () => void copyLink(doc) },
        ],
      },
      {
        items: [
          {
            label: 'Versions',
            ...(version ? { trailing: version } : {}),
            // `history=1` is the page editor's version drawer until it moves
            // into the shell's Versions tab (WS2); harmless on a deck.
            onSelect: () => openDocument(doc.id, doc.type === 'presentation' ? { tab: 'versions' } : { tab: 'versions', history: '1' }),
          },
          ...(canRename(doc)
            ? [{ label: 'Rename…', onSelect: () => { setRenaming({ id: doc.id, title: doc.title }); setRenameDraft(doc.title); } }]
            : []),
          ...moveSection(doc),
          { label: 'View details', onSelect: () => openDetails(doc.id) },
        ],
      },
      ...shareSection(doc),
    ];
  };

  const openView = (id: string) => {
    if (id === VIEW_INBOX) navigate(withIdentity('/documents/inbox'));
    else if (id === VIEW_NOTICES) navigate(withIdentity('/documents/inbox?lane=notices'));
    else if (id === VIEW_TYPES) navigate(withIdentity('/documents/templates'));
    else if (id === VIEW_DATA_TYPES) navigate(withIdentity('/documents/data-types'));
    else navigate(withIdentity('/documents'));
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
      {moveFailure ? (
        <div className="px-3.5 pt-3">
          <Banner variant="error" data-testid="explorer-move-failure" onDismiss={() => setMoveFailure(null)}>
            {moveFailure}
          </Banner>
        </div>
      ) : null}
      <Stack gap="none" className="px-3.5 pb-2">
        <ConversationShelf compact items={views} activeId={activeView} onSelect={openView} data-testid="explorer-views" />
      </Stack>
      <Stack gap="xs" className="px-2 pb-3">
        <RailSectionHeader label={`Documents · ${documents.length}`} presentational={false} />
        {documents.length === 0 ? (
          <InlinePlaceholder>Nothing here yet.</InlinePlaceholder>
        ) : tree.length === 0 ? (
          <InlinePlaceholder data-testid="explorer-search-empty">No documents match “{query.trim()}”.</InlinePlaceholder>
        ) : (
          <TreeView
            nodes={tree}
            selectedId={documentId}
            onSelect={openDocument}
            expanded={expandedForQuery ?? expanded}
            onToggle={toggleExpanded}
            rowMenu={rowMenu}
            {...(updateDocumentMeta ? { onReorder: handleReorder } : {})}
            data-testid="explorer-documents"
          />
        )}
      </Stack>
    </>
  );

  // The page inside can claim the column — see documentAside.ts. Claimed, the
  // column exists even with nothing in the feed, and whatever the page portals
  // in stacks ABOVE the feed: the conversation takes the room, the activity
  // keeps its natural height beneath.
  // What the reader sets and the app remembers: the rail folded (a diagram
  // wants the width) and the column's state — a strip, open, or wide.
  const [railCollapsed, setRailCollapsed] = useState<boolean>(() => readPref(RAIL_PREF) === '1');
  const toggleRail = useCallback(() => setRailCollapsed((v) => { writePref(RAIL_PREF, !v); return !v; }), []);
  // Folded until the reader opens it, on both surfaces (`workbenchPreference.ts`,
  // the documents mockups): a rail of icons at the right edge — task, comments,
  // details — and the page keeps the width. A badge on an icon (open comments,
  // a running task) is what asks for the column. Two memories, not one — the
  // width someone wanted for a conversation on a document is not the width
  // they want beside the list — keyed by whether a document is open.
  const columnSurface: WorkbenchSurface = documentId ? 'document' : 'list';
  const [columnState, setColumnStateRaw] = useState<ContextColumnState>(() => readWorkbenchState(shellStorage(), columnSurface));
  const columnSurfaceRef = useRef(columnSurface);
  // "View details" from the list asks for the column AND navigates to the
  // file; the navigation switches the remembered state to the document one,
  // which must not fold what was just asked to open. An ask made in the last
  // moment before the switch wins over the memory (and is remembered).
  const openAskedAt = useRef(0);
  useEffect(() => {
    if (columnSurfaceRef.current === columnSurface) return;
    columnSurfaceRef.current = columnSurface;
    const remembered = readWorkbenchState(shellStorage(), columnSurface);
    if (remembered === 'collapsed' && Date.now() - openAskedAt.current < 1_500) {
      writeWorkbenchState(shellStorage(), columnSurface, 'open');
      setColumnStateRaw('open');
    } else {
      setColumnStateRaw(remembered);
    }
  }, [columnSurface]);
  const setColumnState = useCallback((next: ContextColumnState | ((prev: ContextColumnState) => ContextColumnState)) => {
    setColumnStateRaw((prev) => {
      const resolved = typeof next === 'function' ? next(prev) : next;
      writeWorkbenchState(shellStorage(), columnSurfaceRef.current, resolved);
      return resolved;
    });
  }, []);

  // The page inside registers its panel (its tab, its strip icon); the
  // explorer's own panel is the activity feed. One shows at a time.
  // One dock element per registered panel, keyed by panel id. The ref
  // callbacks are memoised per id so React does not re-run them on every
  // render (a fresh function each time would null then re-set the host).
  const [asideHosts, setAsideHosts] = useState<Record<string, HTMLElement | null>>({});
  const dockRefs = useRef<Record<string, (el: HTMLElement | null) => void>>({});
  const dockRef = useCallback((id: string) => {
    let ref = dockRefs.current[id];
    if (!ref) {
      ref = (el: HTMLElement | null) => {
        setAsideHosts((prev) => (prev[id] === el ? prev : { ...prev, [id]: el }));
      };
      dockRefs.current[id] = ref;
    }
    return ref;
  }, []);
  const [pagePanels, setPagePanels] = useState<DocumentAsidePanel[]>([]);
  const [activePanelId, setActivePanelIdRaw] = useState<string | null>(() => readPref(ACTIVE_PANEL_PREF));
  const setActivePanelId = useCallback((id: string) => {
    setActivePanelIdRaw(id);
    try { window.localStorage.setItem(ACTIVE_PANEL_PREF, id); } catch { /* remembered next time, or not */ }
  }, []);
  const registerPanel = useCallback((panel: DocumentAsidePanel) => {
    setPagePanels((prev) => [...prev.filter((p) => p.id !== panel.id), panel]);
    return () => setPagePanels((prev) => prev.filter((p) => p.id !== panel.id));
  }, []);
  const openColumn = useCallback((panelId?: string) => {
    openAskedAt.current = Date.now();
    if (panelId) setActivePanelId(panelId);
    setColumnState((prev) => (prev === 'collapsed' ? 'open' : prev));
  }, [setActivePanelId, setColumnState]);

  // The column's panels: the page's (its content portaled into the host,
  // which exists only while that panel is the active tab), then the activity
  // feed. Claimed but not yet registered, the page's panel is still a tab so
  // the column has something to open to.
  // The conversation is a tab whenever the document HAS a room — closed or
  // open. Choosing the tab opens it (`onActivate` → the page's `onOpen`);
  // closed while its tab is showing (the panel's own ✕), the tab says so
  // and offers the way back, rather than switching the reader somewhere
  // they did not ask to go.
  // Every panel the page registered, each with a dock of its own, in the
  // order they were registered — the conversation first, its suggestions
  // after — then the explorer's own activity feed.
  // With a file open the workbench comes first — the file, its task, its
  // comments, activity and details — and carries the activity feed itself.
  const openKind = documentId ? fileKindFor(documentId, documents.find((d) => d.id === documentId)?.type ?? typeFromUrl, reportedKinds) : 'page';
  const workbenchPanel: ContextColumnPanel[] = documentId
    ? [{
        id: WORKBENCH_PANEL_ID,
        label: 'Workbench',
        icon: <FileKindMark kind={openKind} size="sm" />,
        // Folded, the strip shows the workbench's parts — task (while there
        // is one), comments, details — each badged where something needs
        // someone, instead of one workbench icon.
        entries: workbenchEntries({ kind: openKind, task: attention.task, openComments: attention.openComments }),
        content: (
          <DocumentWorkbench
            documentId={documentId}
            {...(typeFromUrl ? { documentType: typeFromUrl } : {})}
            documents={documents}
            activityEvents={activityEvents}
            idToken={idToken}
            store={workbenchStore}
            onClose={() => setColumnState('collapsed')}
          />
        ),
      }]
    : [];
  const panels: ContextColumnPanel[] = [
    ...workbenchPanel,
    ...pagePanels.map((panel) => ({
      id: panel.id,
      label: panel.label,
      icon: panel.icon,
      ...(panel.badge ? { badge: panel.badge } : {}),
      // Only the dock: the page opens its content into it the moment this
      // tab is the one showing (see DocumentEditorPage), so there is no
      // "closed" state to explain and no second button to press.
      content: <div ref={dockRef(panel.id)} className="flex min-h-0 flex-1 flex-col" data-testid={`document-aside-dock-${panel.id}`} />,
    })),
    ...(!documentId && feed.length > 0
      ? [{
          id: 'activity',
          label: 'Activity',
          icon: <span aria-hidden="true">⚡</span>,
          content: (
            <RailSection title={documentId ? 'Activity on this document' : 'Recent activity'}>
              <ActivityFeed items={feed} visibleCount={8} rotateMs={0} />
            </RailSection>
          ),
        }]
      : []),
  ];
  const resolvedActiveId = panels.some((p) => p.id === activePanelId) ? activePanelId : (panels[0]?.id ?? null);
  const onActivate = useCallback((id: string, entryId?: string) => {
    setActivePanelId(id);
    // A strip icon for one of the workbench's parts opens it ON that part.
    if (id === WORKBENCH_PANEL_ID && entryId) workbenchStore.setTab(workbenchTabForEntry(entryId));
    pagePanels.find((p) => p.id === id)?.onOpen?.();
  }, [setActivePanelId, pagePanels, workbenchStore]);

  const asideApi = useMemo<DocumentAsideApi>(() => ({
    host: columnState !== 'collapsed' && resolvedActiveId === 'conversation' ? (asideHosts['conversation'] ?? null) : null,
    hosts: Object.fromEntries(pagePanels.map((p) => [p.id, columnState !== 'collapsed' && resolvedActiveId === p.id ? (asideHosts[p.id] ?? null) : null])),
    collapsed: columnState === 'collapsed',
    activeId: resolvedActiveId,
    close: () => setColumnState('collapsed'),
    registerPanel,
    open: openColumn,
  }), [asideHosts, pagePanels, columnState, resolvedActiveId, registerPanel, openColumn, setColumnState]);

  const aside = panels.length === 0 ? undefined : (
    <ContextColumn
      state={columnState}
      onStateChange={setColumnState}
      panels={panels}
      activeId={resolvedActiveId}
      onActivate={onActivate}
      label="Document side column"
      data-testid="document-context-column"
    />
  );

  return (
    <ViewportFillRegion data-testid="document-explorer">
      <ExplorerLayout
        rail={rail}
        railHeader={<SearchInput value={query} onChange={setQuery} onClear={() => setQuery('')} placeholder="Search documents" className="w-full" data-testid="explorer-search" />}
        railFooter={
          <Stack gap="xs">
            <RailSectionHeader label="Manage" presentational={false} className="pt-0" />
            <ConversationShelf compact items={[
              { id: VIEW_TYPES, label: 'Templates', icon: <FolderIcon /> },
              { id: VIEW_DATA_TYPES, label: 'Data types', icon: <CodeIcon /> },
            ]} activeId={activeView} onSelect={openView} data-testid="explorer-manage" />
          </Stack>
        }
        {...(aside ? { aside } : {})}
        panePadding="none"
        // Beside at every width: the editor's composer is the window's last
        // row, so nothing may stack below the pane (library 2.365.0).
        asidePlacement="beside"
        railCollapsed={railCollapsed}
        onToggleRail={toggleRail}
        railLabel="the documents list"
        railTitle="Documents"
        railActions={
          // "New" is the rail's own action — it makes another entry in the
          // list beneath — so it sits in the rail's header beside the title,
          // where the reader looks for it, and not in a band above the frame.
          <IconButton
            aria-label="New document"
            title="New document"
            size="sm"
            variant="ghost"
            icon={<PlusIcon />}
            onClick={chrome.openNewDocument}
            data-testid="new-document-btn"
          />
        }
        className="document-explorer"
        data-testid="document-explorer-frame"
      >
        <WorkbenchStoreContext.Provider value={workbenchStore}>
          <DocumentAsideContext.Provider value={asideApi}>
            <Outlet context={chrome} />
          </DocumentAsideContext.Provider>
        </WorkbenchStoreContext.Provider>
      </ExplorerLayout>
      <ConfirmDialog
        open={renaming !== null}
        title="Rename"
        confirmLabel="Rename"
        confirmDisabled={!renameDraft.trim() || renameDraft.trim() === renaming?.title}
        onConfirm={commitRename}
        onCancel={() => setRenaming(null)}
      >
        <Input
          autoFocus
          aria-label="New name"
          value={renameDraft}
          onChange={(event) => setRenameDraft(event.target.value)}
          onKeyDown={(event) => { if (event.key === 'Enter') { event.preventDefault(); commitRename(); } }}
          data-testid="explorer-rename-input"
        />
      </ConfirmDialog>
    </ViewportFillRegion>
  );
}

export default DocumentExplorer;
