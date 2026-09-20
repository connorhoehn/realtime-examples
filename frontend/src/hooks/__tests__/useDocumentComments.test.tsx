import { act, renderHook, waitFor } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import { useDocumentComments, UNSECTIONED } from '../useDocumentComments';
import type { GatewayMessage } from '../../types/gateway';
const row = (id: string, text: string) => ({ commentId: id, text, userId: 'alice', timestamp: '2026-09-20T00:00:00Z' });
const response = (comments: unknown[], nextCursor?: string) => ({ ok: true, json: async () => ({ comments, nextCursor }) }) as Response;
function harness() {
  let callback: (message: GatewayMessage) => void = () => {};
  const onMessage = (listener: typeof callback) => { callback = listener; return () => {}; };
  const options = { documentId: 'doc-1', idToken: 'token', sendMessage: vi.fn(), onMessage, connectionState: 'connected' };
  return { options, emit: (type: string, payload: Record<string, unknown>) => act(() => callback({ type, payload } as GatewayMessage)) };
}
afterEach(() => vi.unstubAllGlobals());
it('fetches all pages and reloads durable truth after reconnect', async () => {
  const fetcher = vi.fn().mockResolvedValueOnce(response([row('c1', 'first')], 'page2')).mockResolvedValueOnce(response([row('c2', 'second')]));
  vi.stubGlobal('fetch', fetcher);
  const h = harness();
  const { result, rerender } = renderHook((options) => useDocumentComments(options), { initialProps: h.options });
  await waitFor(() => expect(result.current.loading).toBe(false));
  expect(result.current.comments[UNSECTIONED]).toHaveLength(2);
  expect(fetcher.mock.calls[1][0]).toContain('?cursor=page2');
  fetcher.mockResolvedValue(response([row('c1', 'changed while disconnected')]));
  rerender({ ...h.options, connectionState: 'disconnected' });
  await waitFor(() => expect(result.current.loading).toBe(false));
  rerender(h.options);
  await waitFor(() => expect(fetcher).toHaveBeenCalledTimes(4));
  expect(result.current.comments[UNSECTIONED]?.[0]?.text).toBe('changed while disconnected');
});
it('does not resurrect an event-deleted comment when the snapshot finishes', async () => {
  let finish!: (value: Response) => void;
  vi.stubGlobal('fetch', vi.fn(() => new Promise<Response>(resolve => { finish = resolve; })));
  const h = harness();
  const { result } = renderHook(() => useDocumentComments(h.options));
  h.emit('doc:comment_deleted', { documentId: 'doc-1', commentId: 'c1' });
  finish(response([row('c1', 'stale')]));
  await waitFor(() => expect(result.current.loading).toBe(false));
  expect(result.current.comments[UNSECTIONED] ?? []).toHaveLength(0);
});
it('applies edited comments and ignores another document or missing scope', async () => {
  vi.stubGlobal('fetch', vi.fn().mockResolvedValue(response([row('c1', 'initial')])));
  const h = harness();
  const { result } = renderHook(() => useDocumentComments(h.options));
  await waitFor(() => expect(result.current.loading).toBe(false));
  h.emit('doc:comment_updated', { documentId: 'doc-1', comment: row('c1', 'edited') });
  expect(result.current.comments[UNSECTIONED]?.[0]?.text).toBe('edited');
  h.emit('doc:comment_deleted', { documentId: 'other', commentId: 'c1' });
  h.emit('doc:comment_deleted', { commentId: 'c1' });
  expect(result.current.comments[UNSECTIONED]).toHaveLength(1);
});
