// frontend/src/components/pipelines/persistence/__tests__/runHistory.test.ts
//
// Tests for listRuns, getRun, appendRun, clearRuns from runHistory.ts.
// Uses jsdom's localStorage (vitest environment: jsdom).

import { describe, it, expect, beforeEach } from 'vitest';
import { listRuns, getRun, appendRun, clearRuns } from '../runHistory';
import type { PipelineRun } from '../../../../types/pipeline';

function makeRun(id: string, startedAt = '2025-06-01T00:00:00Z'): PipelineRun {
  return {
    id,
    pipelineId: 'pd-1',
    pipelineVersion: 1,
    status: 'success',
    triggeredBy: { triggerType: 'manual', payload: {} },
    ownerNodeId: 'n1',
    startedAt,
    currentStepIds: [],
    steps: {},
    context: {},
  };
}

const PID = 'pd-1';

beforeEach(() => {
  localStorage.clear();
});

// ---------------------------------------------------------------------------
// listRuns
// ---------------------------------------------------------------------------

describe('listRuns', () => {
  it('returns [] when no runs are stored', () => {
    expect(listRuns(PID)).toEqual([]);
  });

  it('returns [] for corrupted JSON', () => {
    localStorage.setItem('ws_pipeline_runs_v1:pd-1', 'not-json');
    expect(listRuns(PID)).toEqual([]);
  });

  it('returns [] when stored value is not an array', () => {
    localStorage.setItem('ws_pipeline_runs_v1:pd-1', JSON.stringify({ id: 'bad' }));
    expect(listRuns(PID)).toEqual([]);
  });

  it('returns stored runs', () => {
    const run = makeRun('r1');
    localStorage.setItem('ws_pipeline_runs_v1:pd-1', JSON.stringify([run]));
    const result = listRuns(PID);
    expect(result).toHaveLength(1);
    expect(result[0].id).toBe('r1');
  });
});

// ---------------------------------------------------------------------------
// getRun
// ---------------------------------------------------------------------------

describe('getRun', () => {
  it('returns null when run does not exist', () => {
    expect(getRun(PID, 'missing')).toBeNull();
  });

  it('returns the matching run', () => {
    const run = makeRun('r42');
    appendRun(PID, run);
    expect(getRun(PID, 'r42')).not.toBeNull();
    expect(getRun(PID, 'r42')!.id).toBe('r42');
  });

  it('returns null for a different pipeline id', () => {
    appendRun(PID, makeRun('r1'));
    expect(getRun('other-pipeline', 'r1')).toBeNull();
  });
});

// ---------------------------------------------------------------------------
// appendRun
// ---------------------------------------------------------------------------

describe('appendRun', () => {
  it('persists a new run', () => {
    appendRun(PID, makeRun('r1'));
    expect(listRuns(PID)).toHaveLength(1);
  });

  it('replaces an existing run with the same id', () => {
    appendRun(PID, makeRun('r1', '2025-06-01T00:00:00Z'));
    const updated: PipelineRun = { ...makeRun('r1', '2025-06-01T00:00:00Z'), status: 'failed' };
    appendRun(PID, updated);
    const runs = listRuns(PID);
    expect(runs).toHaveLength(1);
    expect(runs[0].status).toBe('failed');
  });

  it('sorts runs newest-first by startedAt', () => {
    appendRun(PID, makeRun('older', '2025-06-01T00:00:00Z'));
    appendRun(PID, makeRun('newer', '2025-06-02T00:00:00Z'));
    const runs = listRuns(PID);
    expect(runs[0].id).toBe('newer');
    expect(runs[1].id).toBe('older');
  });

  it('keeps at most 50 runs per pipeline', () => {
    for (let i = 0; i < 55; i++) {
      appendRun(PID, makeRun(`r${i}`, `2025-06-${String(i % 30 + 1).padStart(2, '0')}T${String(i).padStart(2, '0')}:00:00Z`));
    }
    expect(listRuns(PID).length).toBeLessThanOrEqual(50);
  });

  it('is scoped per pipelineId — runs do not bleed across pipelines', () => {
    appendRun('pd-A', makeRun('r1'));
    appendRun('pd-B', makeRun('r2'));
    expect(listRuns('pd-A').map((r) => r.id)).toEqual(['r1']);
    expect(listRuns('pd-B').map((r) => r.id)).toEqual(['r2']);
  });
});

// ---------------------------------------------------------------------------
// clearRuns
// ---------------------------------------------------------------------------

describe('clearRuns', () => {
  it('removes all stored runs for a pipeline', () => {
    appendRun(PID, makeRun('r1'));
    appendRun(PID, makeRun('r2'));
    clearRuns(PID);
    expect(listRuns(PID)).toEqual([]);
  });

  it('does not affect runs for other pipelines', () => {
    appendRun('pd-A', makeRun('r1'));
    appendRun('pd-B', makeRun('r2'));
    clearRuns('pd-A');
    expect(listRuns('pd-B')).toHaveLength(1);
  });

  it('is a no-op when no runs exist', () => {
    expect(() => clearRuns(PID)).not.toThrow();
    expect(listRuns(PID)).toEqual([]);
  });
});
