// frontend/src/components/observability/__tests__/usePipelineModuleDashboard.test.tsx
//
// Coverage for `usePipelineModuleDashboard` — the hook that polls
// /api/pipelines/dashboard-data and surfaces the module-shaped payload
// (summary KPIs + alerts) for the MetricsPage "Active modules" section.

import { describe, test, expect, beforeEach, afterEach, vi } from 'vitest';
import { act, renderHook, waitFor } from '@testing-library/react';
import {
  usePipelineModuleDashboard,
  type PipelineModuleDashboard,
} from '../hooks/usePipelineModuleDashboard';

const STUB_PAYLOAD: PipelineModuleDashboard = {
  moduleId: 'pipeline',
  moduleName: 'Pipeline',
  state: 'running',
  summary: {
    totalResources: 42,
    healthyResources: 40,
    activeConnections: 2,
    throughput: 1.5,
  },
  charts: [
    {
      title: 'Run Outcomes',
      type: 'bar',
      data: { completed: 40, failed: 1, active: 1 },
    },
  ],
  alerts: [],
  source: 'stub',
};

let fetchSpy: ReturnType<typeof vi.spyOn>;

beforeEach(() => {
  fetchSpy = vi
    .spyOn(global, 'fetch')
    .mockResolvedValue(
      new Response(JSON.stringify(STUB_PAYLOAD), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      }),
    );
});

afterEach(() => {
  fetchSpy.mockRestore();
  vi.restoreAllMocks();
});

describe('usePipelineModuleDashboard', () => {
  test('fetches /api/pipelines/dashboard-data and exposes the payload', async () => {
    const { result } = renderHook(() => usePipelineModuleDashboard());

    await waitFor(() => {
      expect(result.current.loading).toBe(false);
    });

    expect(result.current.data).toEqual(STUB_PAYLOAD);
    expect(result.current.error).toBeNull();
    expect(fetchSpy).toHaveBeenCalledTimes(1);
    const [url, init] = fetchSpy.mock.calls[0] as [string, RequestInit];
    expect(url).toMatch(/\/api\/pipelines\/dashboard-data$/);
    expect(init.credentials).toBe('same-origin');
  });

  test('surfaces an error on non-OK response and keeps loading=false', async () => {
    fetchSpy.mockResolvedValueOnce(
      new Response(JSON.stringify({ source: 'error', error: 'bridge boom' }), {
        status: 500,
        headers: { 'Content-Type': 'application/json' },
      }),
    );

    const { result } = renderHook(() => usePipelineModuleDashboard());

    await waitFor(() => {
      expect(result.current.loading).toBe(false);
    });

    expect(result.current.error).toBe('bridge boom');
    expect(result.current.data).toBeNull();
  });

  test('refresh() re-fetches and updates data', async () => {
    const { result } = renderHook(() => usePipelineModuleDashboard());

    await waitFor(() => expect(result.current.data).toEqual(STUB_PAYLOAD));

    const next: PipelineModuleDashboard = {
      ...STUB_PAYLOAD,
      summary: { ...STUB_PAYLOAD.summary, totalResources: 99 },
    };
    fetchSpy.mockResolvedValueOnce(
      new Response(JSON.stringify(next), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      }),
    );

    await act(async () => {
      await result.current.refresh();
    });

    expect(result.current.data?.summary.totalResources).toBe(99);
  });
});
