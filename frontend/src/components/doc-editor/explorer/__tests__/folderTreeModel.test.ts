import { describe, expect, it } from 'vitest';
import { positionBetween, type DocumentFolderNode, type DocumentFolderPlacement } from '@connorhoehn/realtime-modules/client';
import type { ExplorerNode } from '../folderTreeModel';
import {
  UNFILED,
  canDropFolderNode,
  dropPositionIn,
  planDrop,
  folderChainNodeIds,
  isArchiveFolderName,
  folderStartsFolded,
  folderMoveTargets,
  folderNodeId,
  folderTreeNodes,
  planFolderMove,
  recentDocuments,
  sharedWithMe,
} from '../folderTreeModel';
import type { DocumentInfo } from '../../DocumentListPage';

const doc = (id: string, extra: Partial<DocumentInfo> = {}): DocumentInfo => ({
  id, title: id, type: 'page', status: 'draft', createdBy: 'dev-connor',
  createdAt: '2026-09-01T00:00:00Z', updatedAt: '2026-09-20T00:00:00Z', icon: '', ...extra,
});
const folder = (id: string, name: string, children: DocumentFolderNode[] = [], extra: Partial<DocumentFolderNode> = {}): DocumentFolderNode => ({
  id, name, parentFolderId: null, position: 1, createdBy: 'dev-connor', createdAt: '', updatedAt: '', version: 1,
  count: 0, directCount: 0, depth: 0, children, documentIds: [], ...extra,
});
const place = (documentId: string, folderId: string | null, position: number): DocumentFolderPlacement => ({ documentId, folderId, position, version: 1 });

const tree = [folder('sp', 'Sprint planning', [folder('mt', 'Meetings', [], { parentFolderId: 'sp', count: 2 })], { count: 3 }), folder('rs', 'Research', [], { count: 0 })];
const placements = { a: place('a', 'mt', 2), b: place('b', 'mt', 1), c: place('c', 'sp', 1), d: place('d', null, 1) };
const docs = [doc('a'), doc('b'), doc('c'), doc('d'), doc('e')];
const build = (query = '') => folderTreeNodes({
  tree, placements, documents: docs, unfiledCount: 2, query,
  leaf: (d, parent) => ({ id: d.id, parentId: parent, title: d.title }),
  folder: (f, parent) => ({ id: folderNodeId(f.id), parentId: parent, isDir: true, title: `${f.name} ${f.count}` }),
  unfiled: (count) => ({ id: UNFILED, parentId: null, isDir: true, title: `Unfiled ${count}` }),
});

describe('folderTreeNodes', () => {
  it('draws real folders with the platform counts, documents by position, then Unfiled', () => {
    expect(build().map((n) => `${n.parentId ?? '-'}>${n.title}`)).toEqual([
      '->Sprint planning 3', 'folder:sp>Meetings 2', 'folder:mt>b', 'folder:mt>a', 'folder:sp>c', '->Research 0', '->Unfiled 2', `${UNFILED}>d`, `${UNFILED}>e`,
    ]);
  });
  it('under a query keeps matches and the folders on the way, and drops empty branches', () => {
    expect(build('a').map((n) => n.title)).toEqual(['Sprint planning 3', 'Meetings 2', 'a']);
  });
});

describe('planFolderMove', () => {
  const nodes = build();
  it('files a document into a folder, positioned between its new neighbours', () => {
    const plan = planFolderMove(nodes, placements, 'd', folderNodeId('mt'), 1, positionBetween)!;
    expect(plan.folderId).toBe('mt');
    expect(plan.position).toBeGreaterThan(1);
    expect(plan.position).toBeLessThan(2);
  });
  it('moves to Unfiled, and writes nothing for a drop that changes nothing or is not a place', () => {
    expect(planFolderMove(nodes, placements, 'a', UNFILED, 0, positionBetween)?.folderId).toBeNull();
    expect(planFolderMove(nodes, placements, 'b', folderNodeId('mt'), 0, positionBetween)).toBeNull();
    expect(planFolderMove(nodes, placements, 'b', null, 0, positionBetween)).toBeNull();
    expect(planFolderMove(nodes, placements, 'b', 'c', 0, positionBetween)).toBeNull();
  });
  it('drops only into folders or beside filed documents', () => {
    const f: ExplorerNode = { id: 'folder:x', parentId: null, isDir: true, title: 'x' };
    const d: ExplorerNode = { id: 'd', parentId: 'folder:x', title: 'd' };
    expect(canDropFolderNode(d, f, 'into')).toBe(true);
    expect(canDropFolderNode(d, d, 'into')).toBe(false);
    expect(canDropFolderNode(d, f, 'before')).toBe(false);
    expect(canDropFolderNode(f, f, 'into')).toBe(false);
  });
  it('lists every folder by path for "Move to"', () => {
    expect(folderMoveTargets(tree).map((t) => t.label)).toEqual(['Sprint planning', 'Sprint planning / Meetings', 'Research']);
  });
});

describe('planDrop — what a drop on the rail means', () => {
  const nodes = build();
  it('into a folder appends; before/after take the target slot among its siblings, the dragged one left out', () => {
    expect(planDrop(nodes, 'd', folderNodeId('mt'), 'into')).toEqual({ parentId: folderNodeId('mt'), index: 2 });
    expect(planDrop(nodes, 'd', 'a', 'before')).toEqual({ parentId: folderNodeId('mt'), index: 1 });
    expect(planDrop(nodes, 'd', 'a', 'after')).toEqual({ parentId: folderNodeId('mt'), index: 2 });
    // b is at 0 among [b, a]; dropped after a it lands last (index 1 without itself).
    expect(planDrop(nodes, 'b', 'a', 'after')).toEqual({ parentId: folderNodeId('mt'), index: 1 });
  });
  it('refuses a drop on itself, into its own subtree, or on a node that is not drawn', () => {
    expect(planDrop(nodes, 'a', 'a', 'into')).toBeNull();
    expect(planDrop(nodes, folderNodeId('sp'), folderNodeId('mt'), 'into')).toBeNull();
    expect(planDrop(nodes, 'a', 'gone', 'before')).toBeNull();
  });
  it('splits a row into thirds', () => {
    expect(dropPositionIn(2, 32)).toBe('before');
    expect(dropPositionIn(16, 32)).toBe('into');
    expect(dropPositionIn(30, 32)).toBe('after');
  });
});

describe('quick views', () => {
  const list = [doc('mine', { updatedAt: '2026-09-10T00:00:00Z' }), doc('theirs', { createdBy: 'dev-alice', updatedAt: '2026-09-21T00:00:00Z' }), doc('hidden', { createdBy: 'dev-bob' })];
  it('Recent: the viewer’s own activity and documents, newest touch first, once each', () => {
    const events = [
      { eventType: 'doc:edit', detail: { documentId: 'theirs' }, timestamp: '2026-09-22T00:00:00Z', userId: 'dev-connor' },
      { eventType: 'doc:edit', detail: { documentId: 'hidden' }, timestamp: '2026-09-23T00:00:00Z', userId: 'dev-alice' },
    ];
    expect(recentDocuments(list, events, ['dev-connor']).map((d) => d.id)).toEqual(['theirs', 'mine']);
  });
  it('Shared with me: other owners, limited to what the folder service says this viewer may read', () => {
    expect(sharedWithMe(list, ['dev-connor']).map((d) => d.id)).toEqual(['theirs', 'hidden']);
    expect(sharedWithMe(list, ['dev-connor'], new Set(['mine', 'theirs'])).map((d) => d.id)).toEqual(['theirs']);
  });
});

describe('folderChainNodeIds (the ?folder=<id> link)', () => {
  const folders = [
    { id: 'sprint', parentFolderId: null },
    { id: 'meetings', parentFolderId: 'sprint' },
    { id: 'loop-a', parentFolderId: 'loop-b' },
    { id: 'loop-b', parentFolderId: 'loop-a' },
  ];
  it('opens the folder and every ancestor, nearest first', () => {
    expect(folderChainNodeIds(folders, 'meetings')).toEqual([folderNodeId('meetings'), folderNodeId('sprint')]);
    expect(folderChainNodeIds(folders, 'sprint')).toEqual([folderNodeId('sprint')]);
  });
  it('is empty for a folder the viewer cannot see, and stops on a cycle', () => {
    expect(folderChainNodeIds(folders, 'hidden')).toEqual([]);
    expect(folderChainNodeIds(folders, 'loop-a')).toEqual([folderNodeId('loop-a'), folderNodeId('loop-b')]);
  });
});

describe('isArchiveFolderName', () => {
  it('folds Archive / Archived, not other folders', () => {
    expect(isArchiveFolderName('Archive')).toBe(true);
    expect(isArchiveFolderName(' archived ')).toBe(true);
    expect(isArchiveFolderName('Archive notes')).toBe(false);
    expect(isArchiveFolderName('Meetings')).toBe(false);
  });
});

describe('folderStartsFolded', () => {
  const f = (id: string, name: string, parentFolderId: string | null, directCount: number) => ({ id, name, parentFolderId, directCount });
  const all = [
    f('research', 'Research', null, 0), f('r-arch', 'Archive', 'research', 6),
    f('audit', 'Audit Renderers', null, 3), f('a-arch', 'Archive', 'audit', 12),
    f('empty', 'Empty', null, 0),
  ];
  it('folds an Archive and a folder holding only folded folders, not one with documents of its own', () => {
    expect(folderStartsFolded(all[1]!, all)).toBe(true);
    expect(folderStartsFolded(all[0]!, all)).toBe(true);
    expect(folderStartsFolded(all[2]!, all)).toBe(false);
    expect(folderStartsFolded(all[4]!, all)).toBe(false);
  });
});
