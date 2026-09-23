// useDocumentTask: the one task model behind the editor's task strip and the
// workbench's "Current task" card. Real sources only — a deck revise reports
// phases and no percentage; a loop's percentage is steps done / total; Pause
// is carried as the server's reason it cannot, never as a working control.

import { renderHook } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import type { DeckReviseActivity, UseAgentLoopRunResult } from '@connorhoehn/realtime-modules/client';
import {
  deckActivityStatus,
  pickDocumentTask,
  scopeTitle,
  startedAgo,
  targetLabel,
  taskOfDeckActivity,
  taskOfDeckAgent,
  taskOfLoop,
  useDocumentTask,
  type DocumentTask,
} from '../useDocumentTask';
import type { UseDeckAgentResult } from '../useDeckAgent';

const NOW = Date.parse('2026-09-22T22:00:00Z');
const numberOf = (id: string) => ({ cover: 1, decisions: 2 } as Record<string, number>)[id];

function activity(extra: Partial<DeckReviseActivity>): DeckReviseActivity {
  return {
    requestId: 'r1', documentId: 'doc', userId: 'dev-frank', scope: 'slide', slideId: 'decisions',
    phase: 'asking-model', label: 'Writing the edit', startedAt: NOW - 90_000, updatedAt: NOW - 1_000, ...extra,
  };
}

function loopResult(extra: Partial<UseAgentLoopRunResult>): UseAgentLoopRunResult {
  return {
    loading: false, notFound: false, phase: 'running', steps: [], stepsDone: 1, stepsTotal: 4, percent: 25,
    canStop: true, stopping: false, stop: vi.fn(async () => ({ ok: true })), canPause: false,
    pauseUnsupportedReason: 'Pausing is not supported: a running step cannot be suspended. Stop ends the run.',
    refresh: vi.fn(),
    loop: { runId: 'loop-1', status: 'running', label: 'Tighten the release deck', steps: [] },
    currentStep: { id: 's2', title: 'Rewrite slide 3', status: 'running' },
    startedAt: new Date(NOW - 5 * 60_000).toISOString(),
    ...extra,
  } as UseAgentLoopRunResult;
}

function agentResult(extra: Partial<UseDeckAgentResult>): UseDeckAgentResult {
  return {
    revise: vi.fn(), createSlide: vi.fn(), generateDeck: vi.fn(), cancel: vi.fn(), undo: vi.fn(),
    canUndo: false, busy: false, pending: null, generatingSlideIds: [], lastResult: null, error: null, clearError: vi.fn(),
    status: { active: [], recent: [], generatingSlideIds: [], isGenerating: false, get: () => undefined },
    ...extra,
  } as UseDeckAgentResult;
}

describe('titles and labels', () => {
  it('names the target the way a person would', () => {
    expect(targetLabel({ field: 'bullets', index: 2 })).toBe('bullet 3');
    expect(targetLabel({ field: 'columns', index: 0 })).toBe('column 1');
    expect(targetLabel({ field: 'notes' })).toBe('speaker notes');
    expect(scopeTitle({ kind: 'element', slideId: 'decisions', target: { field: 'bullets', index: 0 } }, numberOf)).toBe('Revising slide 2 · bullet 1');
    expect(scopeTitle({ kind: 'slide', slideId: 'cover' }, numberOf)).toBe('Revising slide 1');
    expect(scopeTitle({ kind: 'deck' })).toBe('Revising the deck');
    expect(scopeTitle({ kind: 'slide', slideId: 'gone' }, numberOf)).toBe('Revising a slide');
  });

  it('says how long ago it started, from the host clock', () => {
    expect(startedAgo(NOW - 10_000, NOW)).toBe('Started just now');
    expect(startedAgo(NOW - 4 * 60_000, NOW)).toBe('Started 4m ago');
    expect(startedAgo(NOW - 2 * 3_600_000, NOW)).toBe('Started 2h ago');
    expect(startedAgo(undefined, NOW)).toBeUndefined();
  });
});

describe('deck revise → task', () => {
  it('maps the platform phases, and a revise with no terminal event reads stopped, not running forever', () => {
    expect(deckActivityStatus(activity({ phase: 'started' }))).toBe('queued');
    expect(deckActivityStatus(activity({ phase: 'checking' }))).toBe('running');
    expect(deckActivityStatus(activity({ phase: 'completed' }))).toBe('done');
    expect(deckActivityStatus(activity({ phase: 'failed' }))).toBe('failed');
    const stale = taskOfDeckActivity(activity({ stale: true }), NOW, numberOf);
    expect(stale.status).toBe('stopped');
    expect(stale.phase).toBe('No update for a minute');
  });

  it('carries the phase words and no percentage, and links the pipeline run', () => {
    const task = taskOfDeckActivity(activity({ target: { field: 'bullets', index: 1 }, pipelineRunId: 'run-3' }), NOW, numberOf);
    expect(task.runHref).toBe('/pipelines/deck-revise/runs/run-3');
    expect(task).toMatchObject({ title: 'Revising slide 2 · bullet 2', status: 'running', phase: 'Writing the edit', startedLabel: 'Started 2m ago', mine: false });
    expect(task.percent).toBeUndefined();
  });

  it('this tab’s pending request knows what was asked before any event arrives', () => {
    const agent = agentResult({ pending: { requestId: 'mine', kind: 'create-slide', scope: { kind: 'deck' }, startedAt: NOW, placeholderSlideId: 'generating:x', runId: 'run-7' }, phaseLabel: 'Starting' });
    const task = taskOfDeckAgent(agent, NOW, numberOf)!;
    expect(task).toMatchObject({ title: 'Adding a slide', status: 'queued', phase: 'Starting', mine: true, slideIds: ['generating:x'], runId: 'run-7', runHref: '/pipelines/deck-revise/runs/run-7' });
    // A started run has no cancel route: no Stop that only stops watching.
    expect(task.onStop).toBeUndefined();
  });

  it('a refusal becomes a failed task with the server’s words', () => {
    const task = taskOfDeckAgent(agentResult({ error: { kind: 'model-unavailable', status: 503, message: 'The agent did not answer, so nothing was changed.' } }), NOW)!;
    expect(task).toMatchObject({ status: 'failed', reason: 'The agent did not answer, so nothing was changed.' });
  });
});

describe('agent loop → task', () => {
  it('uses steps done / total as the only percentage, offers Stop, and carries the server’s reason Pause is off', async () => {
    const loop = loopResult({});
    const task = taskOfLoop(loop, 'loop-1', NOW)!;
    expect(task).toMatchObject({ title: 'Tighten the release deck', status: 'running', phase: 'Rewrite slide 3', percent: 25, startedLabel: 'Started 5m ago', runId: 'loop-1' });
    expect(task.pauseUnavailableReason).toMatch(/Pausing is not supported/);
    task.onStop!();
    expect(loop.stop).toHaveBeenCalled();
  });

  it('a finished loop has no Stop and no pause reason', () => {
    const task = taskOfLoop(loopResult({ phase: 'budget', canStop: false, currentStep: undefined }), 'loop-1', NOW)!;
    expect(task.status).toBe('stopped');
    expect(task.phase).toBe('Budget spent');
    expect(task.onStop).toBeUndefined();
    expect(task.pauseUnavailableReason).toBeUndefined();
  });
});

describe('which task is THE task', () => {
  const t = (id: string, status: DocumentTask['status']): DocumentTask => ({ id, source: 'deck-revise', title: id, status, slideIds: [], mine: false });
  it('live beats settled; mine beats others; a deck request beats a loop', () => {
    expect(pickDocumentTask({ mine: t('mine', 'running'), others: [t('other', 'running')], loop: t('loop', 'running'), latestSettled: null })?.id).toBe('mine');
    expect(pickDocumentTask({ mine: t('mine', 'done'), others: [t('other', 'running')], loop: null, latestSettled: null })?.id).toBe('other');
    expect(pickDocumentTask({ mine: t('mine', 'done'), others: [], loop: t('loop', 'running'), latestSettled: null })?.id).toBe('loop');
    expect(pickDocumentTask({ mine: null, others: [], loop: t('loop', 'done'), latestSettled: t('old', 'done') })?.id).toBe('old');
    expect(pickDocumentTask({ mine: null, others: [], loop: null, latestSettled: null })).toBeNull();
  });
});

describe('useDocumentTask', () => {
  it('reuses the agent’s subscription and reports no instructable run without a loop', () => {
    const agent = agentResult({ status: { active: [activity({ requestId: 'x' })], recent: [], generatingSlideIds: ['decisions'], isGenerating: true, get: () => undefined } });
    const { result } = renderHook(() => useDocumentTask({ documentId: 'doc', idToken: 't', agent, slideNumberOf: numberOf, now: () => NOW }));
    expect(result.current.task).toMatchObject({ id: 'x', title: 'Revising slide 2', status: 'running' });
    expect(result.current.instructableRunId).toBeUndefined();
  });
});
