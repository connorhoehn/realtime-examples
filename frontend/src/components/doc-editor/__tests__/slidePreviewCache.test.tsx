// NFR #6: one request per revision, none on a revisit, object URLs revoked on eviction.
import { renderHook, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  HELD_REVISIONS,
  releaseHeldSlidePreviews,
  useSlidePreviews,
  type PresentationRevisionView,
} from '../presentationDocument';

const token = `h.${btoa(JSON.stringify({ sub: 'dev-alice' }))}.s`;
let created = 0;
const revoked: string[] = [];

function revision(id: string): PresentationRevisionView {
  return {
    id, label: id, createdAt: '', createdBy: 'dev-alice', slideCount: 2,
    slides: [{ id: 'cover', index: 0, title: 'Cover' }, { id: 'plan', index: 1, title: 'Plan' }],
  } as PresentationRevisionView;
}

const fetchMock = vi.fn(async () => new Response(JSON.stringify({
  slides: [{ id: 'cover', svg: '<svg/>' }, { id: 'plan', svg: '<svg/>' }],
}), { status: 200 }));

beforeEach(() => {
  created = 0;
  revoked.length = 0;
  fetchMock.mockClear();
  vi.stubGlobal('fetch', fetchMock);
  URL.createObjectURL = vi.fn(() => `blob:${++created}`);
  URL.revokeObjectURL = vi.fn((url: string) => { revoked.push(url); });
});

afterEach(() => {
  releaseHeldSlidePreviews();
  vi.unstubAllGlobals();
});

describe('useSlidePreviews', () => {
  it('asks once per revision, shares it between views, and asks nothing on a revisit', async () => {
    const card = renderHook(() => useSlidePreviews('deck-1', revision('v1'), token));
    const editor = renderHook(() => useSlidePreviews('deck-1', revision('v1'), token));
    await waitFor(() => expect(Object.keys(editor.result.current)).toEqual(['cover', 'plan']));
    expect(card.result.current).toEqual(editor.result.current);
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(String(fetchMock.mock.calls[0]?.[0 as never])).toMatch(/\/revisions\/v1\/slides$/);
    card.unmount();
    editor.unmount();
    const again = renderHook(() => useSlidePreviews('deck-1', revision('v1'), token));
    expect(Object.keys(again.result.current)).toEqual(['cover', 'plan']);
    expect(fetchMock).toHaveBeenCalledTimes(1);
    again.unmount();
    expect(revoked).toEqual([]);
  });

  it('revokes the oldest unshown revision past the bound', async () => {
    for (let n = 0; n <= HELD_REVISIONS; n += 1) {
      const view = renderHook(() => useSlidePreviews('deck-1', revision(`v${n}`), token));
      await waitFor(() => expect(Object.keys(view.result.current)).toHaveLength(2));
      view.unmount();
    }
    expect(revoked).toEqual(['blob:1', 'blob:2']);
  });

  it('drops everything held when another person signs in', async () => {
    const first = renderHook(() => useSlidePreviews('deck-1', revision('v1'), token));
    await waitFor(() => expect(Object.keys(first.result.current)).toHaveLength(2));
    first.unmount();
    const other = `h.${btoa(JSON.stringify({ sub: 'dev-bob' }))}.s`;
    const second = renderHook(() => useSlidePreviews('deck-1', revision('v1'), other));
    await waitFor(() => expect(Object.keys(second.result.current)).toHaveLength(2));
    expect(revoked).toEqual(['blob:1', 'blob:2']);
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  it('reads slide by slide from a replica that predates the batch route', async () => {
    fetchMock.mockImplementation(async (url: unknown) => (String(url).endsWith('/slides')
      ? new Response('<!DOCTYPE html>', { status: 404, headers: { 'content-type': 'text/html' } })
      : new Response('<svg/>', { status: 200, headers: { 'content-type': 'image/svg+xml' } })) as never);
    const view = renderHook(() => useSlidePreviews('deck-1', revision('v1'), token));
    await waitFor(() => expect(Object.keys(view.result.current).sort()).toEqual(['cover', 'plan']));
    expect(fetchMock.mock.calls.map(([url]) => String(url).replace(/^.*\/revisions\//, ''))).toEqual(['v1/slides', 'v1/slides/cover.svg', 'v1/slides/plan.svg']);
  });
});
