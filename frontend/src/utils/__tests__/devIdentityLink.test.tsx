import { describe, expect, it } from 'vitest';
import { renderHook } from '@testing-library/react';
import { MemoryRouter, Route, Routes, useLocation } from 'react-router';
import type { ReactNode } from 'react';
import { act } from 'react';
import { carryDevIdentity, useCarryDevIdentity, useNavigateWithIdentity } from '../devIdentityLink';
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
