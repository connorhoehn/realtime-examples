// NFR #170: a run's frames reach the reducer in platform order.
import { describe, expect, it, vi } from 'vitest';
import { RunEventSequencer } from '../runEventSequencer';

type F = { eventType: string; payload: Record<string, unknown> };
const f = (eventType: string, runSeq?: number, runId = 'r1'): F => ({ eventType, payload: { runId, ...(runSeq ? { runSeq } : {}) } });

function setup(gapMs = 400) {
  vi.useFakeTimers();
  const out: string[] = [];
  const seq = new RunEventSequencer<F>({ deliver: (x) => out.push(`${x.payload.runId}:${x.eventType}`), gapMs });
  return { out, seq };
}

describe('RunEventSequencer', () => {
  it('holds a step that arrives before its run started, then releases both in order', () => {
    const { out, seq } = setup();
    seq.push(f('step.started', 2));
    expect(out).toEqual([]);
    seq.push(f('run.started', 1));
    seq.push(f('step.completed', 3));
    seq.push(f('run.completed', 4));
    expect(out).toEqual(['r1:run.started', 'r1:step.started', 'r1:step.completed', 'r1:run.completed']);
    expect(seq.reordered).toBe(1);
    vi.useRealTimers();
  });

  it('passes unnumbered frames straight through and keeps runs independent', () => {
    const { out, seq } = setup();
    seq.push(f('run.started', 1, 'a'));
    seq.push(f('step.started', 2, 'b')); // b waits for its 1
    seq.push(f('llm.token', undefined, 'a'));
    seq.push(f('run.started', 1, 'b'));
    expect(out).toEqual(['a:run.started', 'a:llm.token', 'b:run.started', 'b:step.started']);
    vi.useRealTimers();
  });

  it('gives up on a gap after gapMs and delivers what it holds in order; a late frame still arrives', () => {
    const { out, seq } = setup(400);
    seq.push(f('run.started', 1));
    seq.push(f('step.completed', 3));
    seq.push(f('run.completed', 4));
    vi.advanceTimersByTime(399);
    expect(out).toEqual(['r1:run.started']);
    vi.advanceTimersByTime(1);
    expect(out).toEqual(['r1:run.started', 'r1:step.completed', 'r1:run.completed']);
    seq.push(f('step.started', 2)); // late: delivered, not dropped
    expect(out.at(-1)).toBe('r1:step.started');
    expect(seq.gapsTimedOut).toBe(2);
    vi.useRealTimers();
  });

  it('a client that joins mid-run waits at most gapMs, gets a stand-in start, then follows the run', () => {
    const { out, seq } = setup(400);
    seq.push(f('step.started', 5));
    vi.advanceTimersByTime(400);
    seq.push(f('step.completed', 6));
    expect(out).toEqual(['r1:pipeline.run.started', 'r1:step.started', 'r1:step.completed']);
    vi.useRealTimers();
  });

  it('Loop 30: by default a gap waits at most 150 ms and asks for a resync', () => {
    vi.useFakeTimers();
    const out: string[] = []; const gaps: unknown[] = [];
    const seq = new RunEventSequencer<F>({ deliver: (x) => out.push(x.eventType), onGap: (g) => gaps.push(g) });
    seq.push(f('run.started', 1));
    seq.push(f('step.completed', 3));
    vi.advanceTimersByTime(149);
    expect(out).toEqual(['run.started']);
    vi.advanceTimersByTime(1);
    expect(out).toEqual(['run.started', 'step.completed']);
    expect(gaps).toEqual([{ runId: 'r1', missing: [2], synthesizedStart: false }]);
    vi.useRealTimers();
  });
});
