import { describe, expect, it, vi } from 'vitest';
import {
  CHAT_UNAVAILABLE_REASON,
  EDITOR_SUBMIT_LABELS,
  TERMINAL_UNAVAILABLE_REASON,
  editorModeAvailability,
  editorModeFallback,
  editorModeHints,
  sendLoopInstruction,
  MAX_COMPOSER_PROCESSES,
  composerProcessesOf,
  composerSendOptionsFor,
  CHAT_COMPOSER_MODES,
  chatComposerMode,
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
  it('offers Send and the agent task, never the shell — a conversation has no Terminal', () => {
    expect(composerSendOptionsFor().map((option) => option.id)).toEqual(['send', 'agent']);
  });
});

describe('chat composer modes', () => {
  it('offers Chat and Agent only', () => {
    expect(CHAT_COMPOSER_MODES).toEqual(['chat', 'agent']);
  });

  it('reads a saved terminal mode as Chat', () => {
    expect(chatComposerMode('terminal')).toBe('chat');
    expect(chatComposerMode('agent')).toBe('agent');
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

describe('the editors’ composer', () => {
  it('turns off Chat without a conversation and Terminal without a running loop, each with a reason', () => {
    expect(editorModeAvailability({ hasConversation: false, instructableRunId: null })).toEqual({
      disabledModes: ['chat', 'terminal'],
      modeUnavailableReasons: { chat: CHAT_UNAVAILABLE_REASON, terminal: TERMINAL_UNAVAILABLE_REASON },
    });
    expect(editorModeAvailability({ hasConversation: true, instructableRunId: 'loop-1' }).disabledModes).toEqual([]);
  });

  it('falls back from an unavailable mode to one that works; Agent is never taken away', () => {
    const none = editorModeAvailability({ hasConversation: false });
    expect(editorModeFallback('terminal', none)).toBe('agent');
    expect(editorModeFallback('chat', none)).toBe('agent');
    expect(editorModeFallback('agent', none)).toBe('agent');
    expect(editorModeFallback('terminal', editorModeAvailability({ hasConversation: true }))).toBe('chat');
  });

  it('labels Send per mode and lists the switch keys in every mode', () => {
    expect(EDITOR_SUBMIT_LABELS).toEqual({ chat: 'Send', agent: 'Run agent', terminal: 'Run' });
    const hints = editorModeHints();
    for (const mode of ['chat', 'agent', 'terminal'] as const) {
      expect(hints[mode]!.some((hint) => hint.key === '⌥1 ⌥2 ⌥3')).toBe(true);
    }
  });

  it('sends a terminal line to the loop and reads 409 as busy, not failed', async () => {
    const fetchMock = vi.fn(async () => new Response('{}', { status: 409 }));
    vi.stubGlobal('fetch', fetchMock);
    try {
      expect(await sendLoopInstruction('http://api', 'loop-1', 'ls', 'tok')).toMatchObject({ ok: false, busy: true });
      expect(String((fetchMock.mock.calls[0] as unknown[])[0])).toBe('http://api/api/agent-loops/loop-1/instruct');
      fetchMock.mockImplementation(async () => new Response('{}', { status: 200 }));
      expect(await sendLoopInstruction('http://api', 'loop-1', 'ls', 'tok')).toEqual({ ok: true, message: 'Sent to the agent loop.' });
      fetchMock.mockImplementation(async () => new Response('{}', { status: 500 }));
      expect(await sendLoopInstruction('http://api', 'loop-1', 'ls', 'tok')).toMatchObject({ ok: false, busy: false });
    } finally {
      vi.unstubAllGlobals();
    }
  });
});
