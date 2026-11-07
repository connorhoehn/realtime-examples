import { afterEach, describe, expect, it, vi } from 'vitest';
import { renderHook } from '@testing-library/react';
import { MemoryRouter, Route, Routes, useLocation } from 'react-router';
import type { ReactNode } from 'react';
import { act } from 'react';
import { carryDevIdentity, devIdentityParam, normalizeDevIdentityParam, resolveDevIdentityOverride, useCarryDevIdentity, useNavigateWithIdentity } from '../devIdentityLink';
import { useNavigateOptional } from '../../hooks/useNavigateOptional';
import { asIdentitySuffix } from '../../components/pipelines/utils/agentLoopOutputs';

describe('carryDevIdentity', () => {
  it('adds the tab\'s ?as= to a bare path', () => {
    expect(carryDevIdentity('/documents/abc', '?as=connor')).toBe('/documents/abc?as=connor');
  });

  it('keeps the path\'s own query and fragment', () => {
    expect(carryDevIdentity('/documents/abc?history=1#c-2', '?as=frank&x=1'))
      .toBe('/documents/abc?history=1&as=frank#c-2');
    expect(carryDevIdentity('/documents/abc?type=presentation', 'as=connor'))
      .toBe('/documents/abc?type=presentation&as=connor');
  });

  it('never invents one and never overrides one already on the path', () => {
    expect(carryDevIdentity('/documents/abc?history=1', '?x=1')).toBe('/documents/abc?history=1');
    expect(carryDevIdentity('/documents/abc', '')).toBe('/documents/abc');
    expect(carryDevIdentity('/documents/abc', null)).toBe('/documents/abc');
    expect(carryDevIdentity('/documents/abc?as=frank', '?as=connor')).toBe('/documents/abc?as=frank');
  });

  it('emits the one canonical spelling: the tab opened as ?as=dev-frank links as ?as=frank', () => {
    expect(carryDevIdentity('/documents/abc', '?as=dev-frank')).toBe('/documents/abc?as=frank');
    expect(carryDevIdentity('/documents/abc', '?as=Frank')).toBe('/documents/abc?as=frank');
    expect(carryDevIdentity('/documents/abc', '?as=dev-e2e-frank-abc1')).toBe('/documents/abc?as=e2e-frank-abc1');
    expect(carryDevIdentity('/documents/abc', '?as=')).toBe('/documents/abc');
    expect(asIdentitySuffix('?as=dev-connor')).toBe('?as=connor');
  });

  it('backs the run cards\' suffix helper', () => {
    expect(asIdentitySuffix('?as=connor')).toBe('?as=connor');
    expect(asIdentitySuffix('?as=connor', true)).toBe('&as=connor');
    expect(asIdentitySuffix('?x=1')).toBe('');
  });
});

function routedAt(entry: string) {
  let current = '';
  function Spy() {
    const location = useLocation();
    current = `${location.pathname}${location.search}`;
    return null;
  }
  const wrapper = ({ children }: { children: ReactNode }) => (
    <MemoryRouter initialEntries={[entry]}>
      <Routes>
        <Route path="*" element={<>{children}<Spy /></>} />
      </Routes>
    </MemoryRouter>
  );
  return { wrapper, current: () => current };
}

describe('identity-carrying navigation hooks', () => {
  it('useCarryDevIdentity reads the routed location', () => {
    const { wrapper } = routedAt('/documents?as=connor');
    const { result } = renderHook(() => useCarryDevIdentity(), { wrapper });
    expect(result.current('/documents/abc?history=1')).toBe('/documents/abc?history=1&as=connor');
  });

  it('useNavigateWithIdentity carries ?as= onto string destinations', () => {
    const router = routedAt('/documents?as=connor');
    const { result } = renderHook(() => useNavigateWithIdentity(), { wrapper: router.wrapper });
    act(() => { void result.current('/documents/abc?type=presentation'); });
    expect(router.current()).toBe('/documents/abc?type=presentation&as=connor');
  });

  it('useNavigateWithIdentity leaves object destinations to the caller', () => {
    const router = routedAt('/social/chat?as=connor');
    const { result } = renderHook(() => useNavigateWithIdentity(), { wrapper: router.wrapper });
    act(() => { void result.current({ pathname: '/social/chat/c/general', search: '?panel=x' }); });
    expect(router.current()).toBe('/social/chat/c/general?panel=x');
  });

  it('useNavigateOptional carries ?as= too', () => {
    const router = routedAt('/documents/doc-1?as=frank');
    const { result } = renderHook(() => useNavigateOptional(), { wrapper: router.wrapper });
    act(() => { result.current('/documents/doc-2'); });
    expect(router.current()).toBe('/documents/doc-2?as=frank');
  });

  it('adds nothing when the tab has no ?as=', () => {
    const router = routedAt('/documents');
    const { result } = renderHook(() => useNavigateWithIdentity(), { wrapper: router.wrapper });
    act(() => { void result.current('/documents/abc'); });
    expect(router.current()).toBe('/documents/abc');
  });
});

describe('normalizeDevIdentityParam / devIdentityParam', () => {
  it('accepts the first name and the dev- id alike, and means the same person', () => {
    expect(normalizeDevIdentityParam('frank')).toBe('frank');
    expect(normalizeDevIdentityParam('dev-frank')).toBe('frank');
    expect(normalizeDevIdentityParam(' Dev-Frank ')).toBe('frank');
    expect(normalizeDevIdentityParam('dev-')).toBeNull();
    expect(normalizeDevIdentityParam('')).toBeNull();
    expect(normalizeDevIdentityParam(null)).toBeNull();
    expect(devIdentityParam('?x=1&as=dev-grace')).toBe('grace');
    expect(devIdentityParam('?x=1')).toBeNull();
  });
});

describe('resolveDevIdentityOverride', () => {
  const names = ['Alice', 'Frank', 'Grace'];
  it('names a person by first name or dev- id, an e2e subject, and never guesses', () => {
    expect(resolveDevIdentityOverride('frank', names)).toEqual({ kind: 'named', first: 'Frank' });
    expect(resolveDevIdentityOverride('dev-frank', names)).toEqual({ kind: 'named', first: 'Frank' });
    expect(resolveDevIdentityOverride('e2e-grace-7f', names)).toEqual({ kind: 'e2e', sub: 'dev-e2e-grace-7f', base: 'Grace' });
    expect(resolveDevIdentityOverride('dev-e2e-grace-7f', names)).toEqual({ kind: 'e2e', sub: 'dev-e2e-grace-7f', base: 'Grace' });
    expect(resolveDevIdentityOverride('dev-frankk', names)).toEqual({ kind: 'unknown', requested: 'dev-frankk', normalized: 'frankk' });
    expect(resolveDevIdentityOverride('nobody', names)).toEqual({ kind: 'unknown', requested: 'nobody', normalized: 'nobody' });
    expect(resolveDevIdentityOverride(null, names)).toBeNull();
    expect(resolveDevIdentityOverride('', names)).toBeNull();
  });
});

// Security review 2026-11-07, package 17: the `?as=` identity override shipped
// in the production bundle. It is a development-build feature only.
describe('production build (import.meta.env.DEV false)', () => {
  afterEach(() => { vi.unstubAllEnvs(); });

  it('ignores ?as= entirely', () => {
    vi.stubEnv('DEV', false);
    expect(devIdentityParam('?as=frank')).toBeNull();
    expect(resolveDevIdentityOverride('frank', ['Frank'])).toBeNull();
    expect(carryDevIdentity('/documents/abc', '?as=frank')).toBe('/documents/abc');
  });

  it('still works in a development build', () => {
    vi.stubEnv('DEV', true);
    expect(devIdentityParam('?as=frank')).toBe('frank');
  });
});
