// A source link's label is the GRAPH's word, and the graph can only say a
// safe, generic stand-in ("Project documents") until the viewer is shown to
// hold `view-document` on the node — it does not yet know the document's own
// title. Once the authorized exchange resolves the node to a real document,
// the explorer's title is the truer, more specific word and should win over
// the graph's label, with the graph's label surviving only as a fallback.
//
// Regression for the Active Now Sprint review pane: a document node cited a
// project document ("Release plan") whose graph-projected label read
// "Project documents" — generic on purpose, per the platform's disclosure
// rules. The row used to keep that generic label forever, even once the
// documents domain resolved the real document underneath it.

import { act, renderHook, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { useSourceDocuments } from '../useSourceDocuments';
import type { ViewerWorkNode } from '../contracts';
import type { DocumentInfo } from '../../hooks/useDocuments';

const documents: DocumentInfo[] = [
  {
    id: 'active-now-2026-09-22-release-plan',
    title: 'Release plan',
    type: 'custom',
    status: 'active',
    createdBy: 'dev-connor',
    createdAt: '2026-09-22T13:00:00.000Z',
    updatedAt: '2026-09-22T13:08:00.000Z',
    icon: '📄',
    description: 'Project documents',
  },
];

vi.mock('../../providers/DocumentsDomainProvider', () => ({
  useDocumentsDomainOptional: () => ({ documents, createDocument: vi.fn(), presence: {}, updateDocumentMeta: vi.fn() }),
}));

function node(partial: Partial<ViewerWorkNode> & Pick<ViewerWorkNode, 'id'>): ViewerWorkNode {
  return {
    kind: 'document',
    title: 'Project documents',
    status: 'completed',
    disclosure: 'details',
    updatedAt: '2026-09-22T13:08:00.000Z',
    capabilities: ['view-document'],
    ...partial,
  } as ViewerWorkNode;
}

describe('useSourceDocuments', () => {
  afterEach(() => vi.restoreAllMocks());

  it('prefers the explorer document title over the graph\'s generic label', async () => {
    const exchangeAction = vi.fn().mockResolvedValue({
      kind: 'route',
      capability: 'view-document',
      path: '/documents/active-now-2026-09-22-release-plan',
    });
    const nodesById = new Map([['n1', node({ id: 'n1' })]]);
    const { result } = renderHook(() => useSourceDocuments({
      api: { exchangeAction },
      nodeIds: ['n1'],
      nodesById,
    }));

    await waitFor(() => expect(exchangeAction).toHaveBeenCalledWith({
      target: { kind: 'node', id: 'n1' },
      capability: 'view-document',
    }));

    await waitFor(() => expect(result.current('n1', 'Project documents')).toEqual({
      title: 'Release plan',
      meta: 'Custom',
    }));
  });

  it('keeps the graph label when the node never resolves to a document', async () => {
    const exchangeAction = vi.fn().mockRejectedValue(new Error('refused'));
    const nodesById = new Map([['n1', node({ id: 'n1' })]]);
    const { result } = renderHook(() => useSourceDocuments({
      api: { exchangeAction },
      nodeIds: ['n1'],
      nodesById,
    }));

    await waitFor(() => expect(exchangeAction).toHaveBeenCalled());
    await act(async () => {});

    expect(result.current('n1', 'Project documents')).toBeUndefined();
  });

  it('adds the revision clause when the graph itself disclosed a revision count', async () => {
    const exchangeAction = vi.fn().mockResolvedValue({
      kind: 'route',
      capability: 'view-document',
      path: '/documents/active-now-2026-09-22-release-plan',
    });
    const nodesById = new Map([['n1', node({ id: 'n1' })]]);
    const { result } = renderHook(() => useSourceDocuments({
      api: { exchangeAction },
      nodeIds: ['n1'],
      nodesById,
      revisionCountOf: (nodeId) => (nodeId === 'n1' ? 6 : undefined),
    }));

    await waitFor(() => expect(result.current('n1', 'Project documents')).toEqual({
      title: 'Release plan',
      meta: 'Custom · Revision 6',
    }));
  });
});
