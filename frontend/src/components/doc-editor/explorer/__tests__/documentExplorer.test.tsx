// The two derivations the explorer's rail and aside are built from. The frame
// itself is ui-components' `ExplorerLayout` and is tested there.
import { describe, expect, it } from 'vitest';
import { activityForDocument, documentTreeNodes } from '../DocumentExplorer';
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
    expect(nodes.find((n) => n.id === '1')?.badge).toBeTruthy();
    expect(nodes.find((n) => n.id === '2')?.badge).toBeUndefined();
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
