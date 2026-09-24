import { describe, expect, it, vi } from 'vitest';
import { act, renderHook, waitFor } from '@testing-library/react';
import { useOmittedWork, type FetchOmittedPage } from '../useOmittedWork';
import type { ViewerWorkNode } from '../contracts';

const node = (id: string): ViewerWorkNode => ({ id, kind: 'run', title: id, status: 'completed', disclosure: 'details', updatedAt: '2026-09-24T10:00:00.000Z', capabilities: [] });

describe('useOmittedWork (NFR #221)', () => {
  it('draws nothing without a count, fetches nothing until expanded, then pages on demand', async () => {
    const fetchPage = vi.fn<FetchOmittedPage>()
      .mockResolvedValueOnce({ total: 30, nodes: Array.from({ length: 25 }, (_, i) => node(`a${i}`)), next: 'k1' })
      .mockResolvedValueOnce({ total: 30, nodes: [node('a24'), ...Array.from({ length: 5 }, (_, i) => node(`b${i}`))] });
    const { result, rerender } = renderHook(({ count }) => useOmittedWork(count, fetchPage, 'scope'), { initialProps: { count: undefined as number | undefined } });
    expect(result.current).toBeUndefined();
    rerender({ count: 30 });
    expect(result.current?.expanded).toBe(false);
    expect(fetchPage).not.toHaveBeenCalled();

    act(() => result.current!.onExpand());
    await waitFor(() => expect(result.current?.items).toHaveLength(25));
    expect(fetchPage).toHaveBeenLastCalledWith(undefined, 25, expect.any(AbortSignal));
    expect(result.current?.hasMore).toBe(true);

    act(() => result.current!.onLoadMore());
    await waitFor(() => expect(result.current?.items).toHaveLength(30));
    expect(fetchPage).toHaveBeenLastCalledWith('k1', 25, expect.any(AbortSignal));
    expect(result.current?.hasMore).toBe(false);

    act(() => result.current!.onCollapse());
    expect(result.current?.expanded).toBe(false);
    expect(result.current?.items).toHaveLength(0);
  });

  it('says so when a page fails, and retries from the same place', async () => {
    const fetchPage = vi.fn<FetchOmittedPage>().mockRejectedValueOnce(new Error('503')).mockResolvedValueOnce({ total: 1, nodes: [node('x')] });
    const { result } = renderHook(() => useOmittedWork(1, fetchPage, 'scope'));
    act(() => result.current!.onExpand());
    await waitFor(() => expect(result.current?.error).toBe('Earlier work is unavailable right now.'));
    expect(result.current?.hasMore).toBe(true);
    act(() => result.current!.onLoadMore());
    await waitFor(() => expect(result.current?.items).toHaveLength(1));
    expect(result.current?.error).toBeUndefined();
  });
});
