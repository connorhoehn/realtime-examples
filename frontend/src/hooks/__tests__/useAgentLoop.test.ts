/**
 * The loop, from two sources into one picture.
 *
 * The transport is not the subject here — the mapping is. Everything the lab
 * shows is derived by these pure functions, so a frame shape that changes in
 * the middleware shows up as a failure here rather than as a blank log in the
 * browser.
 */
import { describe, expect, it } from 'vitest';
import {
  agentLoopReducer,
  isTerminalRunStatus,
  labEventFromFrame,
  labStatusOf,
  labStepsOf,
  parseSseChunk,
  settledAt,
  type AgentLoopView,
} from '../useAgentLoop';

const view = (over: Partial<AgentLoopView> = {}): AgentLoopView => ({
  runId: 'run-1',
  pipelineId: 'chat-agent-loop',
  status: 'running',
  model: 'sonnet',
  contextBudgetTokens: 200_000,
  contextTokens: 42_000,
  iterations: 1,
  lab: { sessionId: 's-1', boxId: 'b-1', runtime: 'devbox' },
  steps: [{ id: 's1', nodeId: 'agent:s1', title: 'Plan the meeting', kind: 'meeting', status: 'running', iterations: 1, contextTokens: 42_000, tokensIn: 100, tokensOut: 50 }],
  plan: { source: 'planner', steps: [{ id: 's1', title: 'Plan the meeting', kind: 'meeting' }] },
  ...over,
});

describe('labStatusOf', () => {
  it('is planning before anything has been read', () => {
    expect(labStatusOf(null)).toBe('planning');
  });

  it('is running while a step is mid-task, and waiting between iterations', () => {
    expect(labStatusOf(view())).toBe('running');
    expect(labStatusOf(view({ steps: [{ ...view().steps[0]!, status: 'pending' }] }))).toBe('waiting');
  });

  it('says budget rather than done when a step spent its context', () => {
    const spent = view({ status: 'completed', steps: [{ ...view().steps[0]!, status: 'completed', stopReason: 'budget' }] });
    expect(labStatusOf(spent)).toBe('budget');
  });

  it('maps the run\'s own terminal words', () => {
    expect(labStatusOf(view({ status: 'completed' }))).toBe('done');
    expect(labStatusOf(view({ status: 'failed' }))).toBe('failed');
    expect(labStatusOf(view({ status: 'cancelled' }))).toBe('stopped');
  });

  it('is planning while the plan has not landed — the state the lab opens in', () => {
    expect(labStatusOf(view({ status: 'planning', steps: [], plan: { source: 'pending', steps: [] }, lab: { runtime: 'pending' } }))).toBe('planning');
  });

  it('is starting while there is no workspace yet', () => {
    expect(labStatusOf(view({ status: 'running', lab: { runtime: 'pending' }, steps: [{ ...view().steps[0]!, status: 'pending' }] }))).toBe('starting');
  });
});

describe('labStepsOf', () => {
  it('translates the run\'s step words into the rail\'s five', () => {
    const steps = labStepsOf(view({
      steps: [
        { id: 's1', nodeId: 'agent:s1', title: 'A', kind: 'meeting', status: 'completed', iterations: 2, contextTokens: 10, tokensIn: 0, tokensOut: 0 },
        { id: 's2', nodeId: 'agent:s2', title: 'B', kind: 'deck', status: 'in_progress', iterations: 1, contextTokens: 5, tokensIn: 0, tokensOut: 0 },
        { id: 's3', nodeId: 'agent:s3', title: 'C', kind: 'other', status: 'whatever', iterations: 0, contextTokens: 0, tokensIn: 0, tokensOut: 0 },
      ],
    }));
    expect(steps.map((s) => s.status)).toEqual(['done', 'running', 'pending']);
    expect(steps[0]).toMatchObject({ id: 's1', title: 'A', kind: 'meeting', iterations: 2, contextTokens: 10 });
  });
});

describe('isTerminalRunStatus', () => {
  it('stops the poll on every word the run can finish with', () => {
    for (const s of ['completed', 'failed', 'cancelled', 'stopped']) expect(isTerminalRunStatus(s)).toBe(true);
    for (const s of ['running', 'pending', 'queued']) expect(isTerminalRunStatus(s)).toBe(false);
  });
});

describe('labEventFromFrame', () => {
  const ts = '2026-09-21T10:00:00.000Z';

  it('maps each frame the middleware re-frames, carrying mock through', () => {
    expect(labEventFromFrame({ type: 'task_started', prompt: 'build the deck\nand stop', model: 'sonnet', ts, mock: true }, 'a'))
      .toEqual({ id: 'a', at: ts, mock: true, kind: 'command', text: 'build the deck', detail: 'model: sonnet' });
    expect(labEventFromFrame({ type: 'assistant', text: 'Starting work', ts, mock: true }, 'b'))
      .toEqual({ id: 'b', at: ts, mock: true, kind: 'text', text: 'Starting work' });
    expect(labEventFromFrame({ type: 'tool_use', name: 'Bash', input: { command: 'ls' }, ts }, 'c'))
      .toEqual({ id: 'c', at: ts, kind: 'tool', text: 'Bash', detail: '{\n  "command": "ls"\n}' });
    expect(labEventFromFrame({ type: 'tool_result', output: 'total 0', ts }, 'd'))
      .toEqual({ id: 'd', at: ts, kind: 'tool', text: 'tool result', detail: 'total 0' });
    expect(labEventFromFrame({ type: 'result', result: 'Done.\nDONE', usage: { input_tokens: 5 }, ts }, 'e'))
      .toMatchObject({ kind: 'result', text: 'Done.\nDONE', detail: '{\n  "input_tokens": 5\n}' });
    expect(labEventFromFrame({ type: 'devbox_error', error: 'connection reset', ts }, 'f'))
      .toEqual({ id: 'f', at: ts, kind: 'error', text: 'connection reset' });
  });

  it('prints nothing for a frame with nothing in it', () => {
    expect(labEventFromFrame({ type: 'assistant', text: '   ', ts }, 'g')).toBeNull();
    expect(labEventFromFrame({ type: 'heartbeat', ts }, 'h')).toBeNull();
    expect(labEventFromFrame({ type: 'status', ts }, 'i')).toBeNull();
  });
});

describe('parseSseChunk', () => {
  it('keeps a half-arrived frame as carry and emits it on the next read', () => {
    const first = parseSseChunk('', 'data: {"type":"assistant","text":"hel');
    expect(first.frames).toHaveLength(0);
    const second = parseSseChunk(first.carry, 'lo"}\n\ndata: {"type":"result","result":"x"}\n\n');
    expect(second.frames.map((f) => f.type)).toEqual(['assistant', 'result']);
    expect(second.carry).toBe('');
  });

  it('ignores the transport\'s own named events and unparseable data', () => {
    const { frames } = parseSseChunk('', 'event: heartbeat\ndata: {"ts":1}\n\ndata: not json\n\ndata: {"type":"status","message":"up"}\n\n');
    expect(frames.map((f) => f.type)).toEqual(['status']);
  });
});

describe('agentLoopReducer', () => {
  const empty = { events: [], announcedIterations: 0, seq: 0 };

  it('turns frames into log lines and gives each a stable id', () => {
    const state = agentLoopReducer(empty, {
      kind: 'frames',
      frames: [{ type: 'assistant', text: 'one' }, { type: 'assistant', text: '  ' }, { type: 'assistant', text: 'two' }],
    });
    expect(state.events.map((e) => e.text)).toEqual(['one', 'two']);
    expect(new Set(state.events.map((e) => e.id)).size).toBe(2);
    // The dropped frame still consumed a sequence number, so ids never repeat.
    const next = agentLoopReducer(state, { kind: 'frames', frames: [{ type: 'assistant', text: 'three' }] });
    expect(new Set(next.events.map((e) => e.id)).size).toBe(3);
  });

  it('announces an iteration once, and only when the summary moves forward', () => {
    const one = agentLoopReducer(empty, { kind: 'iterations', iterations: 1 });
    expect(one.events.map((e) => e.text)).toEqual(['Iteration 1']);
    expect(agentLoopReducer(one, { kind: 'iterations', iterations: 1 })).toBe(one);
    expect(agentLoopReducer(one, { kind: 'iterations', iterations: 0 })).toBe(one);
    const two = agentLoopReducer(one, { kind: 'iterations', iterations: 2 });
    expect(two.events.map((e) => e.text)).toEqual(['Iteration 1', 'Iteration 2']);
  });

  it('starts a new run\'s log empty', () => {
    const state = agentLoopReducer(empty, { kind: 'note', event: { at: 'now', kind: 'status', text: 'x' } });
    expect(agentLoopReducer(state, { kind: 'reset' }).events).toEqual([]);
  });
});

describe('settledAt', () => {
  it('stamps a finished loop at start + elapsed, a running one not at all', () => {
    expect(settledAt({ status: 'completed', startedAt: '2026-09-23T13:44:00.000Z', elapsedMs: 420_000 }))
      .toEqual({ at: '2026-09-23T13:51:00.000Z' });
    expect(settledAt({ status: 'running', startedAt: '2026-09-23T13:44:00.000Z', elapsedMs: 420_000 })).toEqual({});
    expect(settledAt({ status: 'failed', startedAt: '2026-09-23T13:44:00.000Z' })).toEqual({});
  });

  it("an iteration announced with a time keeps it", () => {
    const next = agentLoopReducer({ events: [], announcedIterations: 0, seq: 0 }, { kind: 'iterations', iterations: 3, at: '2026-09-23T13:51:00.000Z' });
    expect(next.events[0]).toMatchObject({ kind: 'iteration', at: '2026-09-23T13:51:00.000Z', text: 'Iteration 3' });
  });
});
