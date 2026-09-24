// NFR #170: the run pane survives frames that arrive out of order.
import { describe, expect, it } from 'vitest';
import { reduceEvent } from '../PipelineRunsContext';

const started = { runId: 'r1', pipelineId: 'p1', triggeredBy: { userId: 'u', triggerType: 'manual', payload: {} }, at: '2026-09-24T03:00:00.000Z' };

describe('reduceEvent out of order', () => {
  it('a step before its run start opens the run, and the late start keeps the step', () => {
    let s = reduceEvent({}, 'pipeline.step.started', { runId: 'r1', stepId: 'a', runSeq: 2, at: '2026-09-24T03:00:00.050Z' });
    expect(s.r1.steps.a.status).toBe('running');
    s = reduceEvent(s, 'pipeline.run.started', started);
    expect(s.r1.steps.a.status).toBe('running');
    expect(s.r1.pipelineId).toBe('p1');
    expect(s.r1.startedAt).toBe(started.at);
    expect(s.r1.triggeredBy.userId).toBe('u');
    s = reduceEvent(s, 'pipeline.step.completed', { runId: 'r1', stepId: 'a', durationMs: 5, at: '2026-09-24T03:00:00.100Z' });
    s = reduceEvent(s, 'pipeline.run.completed', { runId: 'r1', durationMs: 120, at: '2026-09-24T03:00:00.120Z' });
    expect(s.r1.status).toBe('completed');
    expect(s.r1.steps.a.status).toBe('completed');
  });
});

describe('reduceEvent: unknown runs', () => {
  it('ignores an unnumbered or mid-run frame for a run it never heard start', () => {
    expect(reduceEvent({}, 'pipeline.step.started', { runId: 'g', stepId: 'a', at: 't' })).toEqual({});
    expect(reduceEvent({}, 'pipeline.step.started', { runId: 'g', stepId: 'a', runSeq: 9, at: 't' })).toEqual({});
  });
});
