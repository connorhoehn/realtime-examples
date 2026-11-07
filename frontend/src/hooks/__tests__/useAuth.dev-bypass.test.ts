import { renderHook } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';

afterEach(() => {
  vi.unstubAllEnvs();
  vi.resetModules();
  sessionStorage.clear();
});

describe('useAuth dev bypass tenant identity', () => {
  it('mints the configured organization claim into the browser token', async () => {
    vi.stubEnv('VITE_DEV_BYPASS_AUTH', 'true');
    vi.stubEnv('VITE_DEV_ORGANIZATION_ID', 'active-now-browser-org');
    window.history.replaceState({}, '', '/?as=alice');

    const { useAuth } = await import('../useAuth');
    const { result } = renderHook(() => useAuth());
    const payload = JSON.parse(atob(result.current.idToken!.split('.')[1]!)) as Record<string, unknown>;

    expect(payload).toMatchObject({ sub: 'dev-alice', org_id: 'active-now-browser-org' });
  });

  it('accepts the dev- id as the same person as the first name', async () => {
    vi.stubEnv('VITE_DEV_BYPASS_AUTH', 'true');
    window.history.replaceState({}, '', '/?as=dev-frank');

    const { useAuth, getDevIdentityOverrideIssue } = await import('../useAuth');
    const { result } = renderHook(() => useAuth());
    const payload = JSON.parse(atob(result.current.idToken!.split('.')[1]!)) as Record<string, unknown>;

    expect(payload).toMatchObject({ sub: 'dev-frank' });
    expect(result.current.email).toBe('frank.davis@local.dev');
    expect(getDevIdentityOverrideIssue()).toBeNull();
  });

  it('never lands an unknown ?as= silently: the tab keeps its identity and the issue names both', async () => {
    vi.stubEnv('VITE_DEV_BYPASS_AUTH', 'true');
    sessionStorage.setItem('dev_identity', JSON.stringify({ token: 'h.' + btoa(JSON.stringify({ sub: 'dev-grace' })) + '.s', email: 'grace.wilson@local.dev' }));
    window.history.replaceState({}, '', '/?as=dev-frankk');

    const { useAuth, getDevIdentityOverrideIssue } = await import('../useAuth');
    const { result } = renderHook(() => useAuth());

    expect(result.current.email).toBe('grace.wilson@local.dev');
    expect(getDevIdentityOverrideIssue()).toEqual({
      requested: 'dev-frankk',
      resolvedEmail: 'grace.wilson@local.dev',
      knownNames: expect.arrayContaining(['frank', 'connor']),
    });
  });
});

// Security review follow-up: VITE_DEV_BYPASS_AUTH only works in a development
// build. A production bundle built with it set must never mint dev tokens.
describe('useAuth dev bypass in a production build', () => {
  it('ignores VITE_DEV_BYPASS_AUTH when import.meta.env.DEV is false', async () => {
    vi.stubEnv('VITE_DEV_BYPASS_AUTH', 'true');
    vi.stubEnv('DEV', false);
    window.history.replaceState({}, '', '/?as=alice');

    const { useAuth } = await import('../useAuth');
    const { result } = renderHook(() => useAuth());

    expect(result.current.idToken).toBeNull();
    expect(result.current.status).not.toBe('authenticated');
    expect(sessionStorage.getItem('dev_identity')).toBeNull();
  });
});
