// frontend/src/components/pipelines/context/__tests__/agentToolReducer.test.ts
//
// Coverage for the PipelineRunsContext reducer's `pipeline.step.agent.tool`
// handler — the live half of the agent trace. The fold is what makes a
// RUNNING agent step paint its tool calls; a silent default-case
// fallthrough here (the same failure mode visionReducer froze against in
// commit ee884bf) would regress the timeline back to appear-only-on-
// completion without breaking any other test.

import { describe, test, expect } from 'vitest';
import { reduceEvent } from '../PipelineRunsContext';
import type { PipelineRun } from '../../../../types/pipeline';

const RUN_ID = 'run_agent_1';
const STEP_ID = 'agent-step';
const T0 = '2026-08-24T10:00:00.000Z';
const T1 = '2026-08-24T10:00:01.000Z';
const T2 = '2026-08-24T10:00:02.000Z';

function baseState(): Record<string, PipelineRun> {
  return {
    [RUN_ID]: {
      id: RUN_ID,
      pipelineId: 'pl_agent',
      pipelineVersion: 1,
      status: 'running',
      startedAt: T0,
      triggeredBy: { userId: 'u1', triggerType: 'manual' },
      steps: {},
      currentStepIds: [STEP_ID],
    },
  };
}

function toolEvent(overrides: Record<string, unknown> = {}) {
  return {
    runId: RUN_ID,
    stepId: STEP_ID,
    callIndex: 0,
    name: 'Read',
    phase: 'start',
    at: T1,
    ...overrides,
  };
}

describe('PipelineRunsContext reducer — pipeline.step.agent.tool', () => {
  test("phase 'start' opens an in-flight call at callIndex", () => {
    const next = reduceEvent(baseState(), 'pipeline.step.agent.tool', toolEvent());
    const calls = next[RUN_ID]?.steps[STEP_ID]?.agentLive?.toolCalls;
    expect(calls).toHaveLength(1);
    expect(calls?.[0]).toMatchObject({ name: 'Read', startedAt: T1, ok: false });
    expect(calls?.[0]?.endedAt).toBeUndefined(); // in flight
  });

  test("phase 'end' closes the call with ok + endedAt", () => {
    let state = reduceEvent(baseState(), 'pipeline.step.agent.tool', toolEvent());
    state = reduceEvent(state, 'pipeline.step.agent.tool', toolEvent({ phase: 'end', ok: true, at: T2 }));
    const calls = state[RUN_ID]?.steps[STEP_ID]?.agentLive?.toolCalls;
    expect(calls).toHaveLength(1);
    expect(calls?.[0]).toMatchObject({ name: 'Read', startedAt: T1, endedAt: T2, ok: true });
  });

  test('a failed call closes with ok: false', () => {
    let state = reduceEvent(baseState(), 'pipeline.step.agent.tool', toolEvent());
    state = reduceEvent(state, 'pipeline.step.agent.tool', toolEvent({ phase: 'end', ok: false, at: T2 }));
    expect(state[RUN_ID]?.steps[STEP_ID]?.agentLive?.toolCalls?.[0]?.ok).toBe(false);
  });

  test('multiple callIndexes accumulate in order', () => {
    let state = reduceEvent(baseState(), 'pipeline.step.agent.tool', toolEvent());
    state = reduceEvent(state, 'pipeline.step.agent.tool', toolEvent({ phase: 'end', ok: true, at: T1 }));
    state = reduceEvent(state, 'pipeline.step.agent.tool', toolEvent({ callIndex: 1, name: 'Grep', at: T2 }));
    const calls = state[RUN_ID]?.steps[STEP_ID]?.agentLive?.toolCalls;
    expect(calls).toHaveLength(2);
    expect(calls?.[0]?.name).toBe('Read');
    expect(calls?.[0]?.endedAt).toBe(T1);
    expect(calls?.[1]?.name).toBe('Grep');
    expect(calls?.[1]?.endedAt).toBeUndefined();
  });

  test("an 'end' that beats its 'start' (reconnect replay) still renders a bar", () => {
    const next = reduceEvent(baseState(), 'pipeline.step.agent.tool', toolEvent({ phase: 'end', ok: true, at: T2 }));
    const calls = next[RUN_ID]?.steps[STEP_ID]?.agentLive?.toolCalls;
    expect(calls?.[0]).toMatchObject({ name: 'Read', startedAt: T2, endedAt: T2, ok: true });
  });

  test("re-delivered 'start' is idempotent — does not reset an open call", () => {
    let state = reduceEvent(baseState(), 'pipeline.step.agent.tool', toolEvent({ at: T1 }));
    state = reduceEvent(state, 'pipeline.step.agent.tool', toolEvent({ at: T2 }));
    expect(state[RUN_ID]?.steps[STEP_ID]?.agentLive?.toolCalls?.[0]?.startedAt).toBe(T1);
  });

  test('a skipped callIndex is filled with a zero-length marker, not undefined', () => {
    const next = reduceEvent(baseState(), 'pipeline.step.agent.tool', toolEvent({ callIndex: 2, at: T2 }));
    const calls = next[RUN_ID]?.steps[STEP_ID]?.agentLive?.toolCalls;
    expect(calls).toHaveLength(3);
    expect(calls?.[0]?.name).toBe('(missed)');
    expect(calls?.[1]?.name).toBe('(missed)');
    expect(calls?.[2]?.name).toBe('Read');
  });

  test('unknown run is a no-op', () => {
    const state = baseState();
    const next = reduceEvent(state, 'pipeline.step.agent.tool', toolEvent({ runId: 'other-run' }));
    expect(next).toBe(state);
  });

  test('malformed payloads are dropped (bad callIndex / phase)', () => {
    const state = baseState();
    expect(reduceEvent(state, 'pipeline.step.agent.tool', toolEvent({ callIndex: -1 }))).toBe(state);
    expect(reduceEvent(state, 'pipeline.step.agent.tool', toolEvent({ callIndex: 999999 }))).toBe(state);
    expect(reduceEvent(state, 'pipeline.step.agent.tool', toolEvent({ phase: 'oops' }))).toBe(state);
    expect(reduceEvent(state, 'pipeline.step.agent.tool', toolEvent({ name: 42 }))).toBe(state);
  });

  test('does not disturb other step state (started/completed lifecycle intact)', () => {
    let state = reduceEvent(baseState(), 'pipeline.step.started', {
      runId: RUN_ID,
      stepId: STEP_ID,
      nodeType: 'agent',
      at: T0,
    });
    state = reduceEvent(state, 'pipeline.step.agent.tool', toolEvent());
    const step = state[RUN_ID]?.steps[STEP_ID];
    expect(step?.status).toBe('running');
    expect(step?.startedAt).toBe(T0);
    expect(step?.agentLive?.toolCalls).toHaveLength(1);
  });
});
