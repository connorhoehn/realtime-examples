// frontend/src/hooks/__tests__/useCellDiscovery.test.ts
//
// Cell phase-2 GATE #1 — the hook that wires client-side cell discovery into
// the socket provider's `url` prop. Covers: resolver-unset -> static url
// (synchronously ready, no flash); resolver returns a cell url -> the provider
// gets it after a brief 'resolving' state; resolver error -> falls back; org
// extracted from the JWT drives the request.

import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { renderHook, waitFor } from '@testing-library/react';
import { useCellDiscovery, __clearCellDiscoveryCache } from '../useCellDiscovery';

const STATIC_URL = 'ws://localhost:18080';

function fakeJwt(claims: Record<string, unknown>): string {
  const b64 = (o: unknown) =>
    btoa(JSON.stringify(o)).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
  return `${b64({ alg: 'none' })}.${b64(claims)}.sig`;
}

function jsonResponse(body: unknown, ok = true, status = 200): Response {
  return { ok, status, json: async () => body } as unknown as Response;
}

describe('useCellDiscovery', () => {
  beforeEach(() => {
    __clearCellDiscoveryCache();
  });
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('back-compat: resolver unset -> ready on the static url immediately, no fetch', () => {
    const fetchSpy = vi.spyOn(globalThis, 'fetch').mockImplementation(vi.fn());
    const { result } = renderHook(() =>
      useCellDiscovery({ cellResolverUrl: undefined, staticWsUrl: STATIC_URL, idToken: null }),
    );
    expect(result.current.status).toBe('ready');
    expect(result.current.wsUrl).toBe(STATIC_URL);
    expect(result.current.fellBack).toBe(false);
    expect(fetchSpy).not.toHaveBeenCalled();
  });

  it('resolver returns a cell url -> provider gets the resolved url', async () => {
    vi.spyOn(globalThis, 'fetch').mockResolvedValue(
      jsonResponse({ cellId: 'cell-2', wsUrl: 'ws://cell-2:8080', drainStatus: 'active' }),
    );
    const { result } = renderHook(() =>
      useCellDiscovery({
        cellResolverUrl: 'http://router:8088',
        staticWsUrl: STATIC_URL,
        idToken: fakeJwt({ orgId: 'globex' }),
      }),
    );
    // Brief connecting state on the static url while resolving.
    expect(result.current.status).toBe('resolving');
    await waitFor(() => expect(result.current.status).toBe('ready'));
    expect(result.current.wsUrl).toBe('ws://cell-2:8080');
    expect(result.current.cellId).toBe('cell-2');
    expect(result.current.fellBack).toBe(false);
  });

  it('org extracted from the JWT is sent to the router as ?org=', async () => {
    const fetchSpy = vi
      .spyOn(globalThis, 'fetch')
      .mockResolvedValue(jsonResponse({ cellId: 'cell-1', wsUrl: 'ws://cell-1:8080' }));
    const { result } = renderHook(() =>
      useCellDiscovery({
        cellResolverUrl: 'http://router:8088',
        staticWsUrl: STATIC_URL,
        idToken: fakeJwt({ 'custom:orgId': 'acme' }),
      }),
    );
    await waitFor(() => expect(result.current.status).toBe('ready'));
    expect(fetchSpy.mock.calls[0][0]).toBe('http://router:8088/cell?org=acme');
  });

  it('resolver error -> falls back to static url', async () => {
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    vi.spyOn(globalThis, 'fetch').mockRejectedValue(new Error('network down'));
    const { result } = renderHook(() =>
      useCellDiscovery({
        cellResolverUrl: 'http://router:8088',
        staticWsUrl: STATIC_URL,
        idToken: fakeJwt({ orgId: 'globex' }),
      }),
    );
    await waitFor(() => expect(result.current.status).toBe('ready'));
    expect(result.current.wsUrl).toBe(STATIC_URL);
    expect(result.current.fellBack).toBe(true);
  });
});
