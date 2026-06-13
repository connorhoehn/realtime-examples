// frontend/src/config/__tests__/resolveCell.test.ts
//
// Client-side cell discovery (cell phase-2 GATE #1).
// Covers: resolver-unset -> static url (back-compat); resolver returns a cell
// url -> that url is used; resolver error / non-2xx / bad body / timeout ->
// falls back + warns; org extracted from the JWT claims.

import { describe, it, expect, vi, afterEach } from 'vitest';
import { resolveCell, extractOrgFromToken, clearCellPin } from '../resolveCell';

const STATIC_URL = 'ws://localhost:18080';

// Build a fake unsigned JWT carrying the given claims (header.payload.sig).
function fakeJwt(claims: Record<string, unknown>): string {
  const b64 = (o: unknown) =>
    btoa(JSON.stringify(o)).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
  return `${b64({ alg: 'none' })}.${b64(claims)}.sig`;
}

function jsonResponse(body: unknown, ok = true, status = 200): Response {
  return {
    ok,
    status,
    json: async () => body,
  } as unknown as Response;
}

describe('extractOrgFromToken', () => {
  it('returns undefined for null/empty/malformed tokens', () => {
    expect(extractOrgFromToken(null)).toBeUndefined();
    expect(extractOrgFromToken('')).toBeUndefined();
    expect(extractOrgFromToken('not-a-jwt')).toBeUndefined();
  });

  it('reads custom:orgId (highest precedence)', () => {
    const tok = fakeJwt({ 'custom:orgId': 'acme', orgId: 'other', sub: 'u1' });
    expect(extractOrgFromToken(tok)).toBe('acme');
  });

  it('falls back through orgId / org_id / org claims', () => {
    expect(extractOrgFromToken(fakeJwt({ orgId: 'globex' }))).toBe('globex');
    expect(extractOrgFromToken(fakeJwt({ org_id: 'initech' }))).toBe('initech');
    expect(extractOrgFromToken(fakeJwt({ org: 'umbrella' }))).toBe('umbrella');
  });

  it('returns undefined when no org claim is present', () => {
    expect(extractOrgFromToken(fakeJwt({ sub: 'u1', email: 'a@b.c' }))).toBeUndefined();
  });
});

describe('resolveCell', () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('back-compat: resolver UNSET -> returns the static url, no fetch', async () => {
    const fetchImpl = vi.fn();
    const r = await resolveCell({
      cellResolverUrl: undefined,
      staticWsUrl: STATIC_URL,
      fetchImpl: fetchImpl as unknown as typeof fetch,
    });
    expect(r.wsUrl).toBe(STATIC_URL);
    expect(r.fellBack).toBe(false);
    expect(fetchImpl).not.toHaveBeenCalled();
  });

  it('resolver returns a cell url -> that url is used', async () => {
    const fetchImpl = vi
      .fn()
      .mockResolvedValue(
        jsonResponse({ cellId: 'cell-2', wsUrl: 'ws://cell-2:8080', drainStatus: 'active' }),
      );
    const r = await resolveCell({
      cellResolverUrl: 'http://cell-router.cell-router.svc.cluster.local:8088',
      staticWsUrl: STATIC_URL,
      org: 'globex',
      fetchImpl: fetchImpl as unknown as typeof fetch,
    });
    expect(r.wsUrl).toBe('ws://cell-2:8080');
    expect(r.cellId).toBe('cell-2');
    expect(r.drainStatus).toBe('active');
    expect(r.fellBack).toBe(false);
  });

  it('passes ?org=<org> and Authorization header to the router', async () => {
    const fetchImpl = vi
      .fn()
      .mockResolvedValue(jsonResponse({ cellId: 'cell-1', wsUrl: 'ws://cell-1:8080' }));
    await resolveCell({
      cellResolverUrl: 'http://router:8088/',
      staticWsUrl: STATIC_URL,
      org: 'acme corp',
      idToken: 'jwt-token',
      fetchImpl: fetchImpl as unknown as typeof fetch,
    });
    const [url, init] = fetchImpl.mock.calls[0];
    // trailing slash on base is trimmed; org is url-encoded.
    expect(url).toBe('http://router:8088/cell?org=acme%20corp');
    expect((init.headers as Record<string, string>).authorization).toBe('Bearer jwt-token');
  });

  it('resolver HTTP error -> falls back to static url + warns', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const fetchImpl = vi.fn().mockResolvedValue(jsonResponse({}, false, 503));
    const r = await resolveCell({
      cellResolverUrl: 'http://router:8088',
      staticWsUrl: STATIC_URL,
      org: 'acme',
      fetchImpl: fetchImpl as unknown as typeof fetch,
    });
    expect(r.wsUrl).toBe(STATIC_URL);
    expect(r.fellBack).toBe(true);
    expect(warn).toHaveBeenCalled();
  });

  it('resolver throws (network/timeout) -> falls back + warns', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const fetchImpl = vi.fn().mockRejectedValue(new Error('AbortError'));
    const r = await resolveCell({
      cellResolverUrl: 'http://router:8088',
      staticWsUrl: STATIC_URL,
      fetchImpl: fetchImpl as unknown as typeof fetch,
    });
    expect(r.wsUrl).toBe(STATIC_URL);
    expect(r.fellBack).toBe(true);
    expect(warn).toHaveBeenCalled();
  });

  it('resolver returns a body without wsUrl -> falls back + warns', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const fetchImpl = vi.fn().mockResolvedValue(jsonResponse({ cellId: 'cell-1' }));
    const r = await resolveCell({
      cellResolverUrl: 'http://router:8088',
      staticWsUrl: STATIC_URL,
      fetchImpl: fetchImpl as unknown as typeof fetch,
    });
    expect(r.wsUrl).toBe(STATIC_URL);
    expect(r.fellBack).toBe(true);
    expect(warn).toHaveBeenCalled();
  });
});

describe('resolveCell — cell-pin persistence (sticky reconnect)', () => {
  function mapPinStore() {
    const m = new Map<string, string>();
    return {
      get: (k: string) => m.get(k),
      set: (k: string, v: string) => { m.set(k, v); },
      clear: (k: string) => { m.delete(k); },
      _map: m,
    };
  }

  it('persists the returned cellId as the org pin after a successful resolve', async () => {
    const pinStore = mapPinStore();
    const fetchImpl = vi.fn().mockResolvedValue(
      jsonResponse({ cellId: 'cell-7', wsUrl: 'ws://cell-7:8080', pinned: false }),
    );
    await resolveCell({
      cellResolverUrl: 'http://router:8088',
      staticWsUrl: STATIC_URL,
      org: 'acme',
      fetchImpl: fetchImpl as unknown as typeof fetch,
      pinStore,
    });
    expect(pinStore.get('acme')).toBe('cell-7');
  });

  it('replays a persisted pin as ?cell= on the next resolve', async () => {
    const pinStore = mapPinStore();
    pinStore.set('acme', 'cell-7');
    const fetchImpl = vi.fn().mockResolvedValue(
      jsonResponse({ cellId: 'cell-7', wsUrl: 'ws://cell-7:8080', pinned: true }),
    );
    const r = await resolveCell({
      cellResolverUrl: 'http://router:8088',
      staticWsUrl: STATIC_URL,
      org: 'acme',
      fetchImpl: fetchImpl as unknown as typeof fetch,
      pinStore,
    });
    const [url] = fetchImpl.mock.calls[0];
    expect(url).toBe('http://router:8088/cell?org=acme&cell=cell-7');
    expect(r.pinned).toBe(true);
  });

  it('pinned:false self-heals the pin to the new cell', async () => {
    const pinStore = mapPinStore();
    pinStore.set('acme', 'cell-OLD');
    const fetchImpl = vi.fn().mockResolvedValue(
      jsonResponse({ cellId: 'cell-NEW', wsUrl: 'ws://cell-NEW:8080', pinned: false }),
    );
    await resolveCell({
      cellResolverUrl: 'http://router:8088',
      staticWsUrl: STATIC_URL,
      org: 'acme',
      fetchImpl: fetchImpl as unknown as typeof fetch,
      pinStore,
    });
    expect(pinStore.get('acme')).toBe('cell-NEW'); // overwritten, not stale
  });

  it('clearCellPin removes the pin so the next resolve does not replay it', async () => {
    const pinStore = mapPinStore();
    pinStore.set('acme', 'cell-7');
    clearCellPin('acme', pinStore);
    expect(pinStore.get('acme')).toBeUndefined();
    const fetchImpl = vi.fn().mockResolvedValue(
      jsonResponse({ cellId: 'cell-3', wsUrl: 'ws://cell-3:8080' }),
    );
    await resolveCell({
      cellResolverUrl: 'http://router:8088',
      staticWsUrl: STATIC_URL,
      org: 'acme',
      fetchImpl: fetchImpl as unknown as typeof fetch,
      pinStore,
    });
    const [url] = fetchImpl.mock.calls[0];
    expect(url).toBe('http://router:8088/cell?org=acme'); // no &cell=
  });

  it('org-less client neither replays nor persists a pin', async () => {
    const pinStore = mapPinStore();
    const fetchImpl = vi.fn().mockResolvedValue(
      jsonResponse({ cellId: 'cell-1', wsUrl: 'ws://cell-1:8080' }),
    );
    await resolveCell({
      cellResolverUrl: 'http://router:8088',
      staticWsUrl: STATIC_URL,
      fetchImpl: fetchImpl as unknown as typeof fetch,
      pinStore,
    });
    const [url] = fetchImpl.mock.calls[0];
    expect(url).toBe('http://router:8088/cell'); // no org, no cell
    expect(pinStore._map.size).toBe(0);
  });

  it('a resolver blip (fallback) does NOT clobber an existing pin', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const pinStore = mapPinStore();
    pinStore.set('acme', 'cell-7');
    const fetchImpl = vi.fn().mockResolvedValue(jsonResponse({}, false, 503));
    await resolveCell({
      cellResolverUrl: 'http://router:8088',
      staticWsUrl: STATIC_URL,
      org: 'acme',
      fetchImpl: fetchImpl as unknown as typeof fetch,
      pinStore,
    });
    expect(pinStore.get('acme')).toBe('cell-7'); // preserved across a transient blip
    expect(warn).toHaveBeenCalled();
  });
});
