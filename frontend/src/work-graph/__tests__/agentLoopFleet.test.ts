import { describe, expect, it } from 'vitest';
import {
  computeStatusOfLoop,
  computerOfLoop,
  createAgentLoopComputeClient,
  labViewNote,
  loopCardMeta,
  type AgentLoopSummary,
} from '../agentLoopFleet';

function loop(partial: Partial<AgentLoopSummary> = {}): AgentLoopSummary {
  return {
    runId: '41181560-b303-4075-b5d7-8ad01e51c809',
    pipelineId: 'chat-agent-loop',
    status: 'running',
    label: 'auth-migration-3',
    title: 'Find the tests that failed intermittently this week',
    model: 'claude-sonnet-5',
    startedAt: '2026-09-21T09:15:00.000Z',
    environment: 'devbox:task',
    contextTokens: 64_000,
    contextBudgetTokens: 200_000,
    steps: 4,
    ...partial,
  };
}

describe('computeStatusOfLoop', () => {
  it('treats every in-flight word as running', () => {
    for (const word of ['planning', 'pending', 'queued', 'created', 'running', 'starting']) {
      expect(computeStatusOfLoop(word)).toBe('running');
    }
  });

  it('separates a failure from a halt from a finish', () => {
    expect(computeStatusOfLoop('failed')).toBe('error');
    expect(computeStatusOfLoop('budget')).toBe('stopped');
    expect(computeStatusOfLoop('cancelled')).toBe('stopped');
    // `idle` claims only that nothing is running — `stopped` would claim the
    // box is down, which the summary route does not know.
    expect(computeStatusOfLoop('completed')).toBe('idle');
  });
});

describe('computerOfLoop', () => {
  it('addresses the box by its run, which is what every route here takes', () => {
    const computer = computerOfLoop(loop());
    expect(computer.id).toBe('41181560-b303-4075-b5d7-8ad01e51c809');
    expect(computer.sessionId).toBe('41181560-b303-4075-b5d7-8ad01e51c809');
    expect(computer.sessionId.length).toBeGreaterThanOrEqual(33);
    expect(computer.label).toBe('auth-migration-3');
    expect(computer.activeModel).toBe('claude-sonnet-5');
    expect(computer.currentTask).toContain('intermittently');
  });

  it('reports the context as a fraction the rail can meter', () => {
    expect(computerOfLoop(loop()).contextUsed).toBeCloseTo(0.32, 5);
  });

  it('omits a spend the run never recorded', () => {
    expect(computerOfLoop(loop())).not.toHaveProperty('spendUsd');
    expect(computerOfLoop(loop({ costUsd: 0.04 })).spendUsd).toBe(0.04);
  });

  it('never divides by a budget of zero', () => {
    expect(computerOfLoop(loop({ contextBudgetTokens: 0 })).contextUsed).toBeUndefined();
  });
});

describe('createAgentLoopComputeClient', () => {
  it('refuses the operations this deployment has no route for', async () => {
    const client = createAgentLoopComputeClient('token');
    await expect(client.createComputer()).rejects.toThrow(/not available here/);
    await expect(client.stopSession('s')).rejects.toThrow(/not available here/);
    await expect(client.runTask('s', { prompt: 'x', resume: false }, () => undefined)).rejects.toThrow(/not available here/);
  });

  it('hands back the tail headers rather than pretending EventSource can carry them', () => {
    const target = createAgentLoopComputeClient('token').tail('run-1');
    expect(target.headers).toEqual({ authorization: 'Bearer token' });
    expect(target.withCredentials).toBe(false);
    expect(target.url).toContain('/api/agent-loops/run-1/tail');
  });
});

describe('the lab header and queue wording', () => {
  it('says what the lab holds, not what it could hold', () => {
    expect(labViewNote([])).toBe('No loops today');
    expect(labViewNote([loop({ status: 'completed' })])).toBe('1 loop today');
    expect(labViewNote([loop(), loop({ status: 'completed' })])).toBe('1 working · 2 loops today');
  });

  it('prints only the parts the summary reported', () => {
    expect(loopCardMeta(loop())).toBe('auth-migration-3 · 4 steps');
    expect(loopCardMeta(loop({ costUsd: 0.09, steps: 1 }))).toBe('auth-migration-3 · $0.0900 · 1 step');
  });
});
