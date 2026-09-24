// Revision paging (NFR revision paging, Loop 30): the hook reads the newest
// page of `GET …/revisions?limit=`, offers the rest through `loadOlder`, and
// reads a focused older revision on its own without skipping pages.
import { act, renderHook, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

// The paging itself is realtime-modules `usePresentationRevisions` (Loop 31
// ppt, tested there); this checks the app's wrapper against the real library.
import { releasePresentationRevisions } from '@connorhoehn/realtime-modules/client';

import { REVISION_PAGE_SIZE, usePresentationDocument } from '../presentationDocument';

const TOTAL = 24;
const summary = (n: number) => ({ id: `v${n}`, label: `v${n}`, createdAt: `2026-09-${String(n).padStart(2, '0')}T00:00:00Z`, createdBy: 'dev-frank', slideCount: 5 });
const slides = (n: number) => [{ id: 'cover', index: 1, title: `Cover v${n}` }];

const originalFetch = globalThis.fetch;
beforeEach(() => {
  releasePresentationRevisions();
  globalThis.fetch = vi.fn(async (input: string) => {
    const url = new URL(String(input));
    const single = /\/revisions\/(v\d+)$/.exec(url.pathname);
    if (single) {
      const n = Number(single[1]!.slice(1));
      return { ok: true, status: 200, json: async () => ({ revision: { ...summary(n), slides: slides(n) } }) };
    }
    const limit = Number(url.searchParams.get('limit'));
    const before = url.searchParams.get('before');
    const end = before ? Number(before.slice(1)) - 1 : TOTAL;
    const start = Math.max(0, end - limit);
    const page = Array.from({ length: end - start }, (_, i) => end - i).map((n) => (n === TOTAL ? { ...summary(n), slides: slides(n) } : summary(n)));
    return { ok: true, status: 200, json: async () => ({ documentId: 'd', title: 'Deck', type: 'presentation', total: TOTAL, revisions: page, nextCursor: start > 0 ? `v${start + 1}` : null }) };
  }) as unknown as typeof fetch;
});
afterEach(() => { globalThis.fetch = originalFetch; });

const urls = () => (globalThis.fetch as unknown as ReturnType<typeof vi.fn>).mock.calls.map(([u]) => String(u));

describe('usePresentationDocument paging', () => {
  it('reads the newest page oldest-first, then older pages until the history is complete', async () => {
    const { result } = renderHook(() => usePresentationDocument({ documentId: 'd', idToken: 't' }));
    await waitFor(() => expect(result.current.state).toBe('ready'));
    expect(result.current.total).toBe(TOTAL);
    expect(result.current.revisions.map((r) => r.id)).toEqual(Array.from({ length: REVISION_PAGE_SIZE }, (_, i) => `v${TOTAL - REVISION_PAGE_SIZE + 1 + i}`));
    expect(result.current.revisions.at(-1)!.slides[0]!.title).toBe('Cover v24');
    expect(result.current.revisions[0]!.slidesLoaded).toBe(false);
    expect(result.current.olderCount).toBe(TOTAL - REVISION_PAGE_SIZE);
    act(() => result.current.loadOlder());
    await waitFor(() => expect(result.current.olderCount).toBe(TOTAL - 2 * REVISION_PAGE_SIZE));
    expect(urls().at(-1)).toContain(`before=v${TOTAL - REVISION_PAGE_SIZE + 1}`);
    act(() => result.current.loadOlder());
    await waitFor(() => expect(result.current.olderCount).toBe(0));
    expect(result.current.revisions.map((r) => r.id)).toEqual(Array.from({ length: TOTAL }, (_, i) => `v${i + 1}`));
  });

  it('reads a focused older revision on its own, and the next page still continues from the pages', async () => {
    const { result } = renderHook(() => usePresentationDocument({ documentId: 'd', idToken: 't', focusRevisionId: 'v3' }));
    await waitFor(() => expect(result.current.revisions.find((r) => r.id === 'v3')?.slides[0]?.title).toBe('Cover v3'));
    expect(result.current.olderCount).toBe(TOTAL - REVISION_PAGE_SIZE);
    act(() => result.current.loadOlder());
    await waitFor(() => expect(result.current.olderCount).toBe(TOTAL - 2 * REVISION_PAGE_SIZE));
    expect(urls().at(-1)).toContain(`before=v${TOTAL - REVISION_PAGE_SIZE + 1}`);
  });
});
