// The two derivations the explorer's rail and aside are built from. The frame
// itself is ui-components' `ExplorerLayout` and is tested there.
import { describe, expect, it } from 'vitest';
import { selectedDocumentId, activityForDocument, documentTreeNodes, filterDocumentsForQuery, planMove } from '../DocumentExplorer';
import { railPresenceFor, type ExplorerNode } from '../folderTreeModel';
import type { DocumentInfo } from '../../DocumentListPage';
import type { ActivityEvent } from '../../../../hooks/useActivityBus';

const doc = (over: Partial<DocumentInfo>): DocumentInfo => ({
  id: 'd',
  title: 'Doc',
  type: 'Bug Report',
  status: 'draft',
  createdBy: 'u',
  createdAt: '2026-09-01T00:00:00Z',
  updatedAt: '2026-09-01T00:00:00Z',
  icon: '📄',
  ...over,
});

describe('documentTreeNodes', () => {
  it('groups by type, most recent first, with untyped documents in their own folder at the end', () => {
    const nodes = documentTreeNodes(
      [
        doc({ id: '1', title: 'Old bug', type: 'Bug Report', updatedAt: '2026-09-01T00:00:00Z' }),
        doc({ id: '2', title: 'New bug', type: 'Bug Report', updatedAt: '2026-09-08T00:00:00Z' }),
        doc({ id: '3', title: 'Loose', type: '' }),
        doc({ id: '4', title: 'Agenda', type: 'Meeting Notes' }),
      ],
      {},
    );
    expect(nodes.map((n) => n.id)).toEqual(['type:Bug Report', '2', '1', 'type:Meeting Notes', '4', 'type:__untyped', '3']);
    expect(nodes.find((n) => n.id === 'type:__untyped')?.title).toBe('Untyped');
    expect(nodes.find((n) => n.id === '2')?.parentId).toBe('type:Bug Report');
  });

  it('marks a document somebody is in, and only that one', () => {
    const nodes = documentTreeNodes([doc({ id: '1' }), doc({ id: '2' })], {
      '1': [{ userId: 'x', displayName: 'X', color: '#000' } as never],
    });
    expect(nodes.find((n) => n.id === '1')?.presence?.map((u) => u.name)).toEqual(['X']);
    expect(nodes.find((n) => n.id === '2')?.presence).toBeUndefined();
  });
});

describe('activityForDocument', () => {
  const ev = (over: Partial<ActivityEvent>): ActivityEvent => ({
    id: 'e',
    eventType: 'document:comment',
    detail: { documentId: 'd1' },
    timestamp: new Date().toISOString(),
    displayName: 'Ana',
    source: 'remote',
    ...over,
  });

  it('narrows to one document when one is open, and to document events otherwise', () => {
    const events = [
      ev({ id: 'a', detail: { documentId: 'd1' } }),
      ev({ id: 'b', detail: { documentId: 'd2' } }),
      ev({ id: 'c', detail: {} }),
    ];
    expect(activityForDocument(events, 'd1', {}).map((i) => i.id)).toEqual(['a']);
    expect(activityForDocument(events, null, {}).map((i) => i.id)).toEqual(['a', 'b']);
  });

  it('names the document from the title lookup, and says "a document" until it can', () => {
    const items = activityForDocument([ev({ id: 'a', detail: { documentId: 'd1' } }), ev({ id: 'b', detail: { documentId: 'zz' } })], null, { d1: 'Q3 plan' });
    expect(items[0]!.subject).toBe('Q3 plan');
    expect(items[1]!.subject).toBe('a document');
    expect(items[0]!.actor).toBe('Ana');
  });
});

describe('documentTreeNodes — nesting', () => {
  it('nests by parentId under the type folder, ordered by position, and treats an unknown parent as a root', () => {
    const nodes = documentTreeNodes(
      [
        doc({ id: 'root', title: 'Root', type: 'T', position: 0 }),
        doc({ id: 'c2', title: 'Child two', type: 'T', parentId: 'root', position: 2 }),
        doc({ id: 'c1', title: 'Child one', type: 'T', parentId: 'root', position: 1 }),
        doc({ id: 'orphan', title: 'Orphan', type: 'T', parentId: 'gone', position: 5 }),
      ],
      {},
    );
    expect(nodes.map((n) => `${n.id}<${n.parentId}`)).toEqual([
      'type:T<null', 'root<type:T', 'c1<root', 'c2<root', 'orphan<type:T',
    ]);
    // The folder counts every document of the type, nested or not.
    expect(nodes[0]!.meta).toBe(4);
  });

  it('carries a row status through', () => {
    const nodes = documentTreeNodes([doc({ id: 'a' })], {}, { a: 'pending' });
    expect(nodes.find((n) => n.id === 'a')?.status).toBe('pending');
  });
});

describe('planMove', () => {
  const docs = [
    doc({ id: 'a', type: 'Bug Report', position: 0 }),
    doc({ id: 'b', type: 'Bug Report', position: 1 }),
    doc({ id: 'b1', type: 'Bug Report', parentId: 'b', position: 0 }),
    doc({ id: 'm', type: 'Meeting Notes', position: 0 }),
  ];

  it('nests under a document, taking its type', () => {
    expect(planMove(docs, 'm', 'b', 0)).toEqual({ parentId: 'b', position: 0, type: 'Bug Report' });
    // Same type: no re-type written.
    expect(planMove(docs, 'a', 'b', 1)).toEqual({ parentId: 'b', position: 1 });
  });

  it('re-types onto a type folder and makes the document a root there', () => {
    expect(planMove(docs, 'b1', 'type:Meeting Notes', 0)).toEqual({ parentId: null, position: 0, type: 'Meeting Notes' });
    expect(planMove(docs, 'a', 'type:__untyped', 0)).toEqual({ parentId: null, position: 0, type: '' });
  });

  it('writes nothing for a drop that changes nothing, or that cannot be a place', () => {
    expect(planMove(docs, 'a', 'type:Bug Report', 0)).toBeNull(); // already there
    expect(planMove(docs, 'b1', 'b', 0)).toBeNull();               // already there
    expect(planMove(docs, 'a', null, 0)).toBeNull();               // between folders
    expect(planMove(docs, 'b', 'b', 0)).toBeNull();                // onto itself
  });

  it('refuses to land under its own descendant', () => {
    expect(planMove(docs, 'b', 'b1', 0)).toBeNull();
  });
});

describe('filterDocumentsForQuery', () => {
  const docs = [
    doc({ id: 'root', title: 'Checkout service', type: 'T' }),
    doc({ id: 'child', title: 'Payment retries', type: 'T', parentId: 'root' }),
    doc({ id: 'other', title: 'Onboarding', type: 'U' }),
  ];
  it('keeps every match and its ancestors, case-insensitively, and nothing else', () => {
    expect(filterDocumentsForQuery(docs, 'RETRIES').map((d) => d.id)).toEqual(['root', 'child']);
    expect(filterDocumentsForQuery(docs, 'onboard').map((d) => d.id)).toEqual(['other']);
  });
  it('keeps everything for an empty or blank query', () => {
    expect(filterDocumentsForQuery(docs, '  ')).toBe(docs);
  });
});


describe('document collaborators in the rail', () => {
  it('hides self across tabs and keeps one entry per other backend identity (drawn on the document row)', () => {
    const presence = { d: [
      { userId: 'me', displayName: 'Me', color: '#111' },
      { userId: 'me', displayName: 'Me', color: '#111' },
      { userId: 'peer', displayName: 'Ada', color: '#222', avatarUrl: '/ada.png' },
      { userId: 'peer', displayName: 'Ada', color: '#222', avatarUrl: '/ada.png' },
    ] };
    const row = documentTreeNodes([doc({})], presence, {}, 'me').find(n => n.id === 'd')!;
    expect(row.presence).toEqual([{ id: 'peer', name: 'Ada', color: '#222', avatarUrl: '/ada.png' }]);
    // A profile photo from global presence fills in when the document's own entry has none.
    const enriched = documentTreeNodes([doc({})], { d: [{ userId: 'peer', displayName: 'Ada', color: '#222' }] }, {}, 'me', { peer: '/p.png' }).find(n => n.id === 'd')!;
    expect(enriched.presence?.[0]?.avatarUrl).toBe('/p.png');
    const alone = documentTreeNodes([doc({})], { d: presence.d.slice(0, 2) }, {}, 'me').find(n => n.id === 'd')!;
    expect(alone.presence).toBeUndefined();
    const departed = documentTreeNodes([doc({})], {}, {}, 'me').find(n => n.id === 'd')!;
    expect(departed.presence).toBeUndefined();
  });
});


describe('document workspace routes', () => {
  it('does not mistake workspace settings or inbox for an open document', () => {
    for (const route of ['inbox', 'templates', 'data-types']) {
      expect(selectedDocumentId(`/documents/${route}`, {})).toBeNull();
      expect(selectedDocumentId(`/documents/${route}`, { documentId: route })).toBeNull();
    }
    expect(selectedDocumentId('/documents/doc-123', { documentId: 'doc-123' })).toBe('doc-123');
    expect(selectedDocumentId('/documents', {})).toBeNull();
  });
});

describe('railPresenceFor — who a rail entry shows at its right edge', () => {
  const presence = {
    a: [{ userId: 'ada', displayName: 'Ada', color: '#222' }],
    b: [{ userId: 'ada', displayName: 'Ada', color: '#222' }, { userId: 'bob', displayName: 'Bob', color: '#333' }],
  };
  const docs = [doc({ id: 'a', type: 'Spec' }), doc({ id: 'b', type: 'Spec' }), doc({ id: 'c', type: 'Spec' })];
  const nodes = documentTreeNodes(docs, presence, {}, 'me');
  const childrenOf = new Map<string | null, ExplorerNode[]>();
  for (const node of nodes) childrenOf.set(node.parentId, [...(childrenOf.get(node.parentId) ?? []), node]);
  const folder = nodes.find((n) => n.isDir)!;
  const byId = (id: string) => nodes.find((n) => n.id === id)!;

  it('a document row shows who is in it, whether or not its group is open', () => {
    expect(railPresenceFor(byId('a'), childrenOf, false).map((u) => u.name)).toEqual(['Ada']);
    expect(railPresenceFor(byId('b'), childrenOf, true).map((u) => u.name)).toEqual(['Ada', 'Bob']);
    expect(railPresenceFor(byId('c'), childrenOf, false)).toEqual([]);
  });

  it('a collapsed folder heading shows everyone under it, once each', () => {
    expect(railPresenceFor(folder, childrenOf, false).map((u) => u.name)).toEqual(['Ada', 'Bob']);
  });

  it('an open folder heading shows nobody — its rows already do', () => {
    expect(railPresenceFor(folder, childrenOf, true)).toEqual([]);
  });

  it('a collapsed folder reaches nested documents', () => {
    const nested = documentTreeNodes([doc({ id: 'p', type: 'Spec' }), doc({ id: 'k', type: 'Spec', parentId: 'p' })], { k: presence.a }, {}, 'me');
    const kids = new Map<string | null, ExplorerNode[]>();
    for (const node of nested) kids.set(node.parentId, [...(kids.get(node.parentId) ?? []), node]);
    expect(railPresenceFor(nested.find((n) => n.isDir)!, kids, false).map((u) => u.name)).toEqual(['Ada']);
  });
});
