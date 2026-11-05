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
// The rail is a `StackedRail` (ui-components): the Org app's concise stacked
// rail — Views, then one group per folder (or per type), Trash, Manage — in
// 13px rows with an age or a count at the right and no icons. Its drag is
// pass-through, so what a drop means is decided here: `dropPositionIn` splits
// the row under the pointer into before / into / after, and `planDrop` turns
// that into a target parent + sibling index (folderTreeModel.ts).
//
// A drag is a write to the record, and what it writes depends on where it
// lands:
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

import { useCallback, useEffect, useMemo, useRef, useState, type DragEvent, type ReactNode } from 'react';
import { Outlet, useLocation, useNavigate, useParams } from 'react-router';
import { useFullBleedRoute } from '../../AppLayout';
import { DocumentAsideContext, type DocumentAsideApi, type DocumentAsidePanel } from './documentAside';
import {
  ActivityFeed,
  Stack,
  DropdownMenu,
  Banner,
  IconButton,
  PlusIcon,
  PresenceAvatars,
  ConfirmDialog,
  FileKindMark,
  Input,
  RailSection,
  StackedRail,
  useToastOptional,
  type DropdownMenuSection,
  type StackedRailDataAttributes,
  type StackedRailDragProps,
  type StackedRailGroup,
  type StackedRailRow,
} from '@connorhoehn/ui-components/shared';
import { MoreHorizontalIcon } from '@connorhoehn/ui-components/video';
import {
  formatCompactAge,
  ExplorerLayout,
  ContextColumn,
  type ContextColumnState,
  type ContextColumnPanel,
  ViewportFillRegion,
} from '@connorhoehn/ui-components/shared';
import { usePresenceContextOptional } from '../../../contexts/PresenceContext';
import { useOptionalIdentity } from '../../../contexts/IdentityContext';
import { useDocumentShare, documentShareUrl } from '../../../hooks/useDocumentShare';
import { useDocumentsDomainOptional } from '../../../providers/DocumentsDomainProvider';
import type { DocumentInfo, PresenceInfo } from '../DocumentListPage';
import type { ActivityEvent } from '../../../hooks/useActivityBus';
import { useCarryDevIdentity } from '../../../utils/devIdentityLink';
import { WORKBENCH_PANEL_ID, WorkbenchStoreContext, createWorkbenchStore, fileKindFor, useReportedFileKinds, useWorkbenchAttention } from '../editorShellBinding';
import { readWorkbenchState, writeWorkbenchState, type WorkbenchSurface } from './workbenchPreference';
import { workbenchEntries, workbenchTabForEntry } from './workbenchEntries';
import { shellStorage } from '../../sidebarPreference';
import { useDeckRowSummaries } from '../deckApi';
import { DocumentWorkbench } from './DocumentWorkbench';
import { activityForDocument } from './activityForDocument';
import { positionBetween, useDocumentFolders, type DocumentFolderNode } from '@connorhoehn/realtime-modules/client';
import {
  UNFILED,
  canDragFolderNode,
  canDropFolderNode,
  dropPositionIn,
  folderIdOfNode,
  folderMoveTargets,
  folderNodeId,
  folderChainNodeIds,
  folderStartsFolded,
  folderTreeNodes,
  isFolderNodeId,
  planDrop,
  planFolderMove,
  railPresenceFor,
  recentDocuments,
  sharedWithMe,
  type DropPosition,
  type ExplorerNode,
  type FolderSort,
  type RailPresence,
} from './folderTreeModel';
import { WorkListColumn, useWorkColumn } from './WorkListColumn';
import { ScopeHeaderBinding } from './ScopeHeaderBinding';
import { workScopeFor } from './workListModel';
import { usePeopleDirectory } from '../../../hooks/usePeopleDirectory';
import { useRunDraftPanel } from './RunDraftPane';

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
/** How the rail groups: real folders (default), the type groups, or work status. */
export type RailGroupBy = 'folders' | 'types' | 'status';
const GROUP_BY_PREF = 'documents:rail:groupBy';
const WORK_SCOPE_PREF = 'documents:work:scope';
function readGroupBy(): RailGroupBy {
  const v = readPref(GROUP_BY_PREF);
  return v === 'types' || v === 'status' ? v : 'folders';
}
const GROUP_BY_OPTIONS = [
  { value: 'folders', label: 'Folders' },
  { value: 'types', label: 'Types' },
  { value: 'status', label: 'Status' },
];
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

export interface DocumentLeafContext {
  presence: Readonly<Record<string, PresenceInfo[]>>;
  status?: Readonly<Record<string, 'pending' | 'moved'>>;
  currentUserId?: string | undefined;
  avatarUrls?: Readonly<Record<string, string>>;
}

/**
 * One document row: when it changed ("6h", at the row's right edge, as the
 * Folders view has drawn it since documents-folders R2.3), who else is in it,
 * and whether it is mid-move. No kind mark: the rail is words.
 */
export function documentLeafNode(doc: DocumentInfo, parentId: string | null, ctx: DocumentLeafContext): ExplorerNode {
  const others = [...new Map((ctx.presence[doc.id] ?? [])
    .filter((user) => user.userId && user.userId !== ctx.currentUserId)
    .map((user) => [user.userId, user])).values()];
  const status = ctx.status?.[doc.id];
  const age = formatCompactAge(doc.updatedAt);
  return {
    id: doc.id,
    parentId,
    title: doc.title || 'Untitled',
    ...(age ? { meta: age } : {}),
    ...(others.length > 0 ? { presence: others.map((user): RailPresence => ({
      id: user.userId, name: user.displayName, color: user.color,
      ...(user.idle !== undefined ? { idle: user.idle } : {}),
      ...((user.avatarUrl ?? ctx.avatarUrls?.[user.userId]) ? { avatarUrl: (user.avatarUrl ?? ctx.avatarUrls?.[user.userId])! } : {}),
    })) } : {}),
    ...(status ? { status } : {}),
  };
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
): ExplorerNode[] {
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

  const nodes: ExplorerNode[] = [];
  const seen = new Set<string>();
  const leaf = (doc: DocumentInfo, parentId: string): ExplorerNode =>
    documentLeafNode(doc, parentId, { presence, status, currentUserId, avatarUrls });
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
      meta: countByFolder.get(folder) ?? 0,
    });
    for (const doc of (rootsByFolder.get(folder) ?? []).slice().sort(byPosition)) walk(doc, folder);
  }
  return nodes;
}

/** What a drop writes. Exported so the arithmetic is testable without a tree. */
export interface DocumentMove {
  parentId: string | null;
  position: number;
  /** Set when the drop re-types the document (landed on a type folder). */
  type?: string;
}

/**
 * Turns a drop's (target parent, sibling index) — `planDrop` — into a record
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
    () => documentTreeNodes(shown, presence, status, identity?.userId, avatarUrls),
    [shown, presence, status, identity?.userId, avatarUrls],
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

  // ---- Group by: Folders · Types · Status ---------------------------------
  // Folders are real records (documents-folders R1) and the default. Types is
  // the old virtual grouping, kept as a view (R1.4). Status is the Work column
  // (PLAN §1.4), with the scope header over all three panes.
  const [groupBy, setGroupByRaw] = useState<RailGroupBy>(readGroupBy);
  const setGroupBy = useCallback((next: RailGroupBy) => {
    setGroupByRaw(next);
    try { window.localStorage.setItem(GROUP_BY_PREF, next); } catch { /* remembered next time, or not */ }
  }, []);
  const viewerIds = useMemo(() => [identity?.userId ?? '', personId ?? ''].filter(Boolean), [identity?.userId, personId]);

  // ---- Folders --------------------------------------------------------------
  // The domain's store when there is one (one subscription, and the trash it
  // filters the list with); this page's own only without it.
  const ownFolderStore = useDocumentFolders({ currentUserId: personId ?? identity?.userId ?? null, enabled: !domain?.folders });
  const folderStore = domain?.folders ?? ownFolderStore;
  const [folderSort, setFolderSort] = useState<FolderSort>('manual');
  const [quickView, setQuickView] = useState<'recent' | 'shared' | null>(null);
  const [folderFailure, setFolderFailure] = useState<string | null>(null);
  const folderListed = !folderStore.loading;
  const visibleIds = useMemo(
    () => (folderListed ? new Set(Object.keys(folderStore.placements)) : null),
    [folderListed, folderStore.placements],
  );
  // What the folder service placed for this viewer, plus anything created
  // since its list (a new document is Unfiled until someone files it).
  const folderDocuments = useMemo(
    () => (visibleIds ? drawn.filter((d) => visibleIds.has(d.id) || viewerIds.includes(d.createdBy)) : drawn),
    [drawn, visibleIds, viewerIds],
  );
  const folderStatus = useMemo(() => {
    const out: Record<string, 'pending' | 'moved'> = { ...status };
    for (const placement of Object.values(folderStore.placements)) if (placement.pending) out[placement.documentId] = 'pending';
    return out;
  }, [status, folderStore.placements]);
  const leafContext = useMemo(() => ({
    presence, status: folderStatus, currentUserId: identity?.userId, avatarUrls,
  }), [presence, folderStatus, identity?.userId, avatarUrls]);
  const folderTree = useMemo(() => folderTreeNodes({
    tree: folderStore.tree,
    placements: folderStore.placements,
    documents: folderDocuments,
    unfiledCount: folderStore.unfiledCount,
    query,
    sort: folderSort,
    leaf: (doc, parent) => documentLeafNode(doc, parent, leafContext),
    folder: (node: DocumentFolderNode, parent) => ({
      id: folderNodeId(node.id),
      parentId: parent,
      isDir: true,
      title: node.name,
      // A plain count: the group heading's ("SPRINT PLANNING 10"), or a
      // nested folder row's right edge, like a document's age.
      meta: node.count,
    }),
    unfiled: (count) => ({
      id: UNFILED,
      parentId: null,
      isDir: true,
      title: 'Unfiled',
      meta: count,
    }),
  }), [folderStore.tree, folderStore.placements, folderStore.unfiledCount, folderDocuments, query, folderSort, leafContext]);
  // Every folder starts open (the mockup's tree), once, when the list lands;
  // after that the reader's own opening and closing is kept.
  const [folderExpanded, setFolderExpanded] = useState<string[]>([]);
  const seededFolders = useRef(false);
  useEffect(() => {
    if (seededFolders.current || folderStore.loading || folderStore.folders.length === 0) return;
    seededFolders.current = true;
    // …except an "Archive" folder (older copies are kept, not shown) and a
    // folder that holds nothing but folded ones.
    setFolderExpanded(folderStore.folders.filter((f) => !folderStartsFolded(f, folderStore.folders)).map((f) => folderNodeId(f.id)));
  }, [folderStore.loading, folderStore.folders]);
  const toggleFolderExpanded = useCallback((id: string, open: boolean) => {
    setFolderExpanded((prev) => (open ? (prev.includes(id) ? prev : [...prev, id]) : prev.filter((x) => x !== id)));
  }, []);
  // `/documents?folder=<id>` — the editor head's folder path links here (R3.1).
  // The explorer switches to Folders, opens that folder and its ancestors, and
  // selects it. Applied once per link, so the reader can fold it again.
  const linkedFolderId = useMemo(() => new URLSearchParams(location.search).get('folder'), [location.search]);
  const appliedFolderLink = useRef<string | null>(null);
  useEffect(() => {
    if (!linkedFolderId || appliedFolderLink.current === linkedFolderId || folderStore.loading) return;
    const chain = folderChainNodeIds(folderStore.folders, linkedFolderId);
    if (chain.length === 0) return;
    appliedFolderLink.current = linkedFolderId;
    setQuickView(null);
    setGroupBy('folders');
    setFolderExpanded((prev) => [...prev, ...chain.filter((id) => !prev.includes(id))]);
  }, [linkedFolderId, folderStore.loading, folderStore.folders, setGroupBy]);
  const linkedFolderNode = linkedFolderId && !documentId ? folderNodeId(linkedFolderId) : undefined;
  const folderExpandedForQuery = useMemo(
    () => (query.trim() ? folderTree.filter((n) => n.isDir).map((n) => n.id) : null),
    [query, folderTree],
  );
  const reportFolderResult = useCallback((what: string, result: { ok: boolean; code?: string; message?: string }) => {
    if (result.ok) return;
    setFolderFailure(`${what} failed — ${result.message ?? result.code ?? 'no answer from the server'}.`);
  }, []);
  const moveToRealFolder = useCallback((documentId: string, folderId: string | null, position?: number) => {
    setFolderFailure(null);
    if (folderId) toggleFolderExpanded(folderNodeId(folderId), true);
    const title = documents.find((d) => d.id === documentId)?.title || 'Untitled document';
    void folderStore.moveDocument(documentId, folderId, position).then((r) => reportFolderResult(`Moving “${title}”`, r));
  }, [documents, folderStore, reportFolderResult, toggleFolderExpanded]);
  const handleFolderReorder = useCallback((id: string, targetParentId: string | null, index: number) => {
    const plan = planFolderMove(folderTree, folderStore.placements, id, targetParentId, index, positionBetween);
    if (plan) moveToRealFolder(plan.documentId, plan.folderId, plan.position);
  }, [folderTree, folderStore.placements, moveToRealFolder]);

  const recent = useMemo(() => recentDocuments(documents, activityEvents, viewerIds), [documents, activityEvents, viewerIds]);
  const shared = useMemo(() => sharedWithMe(documents, viewerIds, visibleIds), [documents, viewerIds, visibleIds]);
  const quickTree = useMemo(() => {
    if (!quickView) return [];
    const q = query.trim().toLowerCase();
    return (quickView === 'recent' ? recent : shared)
      .filter((d) => !q || (d.title || 'Untitled').toLowerCase().includes(q))
      .map((doc) => documentLeafNode(doc, null, leafContext));
  }, [quickView, recent, shared, query, leafContext]);

  // ---- Status (the Work column) --------------------------------------------
  // Owners who are offline still have names: the people directory (the dev
  // roster plus presence) is the base; the document list and live presence
  // refine it.
  const directory = usePeopleDirectory({ includeSelf: true });
  const people = useMemo(() => {
    const out: Record<string, { name: string; avatarUrl?: string }> = {};
    for (const person of directory) out[person.userId] = { name: person.displayName, ...(person.avatarUrl ? { avatarUrl: person.avatarUrl } : {}) };
    for (const d of documents) if (d.createdBy && d.createdByName) out[d.createdBy] = { name: d.createdByName };
    for (const user of roster?.presenceUsers ?? []) {
      const id = user.metadata?.userId;
      const name = user.metadata?.displayName;
      if (typeof id === 'string' && typeof name === 'string') {
        const avatarUrl = typeof user.metadata?.avatarUrl === 'string' ? user.metadata.avatarUrl : undefined;
        out[id] = { name, ...(avatarUrl ? { avatarUrl } : {}) };
      }
    }
    if (identity?.displayName) for (const id of viewerIds) out[id] = { ...out[id], name: identity.displayName };
    return out;
  }, [directory, documents, roster?.presenceUsers, identity?.displayName, viewerIds]);
  const workScope = useMemo(
    () => workScopeFor(documents, documentId, readPref(WORK_SCOPE_PREF)),
    [documents, documentId],
  );
  useEffect(() => {
    if (workScope) try { window.localStorage.setItem(WORK_SCOPE_PREF, workScope.scopeId); } catch { /* remembered next time, or not */ }
  }, [workScope]);
  const work = useWorkColumn({ enabled: groupBy === 'status', scope: workScope, documents, idToken, people });
  const titles = useMemo(
    () => Object.fromEntries(documents.map((d) => [d.id, d.title])) as Record<string, string>,
    [documents],
  );
  const feed = useMemo(
    () => activityForDocument(activityEvents, documentId, titles),
    [activityEvents, documentId, titles],
  );

  const openDocument = (id: string, extra: Record<string, string> = {}) => {
    if (id.startsWith('type:') || isFolderNodeId(id) || id === UNFILED) return; // a folder: the tree toggles it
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
  // In the Folders view "Move to" lists the real folders (R2.4) — the same
  // conditional move a drag onto the folder makes.
  const folderMoveSection = (doc: DocumentInfo): DropdownMenuSection['items'] => {
    const current = folderStore.folderOf(doc.id);
    const items = [
      ...folderMoveTargets(folderStore.tree)
        .filter((t) => t.folderId !== current)
        .map((t) => ({ label: t.label, onSelect: () => moveToRealFolder(doc.id, t.folderId) })),
      ...(current ? [{ label: 'Unfiled', description: 'Out of every folder', onSelect: () => moveToRealFolder(doc.id, null) }] : []),
    ];
    return items.length > 0 ? [{ label: 'Move to', submenu: [{ items, scroll: items.length > 10 }] }] : [];
  };
  const moveSection = (doc: DocumentInfo) => {
    if (groupBy === 'folders') return folderMoveSection(doc);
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

  const [folderDialog, setFolderDialog] = useState<{ mode: 'new' | 'rename'; folderId?: string; parentFolderId?: string | null; name: string; initial?: string } | null>(null);
  const commitFolderDialog = () => {
    const dialog = folderDialog;
    const name = dialog?.name.trim();
    setFolderDialog(null);
    if (!dialog || !name) return;
    setFolderFailure(null);
    if (dialog.mode === 'new') {
      void folderStore.createFolder({ name, parentFolderId: dialog.parentFolderId ?? null }).then((r) => {
        reportFolderResult(`Creating “${name}”`, r);
        if (r.ok && dialog.parentFolderId) toggleFolderExpanded(folderNodeId(dialog.parentFolderId), true);
      });
    } else if (dialog.folderId && name !== dialog.initial) {
      void folderStore.renameFolder(dialog.folderId, name).then((r) => reportFolderResult(`Renaming “${dialog.initial}”`, r));
    }
  };
  const folderRowMenu = (folderId: string): DropdownMenuSection[] | null => {
    const folder = folderStore.folders.find((f) => f.id === folderId);
    if (!folder) return null;
    return [{
      items: [
        { label: 'New folder inside…', onSelect: () => setFolderDialog({ mode: 'new', parentFolderId: folder.id, name: '' }) },
        { label: 'Rename…', onSelect: () => setFolderDialog({ mode: 'rename', folderId: folder.id, name: folder.name, initial: folder.name }) },
        ...(folder.count === 0 && !folderStore.folders.some((f) => f.parentFolderId === folder.id)
          ? [{ label: 'Delete folder', danger: true, onSelect: () => void folderStore.deleteFolder(folder.id).then((r) => reportFolderResult(`Deleting “${folder.name}”`, r)) }]
          : []),
      ],
    }];
  };

  // ---- Trash (soft delete) -------------------------------------------------
  // A trashed document is out of every list; here it can be opened (read) or
  // restored to the folder it was in. Nothing is ever deleted from here.
  const trashed = domain?.trashedDocuments ?? [];
  const [trashOpen, setTrashOpen] = useState(false);
  const restore = (doc: DocumentInfo) => {
    void folderStore.restoreDocuments([doc.id]).then((r) => {
      if (r.ok) toast?.(`Restored “${doc.title || 'Untitled'}”.`, { type: 'success' });
      else reportFolderResult(`Restoring “${doc.title || 'Untitled'}”`, r);
    });
  };
  const trashMenu = (id: string): DropdownMenuSection[] | null => {
    const doc = trashed.find((d) => d.id === id);
    if (!doc) return null;
    return [{ items: [
      { label: 'Restore', onSelect: () => restore(doc), 'data-testid': `explorer-trash-restore-${doc.id}` },
      { label: 'Open', onSelect: () => openDocument(doc.id) },
    ] }];
  };

  const rowMenu = (node: { id: string }): DropdownMenuSection[] | null => {
    const folderId = folderIdOfNode(node.id);
    if (folderId) return folderRowMenu(folderId);
    const doc = documents.find((d) => d.id === node.id);
    if (!doc) return null; // a type folder, or Unfiled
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

  const QUICK_RECENT = 'quick:recent';
  const QUICK_SHARED = 'quick:shared';
  // A plain list, no icons (the All documents mockup, WS-K): All documents,
  // then the two quick views.
  const quickItems = [
    { id: VIEW_ALL, label: 'All documents' },
    { id: QUICK_RECENT, label: 'Recent' },
    { id: QUICK_SHARED, label: 'Shared with me' },
  ];
  const onQuick = (id: string) => {
    if (id === QUICK_RECENT || id === QUICK_SHARED) {
      const next = id === QUICK_RECENT ? 'recent' : 'shared';
      setQuickView((v) => (v === next ? null : next));
      return;
    }
    setQuickView(null);
    openView(id);
  };
  const quickActive = quickView === 'recent' ? QUICK_RECENT : quickView === 'shared' ? QUICK_SHARED
    : activeView === VIEW_INBOX ? VIEW_INBOX
    // The whole list, unnarrowed: not while a folder or a document is picked.
    : activeView === VIEW_ALL && !documentId && !linkedFolderNode ? VIEW_ALL
    : null;

  const failures = [
    share.failure ? { id: 'share', text: share.failure, clear: share.clearFailure } : null,
    moveFailure ? { id: 'move', text: moveFailure, clear: () => setMoveFailure(null) } : null,
    folderFailure ? { id: 'folder', text: folderFailure, clear: () => setFolderFailure(null) } : null,
  ].filter((f): f is { id: string; text: string; clear: () => void } => f !== null);

  // ---- The rail: one StackedRail --------------------------------------------
  // Views, then the tree's root directories as groups (folders, or types),
  // Trash, then Manage. Everything under a root is a row; nested folders and
  // documents with children open in place. The test ids are the ones the
  // scripts and the visual audit key on: `explorer-folders-row-<id>`,
  // `explorer-documents-row-<id>`, `explorer-quick-row-<id>`.
  const railMode: 'quick' | 'folders' | 'types' = quickView ? 'quick' : groupBy === 'folders' ? 'folders' : 'types';
  const listTestId = railMode === 'quick' ? 'explorer-quick' : railMode === 'folders' ? 'explorer-folders' : 'explorer-documents';
  const railNodes: readonly ExplorerNode[] = railMode === 'quick' ? quickTree : railMode === 'folders' ? folderTree : tree;
  const openIds = useMemo(
    () => new Set(railMode === 'folders' ? (folderExpandedForQuery ?? folderExpanded) : railMode === 'types' ? (expandedForQuery ?? expanded) : []),
    [railMode, folderExpandedForQuery, folderExpanded, expandedForQuery, expanded],
  );
  const setNodeOpen = railMode === 'folders' ? toggleFolderExpanded : toggleExpanded;
  const childrenOf = useMemo(() => {
    const out = new Map<string | null, ExplorerNode[]>();
    for (const node of railNodes) {
      const list = out.get(node.parentId) ?? [];
      list.push(node);
      out.set(node.parentId, list);
    }
    return out;
  }, [railNodes]);
  const nodeById = useMemo(() => new Map(railNodes.map((n) => [n.id, n])), [railNodes]);
  const documentById = useMemo(() => new Map(documents.map((d) => [d.id, d])), [documents]);

  // Presence: a document row shows who is in it (the row's trailing slot); a
  // folder shows everyone under it only while folded (`railPresenceFor`).
  const presenceTrailing = (node: ExplorerNode, open: boolean): { trailing?: ReactNode } => {
    const users = railPresenceFor(node, childrenOf, open);
    return users.length > 0
      ? { trailing: <PresenceAvatars size={20} maxVisible={3} users={users} /> }
      : {};
  };

  // ---- Drag and drop (the rail passes it through; the rules are here) -------
  const dragMode: 'folders' | 'types' | null = railMode === 'folders' ? 'folders' : railMode === 'types' && updateDocumentMeta ? 'types' : null;
  // Held outside state: a render during dragstart can make the browser cancel
  // the drag mid-gesture.
  const dragRef = useRef<string | null>(null);
  const [dropHint, setDropHint] = useState<{ id: string; position: DropPosition } | null>(null);
  const canDropHere = (draggedId: string, targetId: string, position: DropPosition): boolean => {
    const dragged = nodeById.get(draggedId);
    const target = nodeById.get(targetId);
    if (!dragged || !target || dragged.id === target.id || dragged.isDir) return false;
    if (dragged.status === 'pending' || target.status === 'pending') return false;
    // Folders: into a folder (or Unfiled), or beside a filed document.
    if (dragMode === 'folders') return canDropFolderNode(dragged, target, position);
    // Types: into a type (re-types it) or a document (nests it), or beside a document.
    return position === 'into' || !target.isDir;
  };
  const dropOn = (targetId: string, position: DropPosition) => {
    const draggedId = dragRef.current;
    dragRef.current = null;
    setDropHint(null);
    if (!draggedId || !canDropHere(draggedId, targetId, position)) return;
    const plan = planDrop(railNodes, draggedId, targetId, position);
    if (!plan) return;
    if (dragMode === 'folders') handleFolderReorder(draggedId, plan.parentId, plan.index);
    else handleReorder(draggedId, plan.parentId, plan.index);
  };
  /** A row's (or, `whole`, a group heading's) drag wiring and `data-*`. */
  const dragFor = (node: ExplorerNode, whole: boolean): StackedRailDragProps => {
    const hint = dropHint?.id === node.id ? dropHint.position : undefined;
    const data: StackedRailDataAttributes = { 'data-node-id': node.id, 'data-status': node.status, 'data-drop': hint };
    if (!dragMode) return { data };
    const positionOf = (event: DragEvent<HTMLElement>): DropPosition => {
      if (whole) return 'into';
      const rect = event.currentTarget.getBoundingClientRect();
      return dropPositionIn(event.clientY - rect.top, rect.height);
    };
    const canDrag = canDragFolderNode(node) && node.status !== 'pending';
    return {
      data,
      draggable: canDrag,
      ...(canDrag ? {
        onDragStart: (event: DragEvent<HTMLElement>) => {
          dragRef.current = node.id;
          event.dataTransfer.effectAllowed = 'move';
          event.dataTransfer.setData('text/plain', node.id);
        },
      } : {}),
      onDragOver: (event) => {
        const draggedId = dragRef.current;
        if (!draggedId) return;
        const position = positionOf(event);
        if (!canDropHere(draggedId, node.id, position)) {
          if (hint) setDropHint(null);
          return;
        }
        event.preventDefault();
        event.dataTransfer.dropEffect = 'move';
        if (hint !== position) setDropHint({ id: node.id, position });
      },
      onDragLeave: () => setDropHint((h) => (h?.id === node.id ? null : h)),
      onDrop: (event) => {
        event.preventDefault();
        dropOn(node.id, positionOf(event));
      },
      onDragEnd: () => {
        dragRef.current = null;
        setDropHint(null);
      },
    };
  };

  /** The ⋯ for a row or a folder heading: the same sections as before. */
  const menuFor = (id: string, title: string, sections: DropdownMenuSection[] | null): ReactNode =>
    sections && sections.length > 0 ? (
      <DropdownMenu
        trigger={<MoreHorizontalIcon size={14} />}
        triggerLabel={`Actions for ${title}`}
        triggerTestId={`${listTestId}-menu-${id}`}
        triggerClassName="h-6 w-6 border-transparent px-0 py-0"
        align="end"
        sections={sections}
        data-testid={`${listTestId}-menu-panel-${id}`}
      />
    ) : undefined;

  const toRow = (node: ExplorerNode): StackedRailRow => {
    const kids = childrenOf.get(node.id) ?? [];
    const folderId = folderIdOfNode(node.id);
    const menu = menuFor(node.id, node.title, folderId ? folderRowMenu(folderId) : documentById.has(node.id) ? rowMenu(node) : null);
    return {
      id: node.id,
      label: node.title,
      ...(node.meta !== undefined ? { meta: node.meta } : {}),
      ...presenceTrailing(node, kids.length > 0 && openIds.has(node.id)),
      // A document opens; a folder row (no page of its own) opens and closes.
      ...(node.isDir ? {} : { onSelect: () => openDocument(node.id) }),
      ...(kids.length > 0 ? { children: kids.map(toRow), open: openIds.has(node.id), onToggle: (open: boolean) => setNodeOpen(node.id, open) } : {}),
      ...(node.status === 'pending' ? { pending: true } : {}),
      ...(menu ? { menu } : {}),
      testId: `${listTestId}-row-${node.id}`,
      ...dragFor(node, false),
    };
  };

  const viewsGroup: StackedRailGroup = {
    id: 'views',
    title: 'Views',
    collapsible: false,
    testId: 'explorer-views',
    rows: quickItems.map((item) => ({
      id: item.id,
      label: item.label,
      current: quickActive === item.id,
      onSelect: () => onQuick(item.id),
      testId: `explorer-views-row-${item.id}`,
    })),
  };
  // Templates and Data types: the last group, one switch away under Folders and Types.
  const manageGroup: StackedRailGroup = {
    id: 'manage',
    title: 'Manage',
    collapsible: false,
    testId: 'explorer-manage',
    rows: [
      { id: VIEW_TYPES, label: 'Templates' },
      { id: VIEW_DATA_TYPES, label: 'Data types' },
    ].map((item) => ({
      ...item,
      current: activeView === item.id,
      onSelect: () => openView(item.id),
      testId: `explorer-manage-row-${item.id}`,
    })),
  };
  const dirGroups: StackedRailGroup[] = (childrenOf.get(null) ?? []).filter((node) => node.isDir).map((node) => {
    const folderId = folderIdOfNode(node.id);
    // Groups have no row ⋯, so a root folder's menu (New folder inside…,
    // Rename…, Delete) is its heading action.
    const actions = folderId ? menuFor(node.id, node.title, folderRowMenu(folderId)) : undefined;
    return {
      id: node.id,
      title: node.title,
      ...(typeof node.meta === 'number' ? { count: node.meta } : {}),
      open: openIds.has(node.id),
      onToggle: (open: boolean) => setNodeOpen(node.id, open),
      ...presenceTrailing(node, openIds.has(node.id)),
      ...(actions ? { actions } : {}),
      rows: (childrenOf.get(node.id) ?? []).map(toRow),
      emptyLabel: 'No documents here.',
      testId: `${listTestId}-group-${node.id}`,
      ...dragFor(node, true),
    };
  });
  const searchEmpty = <span data-testid="explorer-search-empty">No documents match “{query.trim()}”.</span>;
  const statusGroup = (title: string, emptyLabel: ReactNode): StackedRailGroup => ({ id: 'status', title, collapsible: false, rows: [], emptyLabel, testId: `${listTestId}-status` });
  const bodyGroups: StackedRailGroup[] = railMode === 'quick'
    ? [{
        id: 'quick',
        title: quickView === 'recent' ? 'Recent' : 'Shared with me',
        collapsible: false,
        rows: quickTree.map(toRow),
        emptyLabel: (
          <span data-testid="explorer-quick-empty">
            {quickView === 'recent' ? 'Nothing you opened or edited yet.' : 'Nobody has shared a document with you.'}
          </span>
        ),
        testId: 'explorer-quick-group',
      }]
    : railMode === 'folders'
      ? folderStore.loading ? [statusGroup('Folders', 'Loading folders…')]
        : folderTree.length === 0 ? [statusGroup('Folders', query.trim() ? searchEmpty : 'Nothing here yet.')]
        : dirGroups
      : documents.length === 0 ? [statusGroup('Types', 'Nothing here yet.')]
        : tree.length === 0 ? [statusGroup('Types', searchEmpty)]
        : dirGroups;
  // A trashed document is out of every list; here it can be opened (read) or
  // restored. Collapsed until asked for.
  const trashGroup: StackedRailGroup[] = railMode !== 'quick' && trashed.length > 0 ? [{
    id: 'trash',
    title: 'Trash',
    count: trashed.length,
    open: trashOpen,
    onToggle: setTrashOpen,
    testId: 'explorer-trash',
    rows: trashed.map((doc) => {
      const age = formatCompactAge(doc.trashedAt);
      const menu = menuFor(doc.id, doc.title || 'Untitled', trashMenu(doc.id));
      return {
        id: doc.id,
        label: doc.title || 'Untitled',
        ...(age ? { meta: age } : {}),
        onSelect: () => openDocument(doc.id),
        ...(menu ? { menu } : {}),
        testId: `explorer-trash-list-row-${doc.id}`,
      };
    }),
  }] : [];
  // The ready marker the scripts wait on (`explorer-folders`, …) goes on the
  // rail once its tree is drawn, as it did when the tree was its own element.
  const railReady = railMode === 'folders' ? !folderStore.loading && folderTree.length > 0
    : railMode === 'types' ? tree.length > 0
    : quickTree.length > 0;

  const rail = (
    <>
      {failures.map((f) => (
        <Stack key={f.id} gap="none" className="px-3.5 pt-3">
          <Banner variant="error" data-testid={`explorer-${f.id}-failure`} onDismiss={f.clear}>{f.text}</Banner>
        </Stack>
      ))}
      {groupBy === 'status' ? (
        <WorkListColumn
          work={work}
          query={query}
          onQueryChange={setQuery}
          currentId={documentId}
          onOpen={(id) => openDocument(id)}
          canWrite={!!idToken}
        />
      ) : (
        <StackedRail
          aria-label="Documents"
          groups={[viewsGroup, ...bodyGroups, ...trashGroup, manageGroup]}
          selectedId={documentId ?? (railMode === 'folders' ? linkedFolderNode ?? null : null)}
          currentStyle="tint"
          // The drop cue and the landed flash, keyed on the rows' data-*. No
          // side padding: the rows carry the Org rail's own 3px edge + 14px
          // inset and span the rail edge to edge (2.407.33).
          className="pb-3 [&_[data-drop=after]]:shadow-[inset_0_-2px_0_0_var(--color-primary)] [&_[data-drop=before]]:shadow-[inset_0_2px_0_0_var(--color-primary)] [&_[data-drop=into]]:ring-1 [&_[data-drop=into]]:ring-inset [&_[data-drop=into]]:ring-primary [&_[data-status=moved]]:bg-success/10"
          data-testid={railReady ? listTestId : `${listTestId}-loading`}
        />
      )}
    </>
  );

  // The rail header's ⋯: folders, order, and the views the shelf does not hold.
  const railMenu: DropdownMenuSection[] = [
    ...(groupBy === 'folders' ? [{ items: [{ label: 'New folder…', onSelect: () => setFolderDialog({ mode: 'new', parentFolderId: null, name: '' }) }] }] : []),
    ...(groupBy === 'folders' ? [{
      label: 'Sort',
      items: ([['manual', 'Manual'], ['name', 'Name'], ['updated', 'Recently updated']] as const).map(([value, label]) => ({
        label, checked: folderSort === value, onSelect: () => setFolderSort(value),
      })),
    }] : []),
    // The views the mockup's rail has no strip for (WS-H): group by Folders,
    // Types or Status, here rather than as a tab row above the search.
    {
      label: 'View',
      items: GROUP_BY_OPTIONS.map(({ value, label }) => ({
        label, checked: groupBy === value, onSelect: () => { setQuickView(null); setGroupBy(value as RailGroupBy); },
      })),
    },
    {
      items: [
        { label: 'Inbox', ...(counts.inbox ? { trailing: String(counts.inbox) } : {}), onSelect: () => openView(VIEW_INBOX) },
        { label: 'All documents', description: 'The table', trailing: String(documents.length), onSelect: () => openView(VIEW_ALL) },
        { label: 'Notices', trailing: String(counts.notices), onSelect: () => openView(VIEW_NOTICES) },
      ],
    },
  ];
  const scopeFolderPath = useMemo(() => ({
    folders: folderStore.folders,
    folderOf: (id: string) => folderStore.placements[id]?.folderId ?? null,
  }), [folderStore.folders, folderStore.placements]);
  const railCount = groupBy === 'status'
    ? work.model.counts.work // the whole scope, as the Work tab; a filter narrows the list, not the count
    : folderListed ? folderStore.totalCount : documents.length;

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
  // The Run draft pane (WS-F), beside the workbench, for an open document.
  // Always for an open file (WS-H): the folded column's branch icon is how a
  // workflow run on this file is drafted, even before one exists.
  const isWorkItem = !!documentId && work.rows.some((row) => row.documentId === documentId);
  const runDraftPanel = useRunDraftPanel({
    documentId, idToken, always: groupBy === 'status' || !!documentId,
    targetLabel: isWorkItem ? 'For this work item' : 'For this document',
    documents,
    onOpenSource: (id: string) => openDocument(id),
  });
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
    // The conversation before the Run draft: the mockup's strip is chat, then branch.
    ...pagePanels.map((panel) => ({
      id: panel.id,
      label: panel.label,
      icon: panel.icon,
      ...(panel.badge ? { badge: panel.badge } : {}),
      ...(panel.chrome ? { chrome: panel.chrome } : {}),
      ...(panel.width ? { width: panel.width } : {}),
      // Only the dock: the page opens its content into it the moment this
      // tab is the one showing (see DocumentEditorPage), so there is no
      // "closed" state to explain and no second button to press.
      content: <div ref={dockRef(panel.id)} className="flex min-h-0 flex-1 flex-col" data-testid={`document-aside-dock-${panel.id}`} />,
    })),
    ...runDraftPanel,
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

  // A narrow window with a drawer-width panel open (the call's drawers) folds
  // the rail to its strip for as long as that lasts (PLAN §8 risk 8): the page
  // keeps its width instead of the title truncating. Temporary — the reader's
  // remembered choice is untouched, and unfolding by hand wins until the panel
  // closes.
  const [narrow, setNarrow] = useState(() => typeof window !== 'undefined' && window.matchMedia?.('(max-width: 1439px)').matches);
  useEffect(() => {
    const mq = typeof window !== 'undefined' ? window.matchMedia?.('(max-width: 1439px)') : undefined;
    if (!mq) return;
    const on = () => setNarrow(mq.matches);
    mq.addEventListener('change', on);
    return () => mq.removeEventListener('change', on);
  }, []);
  const activePagePanel = pagePanels.find((p) => p.id === resolvedActiveId);
  const drawerOpen = columnState !== 'collapsed' && !!activePagePanel?.width && activePagePanel.width !== 'default';
  const autoFold = narrow && drawerOpen;
  const [autoFoldOverridden, setAutoFoldOverridden] = useState(false);
  useEffect(() => { if (!autoFold) setAutoFoldOverridden(false); }, [autoFold]);
  const railShownCollapsed = railCollapsed || (autoFold && !autoFoldOverridden);
  const toggleRailShown = useCallback(() => {
    if (autoFold && !railCollapsed) { setAutoFoldOverridden((v) => !v); return; }
    toggleRail();
  }, [autoFold, railCollapsed, toggleRail]);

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
      roomy={groupBy === 'status'}
      data-testid="document-context-column"
    />
  );

  return (
    <ViewportFillRegion data-testid="document-explorer">
      <ExplorerLayout
        rail={rail}
        {...(groupBy === 'status' ? {
          header: (
            <ScopeHeaderBinding
              work={work}
              documents={documents}
              idToken={idToken}
              people={people}
              onOpen={(id) => openDocument(id)}
              // The Work rail has no ⋯ (the mockup): its View switch and the
              // other views ride on the scope header's ⋯, after the scope's own.
              menu={[
                ...(work.scope?.scopeDocId ? rowMenu({ id: work.scope.scopeDocId }) ?? [] : []),
                ...railMenu,
              ]}
              folderPath={scopeFolderPath}
            />
          ),
          railWidth: 'lg' as const,
          // The Org rail's width (SubNavLayout, 220px; ui-components 2.407.33).
        } : { railWidth: 'xs' as const })}
        // No search field here: search lives in the main column (WS-K, lane L2).
        // Templates and Data types are the rail's last group (Manage).
        {...(aside ? { aside } : {})}
        panePadding="none"
        // Beside at every width: the editor's composer is the window's last
        // row, so nothing may stack below the pane (library 2.365.0).
        asidePlacement="beside"
        railCollapsed={railShownCollapsed}
        onToggleRail={toggleRailShown}
        railLabel="the documents list"
        railTitle={groupBy === 'status' ? 'Work' : 'Documents'}
        railCount={railCount}
        railHeading={groupBy === 'status' ? 'prominent' : 'label'}
        railActions={
          <>
          <IconButton
            aria-label="New document"
            title="New document"
            size="sm"
            variant="ghost"
            icon={<PlusIcon />}
            onClick={chrome.openNewDocument}
            data-testid="new-document-btn"
            {...(groupBy === 'status' ? { className: 'text-primary' } : {})}
          />
          {groupBy !== 'status' && <DropdownMenu
            trigger={<MoreHorizontalIcon />}
            triggerLabel="More for the documents list"
            triggerTitle="More"
            triggerTestId="explorer-rail-menu"
            triggerClassName="border-transparent"
            align="end"
            sections={railMenu}
          />}
          </>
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
        open={folderDialog !== null}
        title={folderDialog?.mode === 'rename' ? 'Rename folder' : 'New folder'}
        confirmLabel={folderDialog?.mode === 'rename' ? 'Rename' : 'Create'}
        confirmDisabled={!folderDialog?.name.trim() || folderDialog.name.trim() === folderDialog.initial}
        onConfirm={commitFolderDialog}
        onCancel={() => setFolderDialog(null)}
      >
        <Input
          autoFocus
          aria-label="Folder name"
          value={folderDialog?.name ?? ''}
          onChange={(event) => setFolderDialog((d) => (d ? { ...d, name: event.target.value } : d))}
          onKeyDown={(event) => { if (event.key === 'Enter') { event.preventDefault(); commitFolderDialog(); } }}
          data-testid="explorer-folder-name-input"
        />
      </ConfirmDialog>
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
