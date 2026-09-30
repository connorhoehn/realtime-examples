// frontend/src/components/doc-editor/explorer/folderTreeModel.ts
//
// The Folders view of the explorer rail (documents-folders R2): real folder
// records from `useDocumentFolders()` as a flat node list the explorer draws
// with `StackedRail` (root folders become its groups), each document under the
// folder it is placed in, and "Unfiled" last for documents in no folder (R1.4:
// a group in the tree, not a folder record — nothing is written to make it).
//
// Counts are the platform's (`count` includes sub-folders, per viewer, R1.3);
// nothing is counted here from a partial page. Pure, so it is testable
// without a socket.

import type { DocumentFolderNode, DocumentFolderPlacement } from '@connorhoehn/realtime-modules/client';
import type { DocumentInfo } from '../DocumentListPage';

/** Someone else in a document, as `PresenceAvatars` draws them. */
export interface RailPresence {
  id: string;
  name: string;
  color?: string;
  idle?: boolean;
  avatarUrl?: string;
}

/**
 * One entry of the explorer's tree, flat (`parentId` links it up). A root
 * directory is a `StackedRail` group; everything under it is a row. Pure data:
 * no icons, no nodes — the explorer decides how it is drawn.
 */
export interface ExplorerNode {
  id: string;
  parentId: string | null;
  isDir?: boolean;
  title: string;
  /** A count (folders) or a compact age (documents: "3h"). */
  meta?: number | string;
  /** A move in flight (`pending`) or just landed (`moved`). */
  status?: 'pending' | 'moved';
  /** Who else is in this document (never the viewer). */
  presence?: RailPresence[];
}

/**
 * Who a rail entry shows at its right edge (`StackedRailRow.trailing`, or a
 * folder group's heading). A document shows who is in it, open or folded. A
 * folder (a root group or a nested folder row) shows everyone in any document
 * under it, once each, but only while it is folded: open, its document rows
 * already show them, so nothing is shown twice and nothing is lost.
 */
export function railPresenceFor(
  node: ExplorerNode,
  childrenOf: ReadonlyMap<string | null, readonly ExplorerNode[]>,
  open: boolean,
): RailPresence[] {
  if (!node.isDir) return node.presence ?? [];
  if (open) return [];
  const out = new Map<string, RailPresence>();
  const walk = (parentId: string, depth: number) => {
    if (depth > 32) return;
    for (const child of childrenOf.get(parentId) ?? []) {
      for (const user of child.presence ?? []) if (!out.has(user.id)) out.set(user.id, user);
      walk(child.id, depth + 1);
    }
  };
  walk(node.id, 0);
  return [...out.values()];
}

/** Where a drop lands relative to the row under the pointer. */
export type DropPosition = 'before' | 'after' | 'into';

export const UNFILED = 'folders:unfiled';
export const folderNodeId = (folderId: string) => `folder:${folderId}`;
export const isFolderNodeId = (id: string) => id.startsWith('folder:');
export const folderIdOfNode = (id: string): string | null => (isFolderNodeId(id) ? id.slice('folder:'.length) : null);

/** A folder that starts folded in the tree: kept, not current ("Archive", "Archived"). */
export const isArchiveFolderName = (name: string) => /^archived?$/i.test(name.trim());

/**
 * Whether a folder starts folded: an Archive, or a folder that holds nothing
 * current — no documents of its own and only folders that start folded
 * (a "Research" holding just its Archive). WS-H: the mockup's Research row.
 * Opening it is the reader's; this is only the first paint.
 */
export function folderStartsFolded(
  folder: { id: string; name: string; directCount: number },
  folders: readonly { id: string; name: string; parentFolderId: string | null; directCount: number }[],
  seen: Set<string> = new Set(),
): boolean {
  if (isArchiveFolderName(folder.name)) return true;
  if (seen.has(folder.id)) return false;
  seen.add(folder.id);
  const children = folders.filter((f) => f.parentFolderId === folder.id);
  return folder.directCount === 0 && children.length > 0 && children.every((c) => folderStartsFolded(c, folders, seen));
}

/**
 * The tree node ids to expand so `folderId` shows: the folder itself and every
 * ancestor, nearest first. Empty for a folder the viewer cannot see. Stops on a
 * cycle rather than looping (the service refuses cycles; this is belt and braces).
 */
export function folderChainNodeIds(
  folders: readonly { id: string; parentFolderId?: string | null }[],
  folderId: string,
): string[] {
  const byId = new Map(folders.map((f) => [f.id, f]));
  const chain: string[] = [];
  for (let id: string | null | undefined = folderId; id && byId.has(id) && !chain.includes(folderNodeId(id)); id = byId.get(id)?.parentFolderId) {
    chain.push(folderNodeId(id));
  }
  return chain;
}

export type FolderSort = 'manual' | 'name' | 'updated';

export interface FolderTreeInput {
  tree: readonly DocumentFolderNode[];
  placements: Readonly<Record<string, DocumentFolderPlacement>>;
  documents: readonly DocumentInfo[];
  unfiledCount: number;
  query?: string;
  sort?: FolderSort;
  /** A document row, built by the host (presence, meta). */
  leaf: (doc: DocumentInfo, parentNodeId: string) => ExplorerNode;
  /** A folder row, built by the host (count). */
  folder: (folder: DocumentFolderNode, parentNodeId: string | null) => ExplorerNode;
  /** The Unfiled row, drawn by the host. `count` is what the platform said. */
  unfiled: (count: number) => ExplorerNode;
}

function orderDocs(docs: DocumentInfo[], sort: FolderSort, placements: FolderTreeInput['placements']): DocumentInfo[] {
  const copy = [...docs];
  if (sort === 'name') return copy.sort((a, b) => (a.title || 'Untitled').localeCompare(b.title || 'Untitled'));
  if (sort === 'updated') return copy.sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
  return copy.sort((a, b) => {
    const pa = placements[a.id]?.position ?? Number.POSITIVE_INFINITY;
    const pb = placements[b.id]?.position ?? Number.POSITIVE_INFINITY;
    if (pa !== pb) return pa - pb;
    return b.updatedAt.localeCompare(a.updatedAt);
  });
}

/**
 * Folder rows, then document rows, in tree order. A query keeps matching
 * documents and the folders on the way to them, and drops empty branches.
 */
export function folderTreeNodes(input: FolderTreeInput): ExplorerNode[] {
  const q = (input.query ?? '').trim().toLowerCase();
  const sort = input.sort ?? 'manual';
  const matches = (doc: DocumentInfo) => !q || (doc.title || 'Untitled').toLowerCase().includes(q);
  const byFolder = new Map<string | null, DocumentInfo[]>();
  for (const doc of input.documents) {
    const folderId = input.placements[doc.id]?.folderId ?? null;
    if (!matches(doc)) continue;
    const list = byFolder.get(folderId) ?? [];
    list.push(doc);
    byFolder.set(folderId, list);
  }
  const known = new Set<string>();
  const collect = (nodes: readonly DocumentFolderNode[]) => nodes.forEach((n) => { known.add(n.id); collect(n.children); });
  collect(input.tree);
  // A placement naming a folder this viewer cannot see (or that has not
  // arrived yet) must not lose the document: it shows under Unfiled.
  for (const [folderId, docs] of [...byFolder.entries()]) {
    if (folderId !== null && !known.has(folderId)) {
      byFolder.set(null, [...(byFolder.get(null) ?? []), ...docs]);
      byFolder.delete(folderId);
    }
  }

  const hasMatch = (node: DocumentFolderNode): boolean =>
    (byFolder.get(node.id)?.length ?? 0) > 0 || node.children.some(hasMatch);

  const out: ExplorerNode[] = [];
  const walk = (node: DocumentFolderNode, parentNodeId: string | null) => {
    if (q && !hasMatch(node)) return;
    const id = folderNodeId(node.id);
    out.push(input.folder(node, parentNodeId));
    for (const child of node.children) walk(child, id);
    for (const doc of orderDocs(byFolder.get(node.id) ?? [], sort, input.placements)) out.push(input.leaf(doc, id));
  };
  for (const root of input.tree) walk(root, null);

  const loose = orderDocs(byFolder.get(null) ?? [], sort, input.placements);
  if (loose.length > 0 || (!q && input.unfiledCount > 0)) {
    out.push(input.unfiled(q ? loose.length : input.unfiledCount));
    for (const doc of loose) out.push(input.leaf(doc, UNFILED));
  }
  return out;
}

/** Documents are dragged; folders move from their menu. */
export function canDragFolderNode(node: ExplorerNode): boolean {
  return !node.isDir;
}

/** Into a folder (or Unfiled), or beside a document inside one. */
export function canDropFolderNode(dragged: ExplorerNode, target: ExplorerNode, position: DropPosition): boolean {
  if (dragged.isDir) return false;
  if (position === 'into') return !!target.isDir;
  return !target.isDir && target.parentId !== null;
}

export interface PlannedFolderMove {
  documentId: string;
  folderId: string | null;
  position: number;
}

/**
 * Turns a drop (target parent + sibling index, see `planDrop`) into a
 * `moveDocument` call, or `null` when nothing changes. `nodes` is the tree as
 * drawn; `positionBetween` is realtime-modules' (injected so this stays pure).
 */
export function planFolderMove(
  nodes: readonly ExplorerNode[],
  placements: Readonly<Record<string, DocumentFolderPlacement>>,
  documentId: string,
  targetParentNodeId: string | null,
  index: number,
  positionBetween: (before?: number | null, after?: number | null) => number,
): PlannedFolderMove | null {
  if (targetParentNodeId === null) return null;
  const folderId = targetParentNodeId === UNFILED ? null : folderIdOfNode(targetParentNodeId);
  if (folderId === null && targetParentNodeId !== UNFILED) return null; // onto a document: not a place
  const children = nodes.filter((n) => n.parentId === targetParentNodeId && n.id !== documentId);
  const at = Math.max(0, Math.min(index, children.length));
  const prev = children[at - 1];
  const next = children[at];
  const posOf = (n: ExplorerNode | undefined) => (n && !n.isDir ? placements[n.id]?.position ?? null : null);
  const current = placements[documentId];
  const sameFolder = (current?.folderId ?? null) === folderId;
  if (sameFolder) {
    const siblings = nodes.filter((n) => n.parentId === targetParentNodeId);
    const was = siblings.findIndex((n) => n.id === documentId);
    if (was === at) return null;
  }
  return { documentId, folderId, position: positionBetween(posOf(prev), posOf(next)) };
}

/**
 * Where a drop on `targetId` at `position` lands, as (target parent, sibling
 * index) — the arithmetic `TreeView` did before the rail became a
 * `StackedRail` (whose drag is pass-through). `into` appends as the target's
 * last child; `before` / `after` take the target's slot among its siblings,
 * the dragged node left out. `null` for a drop onto itself or into its own
 * subtree (that would orphan it), or on a node that is not drawn.
 */
export function planDrop(
  nodes: readonly ExplorerNode[],
  draggedId: string,
  targetId: string,
  position: DropPosition,
): { parentId: string | null; index: number } | null {
  if (draggedId === targetId) return null;
  const byId = new Map(nodes.map((n) => [n.id, n]));
  const target = byId.get(targetId);
  if (!target) return null;
  const seen = new Set<string>();
  for (let cursor: ExplorerNode | undefined = target; cursor?.parentId && !seen.has(cursor.id); cursor = byId.get(cursor.parentId)) {
    seen.add(cursor.id);
    if (cursor.parentId === draggedId) return null;
  }
  if (position === 'into') {
    return { parentId: targetId, index: nodes.filter((n) => n.parentId === targetId && n.id !== draggedId).length };
  }
  const siblings = nodes.filter((n) => n.parentId === target.parentId && n.id !== draggedId).map((n) => n.id);
  const at = siblings.indexOf(targetId);
  if (at === -1) return null;
  return { parentId: target.parentId, index: position === 'before' ? at : at + 1 };
}

/** Top third: before; bottom third: after; the middle: into. */
export function dropPositionIn(offsetY: number, height: number): DropPosition {
  if (offsetY < height / 3) return 'before';
  if (offsetY > (height * 2) / 3) return 'after';
  return 'into';
}

/** Every folder as a "Move to" target, with its path ("Sprint planning / Meetings"). */
export function folderMoveTargets(tree: readonly DocumentFolderNode[]): Array<{ folderId: string; label: string }> {
  const out: Array<{ folderId: string; label: string }> = [];
  const walk = (node: DocumentFolderNode, path: string[]) => {
    const here = [...path, node.name];
    out.push({ folderId: node.id, label: here.join(' / ') });
    node.children.forEach((c) => walk(c, here));
  };
  tree.forEach((n) => walk(n, []));
  return out;
}

// ---------------------------------------------------------------------------
// Quick views (R2.2)
// ---------------------------------------------------------------------------

interface ActivityLike {
  eventType: string;
  detail: Record<string, unknown>;
  timestamp: string;
  userId?: string;
}

/**
 * Documents the viewer opened or edited, newest first: their own activity on
 * a document (the activity bus), then documents they created, by last change.
 * A document appears once, at its newest touch.
 */
export function recentDocuments(
  documents: readonly DocumentInfo[],
  events: readonly ActivityLike[],
  viewerIds: readonly string[],
  limit = 12,
): DocumentInfo[] {
  const me = new Set(viewerIds.filter(Boolean));
  const byId = new Map(documents.map((d) => [d.id, d]));
  const touched = new Map<string, string>();
  for (const e of events) {
    const id = e.detail['documentId'];
    if (typeof id !== 'string' || !byId.has(id) || !e.userId || !me.has(e.userId)) continue;
    if ((touched.get(id) ?? '') < e.timestamp) touched.set(id, e.timestamp);
  }
  for (const d of documents) {
    if (!me.has(d.createdBy)) continue;
    if ((touched.get(d.id) ?? '') < d.updatedAt) touched.set(d.id, d.updatedAt);
  }
  return [...touched.entries()]
    .sort((a, b) => b[1].localeCompare(a[1]))
    .slice(0, limit)
    .map(([id]) => byId.get(id)!);
}

/**
 * Documents someone else owns that the viewer may read. `visible` is the
 * folder service's per-viewer view (every document it placed for this viewer
 * passed the document policy's `read`); the gateway's documents list alone is
 * not filtered per viewer, so without it only ownership is known. Newest first.
 */
export function sharedWithMe(
  documents: readonly DocumentInfo[],
  viewerIds: readonly string[],
  visible?: ReadonlySet<string> | null,
): DocumentInfo[] {
  const me = new Set(viewerIds.filter(Boolean));
  return documents
    .filter((d) => d.createdBy && d.createdBy !== 'unknown' && !me.has(d.createdBy) && (!visible || visible.has(d.id)))
    .sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
}
