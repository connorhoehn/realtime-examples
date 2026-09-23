// A finished run never goes back to running on the run page (loop r70). Live
// 2026-09-23: deck-revise 15655b83 — the run record said completed, the runs
// LIST row still said running, the runs context was seeded from the list, and
// the page took the context's status unconditionally: "Running" after reload.
import { describe, it, expect } from 'vitest';
import type { PipelineRun } from '../../../types/pipeline';
import { mergeRunLevel } from '../runsUtils';
import { reduceEvent } from '../context/PipelineRunsContext';

function run(over: Partial<PipelineRun>): PipelineRun {
  return {
    id: 'r', pipelineId: 'deck-revise', pipelineVersion: 1, status: 'running',
    triggeredBy: { triggerType: 'manual' } as PipelineRun['triggeredBy'], ownerNodeId: 'n',
    startedAt: '2026-09-23T11:32:32.006Z', currentStepIds: [], steps: {}, context: {},
    ...over,
  } as PipelineRun;
}

const completed = run({ status: 'completed', completedAt: '2026-09-23T11:32:37.549Z', durationMs: 5543 });

describe('mergeRunLevel', () => {
  it('a stale running list row does not un-finish the run record', () => {
    const merged = mergeRunLevel(completed, run({ status: 'running', currentStepIds: ['write'] }));
    expect(merged.status).toBe('completed');
    expect(merged.currentStepIds).toEqual([]);
    expect(merged.completedAt).toBe('2026-09-23T11:32:37.549Z');
    expect(merged.durationMs).toBe(5543);
  });

  it('live wins while the record is still running, and when live itself finished', () => {
    expect(mergeRunLevel(run({}), run({ status: 'completed', completedAt: 'x' })).status).toBe('completed');
    expect(mergeRunLevel(run({ status: 'pending' }), run({ status: 'running' })).status).toBe('running');
  });

  it('a resume after the recorded finish is running again', () => {
    const failed = run({ status: 'failed', completedAt: '2026-09-23T11:00:00.000Z' });
    const resumed = run({ status: 'running', resumeHistory: [{ fromNodeId: 'write', at: '2026-09-23T11:05:00.000Z' }] as PipelineRun['resumeHistory'] });
    expect(mergeRunLevel(failed, resumed).status).toBe('running');
  });
});

describe('reduceEvent pipeline.run.started', () => {
  it('a started event replayed after the finish is ignored', () => {
    const state = { r: completed };
    const next = reduceEvent(state, 'pipeline.run.started', { runId: 'r', pipelineId: 'deck-revise', at: '2026-09-23T11:32:32.006Z', triggeredBy: { triggerType: 'manual' } });
    expect(next.r.status).toBe('completed');
  });

  it('a later start (resume) still applies', () => {
    const state = { r: completed };
    const next = reduceEvent(state, 'pipeline.run.started', { runId: 'r', pipelineId: 'deck-revise', at: '2026-09-23T11:40:00.000Z', triggeredBy: { triggerType: 'manual' } });
    expect(next.r.status).toBe('running');
  });
});
