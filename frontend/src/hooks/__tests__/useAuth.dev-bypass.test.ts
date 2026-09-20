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
});
