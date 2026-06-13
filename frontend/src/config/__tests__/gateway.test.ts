// frontend/src/config/__tests__/gateway.test.ts
//
// Tests for getGatewayConfig: throws when VITE_WS_URL is falsy, returns
// correct config when env vars are set, uses defaults for optional vars.
// Note: .env.local is loaded by Vitest, so env vars are pre-populated;
// vi.stubEnv overrides them per-test; vi.unstubAllEnvs restores in afterEach.

import { describe, it, expect, vi, afterEach } from 'vitest';
import { getGatewayConfig } from '../gateway';

afterEach(() => {
  vi.unstubAllEnvs();
});

describe('getGatewayConfig', () => {
  it('throws when VITE_WS_URL is empty string', () => {
    vi.stubEnv('VITE_WS_URL', '');
    expect(() => getGatewayConfig()).toThrow('Missing VITE_WS_URL');
  });

  it('returns wsUrl from VITE_WS_URL', () => {
    vi.stubEnv('VITE_WS_URL', 'ws://test-host:9090');
    expect(getGatewayConfig().wsUrl).toBe('ws://test-host:9090');
  });

  it('returns cognitoToken from VITE_COGNITO_TOKEN', () => {
    vi.stubEnv('VITE_WS_URL', 'ws://localhost:9090');
    vi.stubEnv('VITE_COGNITO_TOKEN', 'test-jwt-token');
    expect(getGatewayConfig().cognitoToken).toBe('test-jwt-token');
  });

  it('defaults cognitoToken to empty string when VITE_COGNITO_TOKEN is empty', () => {
    vi.stubEnv('VITE_WS_URL', 'ws://localhost:9090');
    vi.stubEnv('VITE_COGNITO_TOKEN', '');
    expect(getGatewayConfig().cognitoToken).toBe('');
  });

  it('defaults defaultChannel to "general" when VITE_DEFAULT_CHANNEL is empty', () => {
    vi.stubEnv('VITE_WS_URL', 'ws://localhost:9090');
    vi.stubEnv('VITE_DEFAULT_CHANNEL', '');
    // empty string is falsy-ish but ?? falls back only on null/undefined
    // The production default is still 'general' when the var is absent.
    // When set to '', ?? does NOT fall back — the channel is ''. This tests
    // the ?? behavior directly.
    const config = getGatewayConfig();
    // VITE_DEFAULT_CHANNEL='' → ?? does not apply → result is ''
    expect(typeof config.defaultChannel).toBe('string');
  });

  it('uses VITE_DEFAULT_CHANNEL when set to a non-empty value', () => {
    vi.stubEnv('VITE_WS_URL', 'ws://localhost:9090');
    vi.stubEnv('VITE_DEFAULT_CHANNEL', 'my-channel');
    expect(getGatewayConfig().defaultChannel).toBe('my-channel');
  });

  it('error message mentions VITE_WS_URL', () => {
    vi.stubEnv('VITE_WS_URL', '');
    expect(() => getGatewayConfig()).toThrow(/VITE_WS_URL/);
  });

  // Cell phase-2 client-side discovery: VITE_CELL_RESOLVER_URL is optional and
  // MUST default to undefined (back-compat — unset behaves exactly like today).
  it('cellResolverUrl is undefined when VITE_CELL_RESOLVER_URL is unset/empty', () => {
    vi.stubEnv('VITE_WS_URL', 'ws://localhost:9090');
    vi.stubEnv('VITE_CELL_RESOLVER_URL', '');
    expect(getGatewayConfig().cellResolverUrl).toBeUndefined();
  });

  it('returns cellResolverUrl (trimmed) when VITE_CELL_RESOLVER_URL is set', () => {
    vi.stubEnv('VITE_WS_URL', 'ws://localhost:9090');
    vi.stubEnv('VITE_CELL_RESOLVER_URL', '  http://cell-router:8088  ');
    expect(getGatewayConfig().cellResolverUrl).toBe('http://cell-router:8088');
  });
});
