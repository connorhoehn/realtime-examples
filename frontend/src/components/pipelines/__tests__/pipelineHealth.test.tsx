// frontend/src/components/pipelines/__tests__/pipelineHealth.test.tsx
//
// `usePipelineHealth` — the last-run verdict behind the pipelines list.
//
// The properties that matter here are all about NOT LYING when the answer is
// incomplete: a budget-capped probe must report "not measured" rather than
// "never run", it must stop on a 429 rather than storming the read budget,
// and it must fall back to local run history instead of going blank.

import { describe, test, expect, beforeEach, vi } from 'vitest';
import { renderHook, waitFor, act } from '@testing-library/react';
import type { PipelineRun, RunStatus } from '../../../types/pipeline';

const listPipelineRuns = vi.fn();
const isRateLimited = vi.fn(() => false);

vi.mock('../../../api/pipelineRuns', () => ({
  listPipelineRuns: (...args: unknown[]) => listPipelineRuns(...args),
}));
vi.mock('../../../api/rateLimitGate', () => ({
  isRateLimited: () => isRateLimited(),
  throwIfRateLimited: () => {},
  checkResponseForRateLimit: () => {},
}));

import {
  usePipelineHealth,
  summarizeRuns,
  healthRank,
  __resetPipelineHealthCache,
} from '../hooks/usePipelineHealth';
import { appendRun, clearRuns } from '../persistence/runHistory';

// ---------------------------------------------------------------------------
// Fixtures
// ---------------------------------------------------------------------------

let clock = 0;
function run(status: RunStatus, startedAt?: string): PipelineRun {
  clock += 1;
  return {
    id: `run-${clock}`,
    pipelineId: 'p',
    pipelineVersion: 1,
    status,
    triggeredBy: { triggerType: 'manual', userId: 'u', payload: {} },
    ownerNodeId: 'node-1',
    startedAt: startedAt ?? new Date(2026, 0, clock).toISOString(),
    currentStepIds: [],
    steps: {},
    context: {},
  } as PipelineRun;
}

beforeEach(() => {
  clock = 0;
  listPipelineRuns.mockReset();
  isRateLimited.mockReset();
  isRateLimited.mockReturnValue(false);
  __resetPipelineHealthCache();
  localStorage.clear();
});

// ---------------------------------------------------------------------------
// Pure folding
// ---------------------------------------------------------------------------

describe('summarizeRuns', () => {
  test('no runs is "never", not "unknown"', () => {
    expect(summarizeRuns([], false).state).toBe('never');
  });

  test('a completed latest run with a clean history is "ok"', () => {
    const h = summarizeRuns([run('completed'), run('completed')], false);
    expect(h.state).toBe('ok');
    expect(h.recentFailures).toBe(0);
  });

  test('a failed latest run is "failed"', () => {
    expect(summarizeRuns([run('failed')], false).state).toBe('failed');
  });

  test('a rejected run counts as a failure, not a success', () => {
    // Approve and reject used to render identically. They are opposites.
    const h = summarizeRuns([run('rejected')], false);
    expect(h.state).toBe('failed');
    expect(h.recentFailures).toBe(1);
  });

  test('latest passed but earlier ones failed is "attention", not "ok"', () => {
    // The whole point of pulling five runs instead of one: a pipeline that
    // fails one run in three is not healthy, and only the newest run is green.
    const older = run('failed', '2026-01-01T00:00:00.000Z');
    const newer = run('completed', '2026-01-02T00:00:00.000Z');
    const h = summarizeRuns([older, newer], false);
    expect(h.state).toBe('attention');
    expect(h.lastRun?.id).toBe(newer.id);
    expect(h.recentFailures).toBe(1);
    expect(h.recentTotal).toBe(2);
  });

  test('an in-flight latest run is "running" even with failures behind it', () => {
    const h = summarizeRuns([
      run('failed', '2026-01-01T00:00:00.000Z'),
      run('running', '2026-01-02T00:00:00.000Z'),
    ], false);
    expect(h.state).toBe('running');
  });

  test('an unsorted list still picks the newest run', () => {
    const h = summarizeRuns([
      run('completed', '2026-01-01T00:00:00.000Z'),
      run('failed', '2026-01-05T00:00:00.000Z'),
      run('completed', '2026-01-03T00:00:00.000Z'),
    ], false);
    expect(h.state).toBe('failed');
  });
});

describe('healthRank', () => {
  test('sorts broken pipelines to the top and unmeasured ones to the bottom', () => {
    const order = (['ok', 'unknown', 'failed', 'never', 'attention', 'running'] as const)
      .slice()
      .sort((a, b) => healthRank(a) - healthRank(b));
    expect(order).toEqual(['failed', 'attention', 'running', 'ok', 'never', 'unknown']);
  });
});

// ---------------------------------------------------------------------------
// The hook
// ---------------------------------------------------------------------------

describe('usePipelineHealth', () => {
  test('folds API runs into a per-pipeline verdict', async () => {
    listPipelineRuns.mockImplementation((id: string) =>
      Promise.resolve({ runs: id === 'bad' ? [run('failed')] : [run('completed')] }),
    );

    const { result } = renderHook(() => usePipelineHealth(['good', 'bad']));

    await waitFor(() => expect(result.current.loading).toBe(false));
    expect(result.current.health.good.state).toBe('ok');
    expect(result.current.health.bad.state).toBe('failed');
  });

  test('an empty API answer is "never run"', async () => {
    listPipelineRuns.mockResolvedValue({ runs: [] });
    const { result } = renderHook(() => usePipelineHealth(['p1']));
    await waitFor(() => expect(result.current.loading).toBe(false));
    expect(result.current.health.p1.state).toBe('never');
  });

  test('pipelines past the probe cap are "unknown", not "never run"', async () => {
    // The distinction the whole column rests on. A capped probe that reported
    // its own silence as "no runs" would tell every user with more than
    // twenty pipelines that most of them had never executed.
    listPipelineRuns.mockResolvedValue({ runs: [run('completed')] });

    const { result } = renderHook(() =>
      usePipelineHealth(['a', 'b', 'c'], { limit: 2 }),
    );
    await waitFor(() => expect(result.current.loading).toBe(false));

    expect(result.current.probedIds).toHaveLength(2);
    const unprobed = ['a', 'b', 'c'].filter(id => !result.current.probedIds.includes(id));
    expect(unprobed).toHaveLength(1);
    expect(result.current.health[unprobed[0]].state).toBe('unknown');
    expect(listPipelineRuns).toHaveBeenCalledTimes(2);
  });

  test('an unprobed pipeline still shows local run history when it has some', async () => {
    listPipelineRuns.mockResolvedValue({ runs: [run('completed')] });
    appendRun('c', run('failed'));

    const { result } = renderHook(() =>
      usePipelineHealth(['a', 'b', 'c'], { limit: 2 }),
    );
    await waitFor(() => expect(result.current.loading).toBe(false));

    expect(result.current.health.c.state).toBe('failed');
    expect(result.current.health.c.cached).toBe(true);
    clearRuns('c');
  });

  test('a 429 stops the fan-out and marks the result degraded', async () => {
    // The failure this guards: an unbounded probe was what exhausted the
    // 200-GET/min read budget and 429-stormed every other pipeline surface.
    let calls = 0;
    listPipelineRuns.mockImplementation(() => {
      calls += 1;
      return Promise.resolve({ runs: [run('completed')] });
    });
    // Trip the gate after the first batch of four.
    isRateLimited.mockImplementation(() => calls >= 4);

    const ids = Array.from({ length: 12 }, (_, i) => `p${i}`);
    const { result } = renderHook(() => usePipelineHealth(ids));

    await waitFor(() => expect(result.current.loading).toBe(false));
    expect(result.current.degraded).toBe(true);
    expect(calls).toBeLessThanOrEqual(4);
    // Everything the probe never reached is honest about it.
    expect(result.current.health.p11.state).toBe('unknown');
  });

  test('a thrown request falls back to local history rather than going blank', async () => {
    listPipelineRuns.mockRejectedValue(new Error('boom'));
    appendRun('p1', run('completed'));

    const { result } = renderHook(() => usePipelineHealth(['p1']));
    await waitFor(() => expect(result.current.loading).toBe(false));

    expect(result.current.health.p1.state).toBe('ok');
    expect(result.current.health.p1.cached).toBe(true);
    clearRuns('p1');
  });

  test('a second mount inside the TTL is served from cache, not the network', async () => {
    listPipelineRuns.mockResolvedValue({ runs: [run('completed')] });

    const first = renderHook(() => usePipelineHealth(['p1']));
    await waitFor(() => expect(first.result.current.loading).toBe(false));
    expect(listPipelineRuns).toHaveBeenCalledTimes(1);
    act(() => first.unmount());

    const second = renderHook(() => usePipelineHealth(['p1']));
    await waitFor(() => expect(second.result.current.loading).toBe(false));
    expect(listPipelineRuns).toHaveBeenCalledTimes(1);
    expect(second.result.current.health.p1.state).toBe('ok');
  });

  test('an empty id list settles immediately without a request', async () => {
    const { result } = renderHook(() => usePipelineHealth([]));
    await waitFor(() => expect(result.current.loading).toBe(false));
    expect(listPipelineRuns).not.toHaveBeenCalled();
  });
});
