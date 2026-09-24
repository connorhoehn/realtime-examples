// The Activity deck pane on the deck's own caches (NFR #207): one exchange per
// viewer, the shared revision page, the open revision's slides in one batch,
// and the graph route left alone for what the pane serves.

import { renderHook, waitFor } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { ViewerWorkActivityDetail } from '@connorhoehn/realtime-modules/work-graph';
import { WorkGraphApiError } from '../api';
import type { ViewerWorkNode } from '../contracts';
import { exchangeNodeRoute } from '../nodeRoutes';
import { useDeckPane } from '../useDeckPane';

const h = vi.hoisted(() => ({
  deck: { state: 'loading' as string, revisions: [] as unknown[] },
  slides: { urls: {} as Record<string, string>, status: 'loading' as string },
  slideCalls: [] as Array<[string, { id: string } | undefined]>,
}));

vi.mock('../../components/doc-editor/presentationDocument', () => ({
  usePresentationDocument: () => ({ title: '', total: 0, olderCount: 0, loadingOlder: false, loadOlder: () => {}, error: null, reload: () => {}, ...h.deck }),
  useSlidePreviewState: (documentId: string, revision: { id: string } | undefined) => {
    h.slideCalls.push([documentId, revision]);
    return h.slides;
  },
}));

const NODE = 'wg_node_deck';
const node = { id: NODE, kind: 'document', title: 'Deck', status: 'completed', capabilities: ['view-document'] } as unknown as ViewerWorkNode;
const revision = (n: number) => ({
  id: `v${n}`, label: `v${n}`, createdAt: `2026-09-23T00:0${n}:00.000Z`, previewHandle: `${NODE}.v${n}`,
  anchors: [{ kind: 'slide' as const, id: 'cover', label: 'Cover', index: 1 }, { kind: 'slide' as const, id: 'risks', label: 'Risks', index: 2 }],
});
const detail = { nodeId: NODE, artifact: { mediaKind: 'presentation', revisions: [revision(1), revision(2)] } } as unknown as ViewerWorkActivityDetail;

function api(answer: () => Promise<unknown>) {
  return { exchangeAction: vi.fn(answer) } as unknown as Parameters<typeof exchangeNodeRoute>[0] & { exchangeAction: ReturnType<typeof vi.fn> };
}

beforeEach(() => {
  h.deck = { state: 'loading', revisions: [] };
  h.slides = { urls: {}, status: 'loading' };
  h.slideCalls = [];
});

describe('exchangeNodeRoute', () => {
  it('asks once per viewer, across API clients, and remembers a refusal but not a failure', async () => {
    const first = api(async () => ({ kind: 'route', path: '/documents/doc-1' }));
    const second = api(async () => ({ kind: 'route', path: '/documents/doc-1' }));
    expect(await exchangeNodeRoute(first, 'n1', 'view-document', 'tok-a')).toBe('/documents/doc-1');
    expect(await exchangeNodeRoute(second, 'n1', 'view-document', 'tok-a')).toBe('/documents/doc-1');
    expect(first.exchangeAction).toHaveBeenCalledTimes(1);
    expect(second.exchangeAction).not.toHaveBeenCalled();

    const refused = api(async () => { throw new WorkGraphApiError('forbidden', 403); });
    expect(await exchangeNodeRoute(refused, 'n2', 'view-document', 'tok-b')).toBeNull();
    expect(await exchangeNodeRoute(refused, 'n2', 'view-document', 'tok-b')).toBeNull();
    expect(refused.exchangeAction).toHaveBeenCalledTimes(1);

    const broken = api(async () => { throw new WorkGraphApiError('unavailable', 503); });
    await expect(exchangeNodeRoute(broken, 'n3', 'view-document', 'tok-c')).rejects.toThrow();
    await expect(exchangeNodeRoute(broken, 'n3', 'view-document', 'tok-c')).rejects.toThrow();
    expect(broken.exchangeAction).toHaveBeenCalledTimes(2);
  });
});

describe('useDeckPane', () => {
  it('claims the open revision\'s slides while the exchange is out, then reads them from the document', async () => {
    let resolve!: (value: unknown) => void;
    const client = api(() => new Promise((done) => { resolve = done; }));
    const { result } = renderHook(() => useDeckPane({ api: client, node, detail, idToken: 'tok-pane-1' }));
    // Newest revision open: its cover and slides are the pane's, older ones are not.
    expect(result.current.owns(`${NODE}.v2.cover`)).toBe(true);
    expect(result.current.owns(`${NODE}.v2`)).toBe(true);
    expect(result.current.owns(`${NODE}.v1.cover`)).toBe(false);
    expect(result.current.owns('wg_node_other.v1')).toBe(false);
    resolve({ kind: 'route', path: '/documents/doc-deck' });
    await waitFor(() => expect(h.slideCalls.at(-1)?.[0]).toBe('doc-deck'));
    expect(h.slideCalls.at(-1)?.[1]?.id).toBe('v2');
  });

  it('lists the shared page\'s revisions and draws a slide from its object URL', async () => {
    h.deck = {
      state: 'ready',
      revisions: [
        { id: 'v2', label: 'v2', createdAt: '2026-09-23T00:02:00.000Z', createdBy: 'c', slideCount: 1, slides: [] },
        { id: 'v3', label: 'v3', createdAt: '2026-09-23T00:03:00.000Z', createdBy: 'c', slideCount: 1, slides: [{ id: 'cover', index: 1, title: 'Cover' }] },
      ],
    };
    h.slides = { urls: { cover: 'blob:cover' }, status: 'ready' };
    const client = api(async () => ({ kind: 'route', path: '/documents/doc-deck' }));
    const { result } = renderHook(() => useDeckPane({ api: client, node, detail, idToken: 'tok-pane-2' }));
    await waitFor(() => expect(result.current.detail).toBeDefined());
    const listed = result.current.detail?.artifact?.revisions ?? [];
    expect(listed.map((entry) => entry.id)).toEqual(['v2', 'v3']);
    // v2's summary has no slide list: the graph's anchors stand in.
    expect(listed[0]?.anchors?.map((anchor) => anchor.id)).toEqual(['cover', 'risks']);
    expect(result.current.url(`${NODE}.v3.cover`)).toBe('blob:cover');
    expect(result.current.url(`${NODE}.v3`)).toBe('blob:cover');
  });

  it('hands everything back to the graph route when the viewer is refused or the batch fails', async () => {
    const refused = api(async () => { throw new WorkGraphApiError('forbidden', 403); });
    const { result } = renderHook(() => useDeckPane({ api: refused, node, detail, idToken: 'tok-pane-3' }));
    await waitFor(() => expect(result.current.owns(`${NODE}.v2.cover`)).toBe(false));
    expect(result.current.detail).toBeUndefined();

    h.slides = { urls: {}, status: 'failed' };
    const client = api(async () => ({ kind: 'route', path: '/documents/doc-deck' }));
    const failed = renderHook(() => useDeckPane({ api: client, node, detail, idToken: 'tok-pane-4' }));
    await waitFor(() => expect(failed.result.current.owns(`${NODE}.v2.cover`)).toBe(false));
  });
});
