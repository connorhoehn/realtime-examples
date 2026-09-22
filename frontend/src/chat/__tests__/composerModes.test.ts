import { describe, expect, it } from 'vitest';
import {
  MAX_COMPOSER_PROCESSES,
  composerProcessesOf,
  composerSendOptionsFor,
  conversationIsWorking,
  instructableLoop,
} from '../composerModes';
import type { AgentLoopSummary } from '../../work-graph/agentLoopFleet';

function loop(partial: Partial<AgentLoopSummary> = {}): AgentLoopSummary {
  return {
    runId: 'run-1',
    pipelineId: 'chat-agent-loop',
    status: 'running',
    label: 'auth-migration-3',
    title: 'Find the tests that failed intermittently',
    model: 'claude-sonnet-5',
    environment: 'devbox:task',
    contextTokens: 0,
    contextBudgetTokens: 200_000,
    steps: 3,
    chatChannel: 'general',
    ...partial,
  };
}

describe('composerProcessesOf', () => {
  it('labels a process with what was asked, not with the box it got', () => {
    expect(composerProcessesOf([loop()])).toEqual([
      { id: 'run-1', label: 'Find the tests that failed intermittently', tone: 'running' },
    ]);
  });

  it('separates working from failed from finished', () => {
    const tones = composerProcessesOf([
      loop({ runId: 'a', status: 'running' }),
      loop({ runId: 'b', status: 'failed' }),
      loop({ runId: 'c', status: 'completed' }),
    ]).map((process) => process.tone);
    expect(tones).toEqual(['running', 'failed', 'done']);
  });

  it('stays one line — the strip is a glance, not a list', () => {
    const many = Array.from({ length: 8 }, (_, i) => loop({ runId: `run-${i}` }));
    expect(composerProcessesOf(many)).toHaveLength(MAX_COMPOSER_PROCESSES);
  });

  it('is empty when the conversation has started nothing, so the strip hides', () => {
    expect(composerProcessesOf([])).toEqual([]);
  });
});

describe('instructableLoop', () => {
  it('is the newest loop still working', () => {
    const found = instructableLoop([
      loop({ runId: 'newest-done', status: 'completed' }),
      loop({ runId: 'newest-running', status: 'running' }),
      loop({ runId: 'older-running', status: 'running' }),
    ]);
    expect(found?.runId).toBe('newest-running');
  });

  it('is nothing when every loop has stopped', () => {
    expect(instructableLoop([loop({ status: 'failed' }), loop({ status: 'completed' })])).toBeUndefined();
  });
});

describe('composerSendOptionsFor', () => {
  it('always offers Send and the agent task', () => {
    expect(composerSendOptionsFor(false).map((option) => option.id)).toEqual(['send', 'agent']);
  });

  it('offers the shell only where there is one to run in', () => {
    expect(composerSendOptionsFor(true).map((option) => option.id)).toEqual(['send', 'agent', 'shell']);
  });
});

describe('conversationIsWorking', () => {
  it('counts planning and starting, not just running — a loop still planning is working', () => {
    for (const status of ['planning', 'starting', 'queued', 'pending', 'running']) {
      expect(conversationIsWorking([loop({ status })])).toBe(true);
    }
  });

  it('is false once every loop has finished, failed or stopped', () => {
    expect(conversationIsWorking([
      loop({ runId: 'a', status: 'completed' }),
      loop({ runId: 'b', status: 'failed' }),
      loop({ runId: 'c', status: 'stopped' }),
    ])).toBe(false);
    expect(conversationIsWorking([])).toBe(false);
  });

  it('answers for the whole conversation, where the terminal only addresses the newest loop', () => {
    const loops = [loop({ runId: 'finished', status: 'completed' }), loop({ runId: 'planning', status: 'planning' })];
    expect(conversationIsWorking(loops)).toBe(true);
    expect(instructableLoop(loops)?.runId).toBe('planning');
  });
});
