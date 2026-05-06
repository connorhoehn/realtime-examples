// frontend/src/hooks/__tests__/useApiCall.test.ts
//
// Tests for useApiCall: loading state, data on success, error on failure,
// retry re-uses last args, and reset clears all state.

import { describe, it, expect, vi, afterEach } from 'vitest';
import { renderHook, act } from '@testing-library/react';
import { useApiCall } from '../useApiCall';

afterEach(() => {
  vi.restoreAllMocks();
});

// ---------------------------------------------------------------------------
// Initial state
// ---------------------------------------------------------------------------

describe('useApiCall — initial state', () => {
  it('starts with data=null, loading=false, error=null', () => {
    const { result } = renderHook(() => useApiCall(vi.fn()));
    expect(result.current.data).toBeNull();
    expect(result.current.loading).toBe(false);
    expect(result.current.error).toBeNull();
  });
});

// ---------------------------------------------------------------------------
// Successful execute
// ---------------------------------------------------------------------------

describe('useApiCall — execute success', () => {
  it('sets loading=true while the call is in-flight', async () => {
    let resolve!: (v: string) => void;
    const fn = vi.fn(() => new Promise<string>((res) => { resolve = res; }));

    const { result } = renderHook(() => useApiCall(fn));

    act(() => {
      void result.current.execute();
    });
    expect(result.current.loading).toBe(true);
    await act(async () => resolve('done'));
  });

  it('sets data to the resolved value', async () => {
    const fn = vi.fn().mockResolvedValue({ id: 42 });
    const { result } = renderHook(() => useApiCall(fn));

    await act(async () => {
      await result.current.execute();
    });

    expect(result.current.data).toEqual({ id: 42 });
  });

  it('clears loading after success', async () => {
    const fn = vi.fn().mockResolvedValue('ok');
    const { result } = renderHook(() => useApiCall(fn));

    await act(async () => { await result.current.execute(); });

    expect(result.current.loading).toBe(false);
  });

  it('passes arguments through to the wrapped function', async () => {
    const fn = vi.fn().mockResolvedValue(null);
    const { result } = renderHook(() => useApiCall(fn));

    await act(async () => {
      await result.current.execute('arg1', 42);
    });

    expect(fn).toHaveBeenCalledWith('arg1', 42);
  });
});

// ---------------------------------------------------------------------------
// Error path
// ---------------------------------------------------------------------------

describe('useApiCall — execute failure', () => {
  it('sets error message on thrown Error', async () => {
    const fn = vi.fn().mockRejectedValue(new Error('fetch failed'));
    const { result } = renderHook(() => useApiCall(fn));

    await act(async () => { await result.current.execute(); });

    expect(result.current.error).toBe('fetch failed');
    expect(result.current.data).toBeNull();
  });

  it('converts non-Error thrown values to string', async () => {
    const fn = vi.fn().mockRejectedValue('string error');
    const { result } = renderHook(() => useApiCall(fn));

    await act(async () => { await result.current.execute(); });

    expect(result.current.error).toBe('string error');
  });

  it('clears loading after failure', async () => {
    const fn = vi.fn().mockRejectedValue(new Error('boom'));
    const { result } = renderHook(() => useApiCall(fn));

    await act(async () => { await result.current.execute(); });

    expect(result.current.loading).toBe(false);
  });

  it('clears previous error on subsequent successful execute', async () => {
    const fn = vi.fn()
      .mockRejectedValueOnce(new Error('first error'))
      .mockResolvedValueOnce('ok');

    const { result } = renderHook(() => useApiCall(fn));

    await act(async () => { await result.current.execute(); });
    expect(result.current.error).toBe('first error');

    await act(async () => { await result.current.execute(); });
    expect(result.current.error).toBeNull();
  });
});

// ---------------------------------------------------------------------------
// retry
// ---------------------------------------------------------------------------

describe('useApiCall — retry', () => {
  it('re-calls the function with the same args as the last execute', async () => {
    const fn = vi.fn().mockResolvedValue('result');
    const { result } = renderHook(() => useApiCall(fn));

    await act(async () => { await result.current.execute('x', 99); });
    await act(async () => { await result.current.retry(); });

    expect(fn).toHaveBeenCalledTimes(2);
    expect(fn.mock.calls[1]).toEqual(['x', 99]);
  });
});

// ---------------------------------------------------------------------------
// reset
// ---------------------------------------------------------------------------

describe('useApiCall — reset', () => {
  it('clears data, error, and loading', async () => {
    const fn = vi.fn().mockResolvedValue({ answer: 42 });
    const { result } = renderHook(() => useApiCall(fn));

    await act(async () => { await result.current.execute(); });
    expect(result.current.data).toEqual({ answer: 42 });

    act(() => { result.current.reset(); });

    expect(result.current.data).toBeNull();
    expect(result.current.error).toBeNull();
    expect(result.current.loading).toBe(false);
  });

  it('clears error state', async () => {
    const fn = vi.fn().mockRejectedValue(new Error('oops'));
    const { result } = renderHook(() => useApiCall(fn));

    await act(async () => { await result.current.execute(); });
    expect(result.current.error).toBe('oops');

    act(() => { result.current.reset(); });

    expect(result.current.error).toBeNull();
  });
});
