// The Run draft pane (WS-F): each state the draft and its run can be in, the
// estimate rows' honest "none" reasons, the access notice, and the folded
// strip's badge. The platform hooks are replaced; the library panel is real.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, renderHook, screen, waitFor } from '@testing-library/react';
import { MemoryRouter } from 'react-router';
import type { RunDraft, UseRunDraftResult } from '@connorhoehn/realtime-modules/client/documents';

const estimateState = vi.hoisted(() => ({ current: { estimate: null as unknown, noPriorRuns: true, loading: false, refresh: () => {} } }));
const catalogState = vi.hoisted(() => ({ entries: [] as unknown[] }));
const runStatusState = vi.hoisted(() => ({ current: undefined as unknown }));
const runDraftState = vi.hoisted(() => ({ current: null as unknown }));
const lifecycleState = vi.hoisted(() => ({ status: 'draft', can: (_: string) => false, transition: vi.fn() }));

vi.mock('@connorhoehn/realtime-modules/client/documents', () => ({
  useRunDraft: () => runDraftState.current,
  useRunEstimate: () => estimateState.current,
  useLinkedDocumentWork: () => ({ work: {}, restricted: new Set<string>(), refresh: () => {} }),
}));
vi.mock('@connorhoehn/realtime-modules/client/pipelines', () => ({
  usePipelineCatalog: () => ({ entries: catalogState.entries, summaries: [], groups: () => [], loading: false, refresh: () => {} }),
  usePipelineRunStatus: () => () => runStatusState.current,
}));
vi.mock('../../../../hooks/useAgentRunStatus', () => ({ APP_PIPELINE_STEP_LABELS: {} }));
vi.mock('../../../../hooks/useDocumentLifecycle', () => ({ useDocumentLifecycle: () => lifecycleState }));
vi.mock('../../../../contexts/WebSocketContext', () => ({ useWebSocketContextOptional: () => null }));

import { RunDraftPane, sourceItemsOf, estimateRows, panelStatusOf, pipelineModelFacts, taskStatusOf, useRunDraftPanel, RUN_DRAFT_PANEL_ID } from '../RunDraftPane';
import { runDraftEntry, workbenchEntries } from '../workbenchEntries';
import { chooseOption, selectValue } from '../../../../test-utils/listboxSelect';

const PROBE = {
  id: 'audit-rollup-probe', name: 'audit rollup probe', status: 'published', kind: 'workflow', version: 1,
  createdAt: '', updatedAt: '', nodes: [{ data: { type: 'trigger' } }, { data: { type: 'transform' } }],
  rollup: { pipelineId: 'audit-rollup-probe', lastRunId: '', lastRunAt: '', lastRunStatus: null, recent: [], failedOfRecent: 0, runningCount: 0, runCount: 0, updatedAt: '' },
};

function draft(over: Partial<RunDraft> = {}): RunDraft {
  return {
    documentId: 'audit-doc', draftId: 'd1', organizationId: 'dev-org', createdBy: 'dev-connor',
    pipelineId: 'audit-rollup-probe', instruction: 'Roll up the probe', status: 'draft', revision: 1, updatedAt: '2026-09-23T10:00:00Z',
    ...over,
  };
}

function run(over: Partial<UseRunDraftResult> = {}): UseRunDraftResult {
  const d = over.draft === undefined ? null : over.draft;
  return {
    draft: d, phase: 'none', draftId: d?.draftId ?? 'next', loading: false,
    save: vi.fn(async () => d ?? draft()), dispatch: vi.fn(async () => d ?? draft()), stop: vi.fn(async () => {}),
    busy: null, conflict: null, refresh: () => {},
    ...over,
  };
}

function renderPane(r: UseRunDraftResult) {
  return render(
    <MemoryRouter>
      <RunDraftPane documentId="audit-doc" idToken="tok" run={r} runStatus={runStatusState.current as never} />
    </MemoryRouter>,
  );
}

let canWrite = true;
beforeEach(() => {
  canWrite = true;
  catalogState.entries = [PROBE];
  runStatusState.current = undefined;
  estimateState.current = { estimate: null, noPriorRuns: true, loading: false, refresh: () => {} };
  lifecycleState.status = 'draft';
  lifecycleState.can = () => false;
  vi.stubGlobal('fetch', vi.fn(async () => ({ ok: true, json: async () => ({ documentId: 'audit-doc', canWrite, version: 0 }) })));
});
afterEach(() => { cleanup(); vi.unstubAllGlobals(); });

describe('RunDraftPane states', () => {
  it('no draft: no workflow chosen, Save asks for one, Dispatch asks for a saved draft, the footnote holds', () => {
    renderPane(run());
    expect(screen.getByTestId('run-draft-status').textContent).toBe('No draft');
    expect(screen.getByTestId('run-draft-no-target')).toBeTruthy();
    expect(screen.getByTestId('run-draft-save-reason').textContent).toBe('Choose a workflow.');
    expect(screen.getByTestId('run-draft-dispatch-reason').textContent).toBe('Save the draft first.');
    expect(screen.getByTestId('run-draft-footnote').textContent).toContain('Nothing runs until you authorize it.');
  });

  it('draft: saved state, target row, estimates say "No prior runs", Dispatch goes through the hook', async () => {
    const r = run({ draft: draft(), phase: 'draft' });
    renderPane(r);
    expect(screen.getByTestId('run-draft-status').textContent).toBe('Draft saved');
    expect(screen.getByTestId('run-draft-target').textContent).toContain('audit rollup probe');
    expect(screen.getByTestId('run-draft-cost').textContent).toContain('No prior runs');
    expect(screen.getByTestId('run-draft-budget-note').textContent).toBe('No agent step to budget.');
    const dispatch = screen.getByTestId('run-draft-dispatch') as HTMLButtonElement;
    expect(dispatch.disabled).toBe(false);
    fireEvent.click(dispatch);
    await waitFor(() => expect(r.dispatch).toHaveBeenCalledTimes(1));
    expect(r.save).not.toHaveBeenCalled();
  });

  it('an edited draft reads "Not saved" and needs Save before Dispatch; Save sends the form', async () => {
    const r = run({ draft: draft(), phase: 'draft' });
    renderPane(r);
    fireEvent.change(screen.getByTestId('run-draft-instruction'), { target: { value: 'Roll up again' } });
    expect(screen.getByTestId('run-draft-status').textContent).toBe('Not saved');
    expect(screen.getByTestId('run-draft-dispatch-reason').textContent).toBe('Save your changes first.');
    fireEvent.click(screen.getByTestId('run-draft-save'));
    await waitFor(() => expect(r.save).toHaveBeenCalledWith({ pipelineId: 'audit-rollup-probe', instruction: 'Roll up again' }));
  });

  it('model: disabled with its reason without agent steps; live with them, and Save sends the override', async () => {
    const r0 = run({ draft: draft(), phase: 'draft' });
    const first = renderPane(r0);
    // The model picker is the library listbox Select (2.445+): a combobox trigger, not a <select>.
    const probeModel = screen.getByTestId('run-draft-field-model').querySelector('[data-ui-control="select"]') as HTMLButtonElement;
    expect(probeModel.disabled).toBe(true);
    expect(screen.getByTestId('run-draft-field-model').textContent).toContain('no agent step');
    first.unmount();

    catalogState.entries = [{ ...PROBE, id: 'agent-flow', name: 'agent flow', nodes: [{ data: { type: 'agent', model: 'haiku' } }] }];
    const r = run({ draft: draft({ pipelineId: 'agent-flow' }), phase: 'draft' });
    renderPane(r);
    const select = screen.getByTestId('run-draft-field-model').querySelector('[data-ui-control="select"]') as HTMLButtonElement;
    expect(select.disabled).toBe(false);
    expect(selectValue(select)).toBe('');
    chooseOption(select, 'sonnet');
    expect(screen.getByTestId('run-draft-status').textContent).toBe('Not saved');
    fireEvent.click(screen.getByTestId('run-draft-save'));
    await waitFor(() => expect(r.save).toHaveBeenCalledWith({ pipelineId: 'agent-flow', instruction: 'Roll up the probe', model: 'sonnet' }));
  });

  it('dispatching: the header and button say so and the button is disabled', () => {
    renderPane(run({ draft: draft({ status: 'dispatching' }), phase: 'dispatching', busy: 'dispatch' }));
    expect(screen.getByTestId('run-draft-status').textContent).toBe('Dispatching');
    const button = screen.getByTestId('run-draft-dispatch') as HTMLButtonElement;
    expect(button.disabled).toBe(true);
    expect(button.textContent).toBe('Dispatching…');
  });

  it('dispatched and running: the live task card replaces the form; Stop goes through the hook', async () => {
    runStatusState.current = { phase: 'running', stepLabel: 'Transforming…' };
    const r = run({ draft: draft({ status: 'dispatched', runId: 'run-1', dispatchedAt: new Date().toISOString() }), phase: 'dispatched' });
    renderPane(r);
    expect(screen.getByTestId('run-draft-status').textContent).toBe('Running');
    const card = screen.getByTestId('run-draft-task-card');
    expect(card.textContent).toContain('Transforming…');
    expect(screen.queryByTestId('run-draft-dispatch')).toBeNull();
    expect(screen.queryByTestId('run-draft-footnote')).toBeNull();
    fireEvent.click(screen.getByTestId('run-draft-stop'));
    await waitFor(() => expect(r.stop).toHaveBeenCalledTimes(1));
  });

  it('stopped: a run the rollup saw cancelled reads Stopped, with no Stop button', () => {
    catalogState.entries = [{ ...PROBE, rollup: { ...PROBE.rollup, recent: [{ runId: 'run-1', status: 'cancelled', startedAt: '', at: '' }] } }];
    runStatusState.current = { phase: 'failed', detail: 'Cancelled' };
    renderPane(run({ draft: draft({ status: 'dispatched', runId: 'run-1' }), phase: 'dispatched' }));
    expect(screen.getByTestId('run-draft-status').textContent).toBe('Stopped');
    expect(screen.queryByTestId('run-draft-stop')).toBeNull();
    expect(screen.getByTestId('run-draft-task-card').textContent).toContain('Stopped before it finished');
    expect(screen.getByTestId('run-draft-task-card').textContent).not.toContain('Cancelled');
    expect(screen.getByTestId('run-draft-open-run')).toBeTruthy();
  });

  it('refused: the dispatch route’s message is shown verbatim, and a view-only write policy shows the access notice', async () => {
    canWrite = false;
    const r = run({ draft: draft(), phase: 'draft', dispatch: vi.fn(async () => { throw new Error('Forbidden: document:edit required'); }) });
    renderPane(r);
    await waitFor(() => expect(screen.getByTestId('run-draft-access').textContent).toContain('Edit access required'));
    expect(screen.getByTestId('run-draft-dispatch-reason').textContent).toBe('You do not have edit access to dispatch work here.');
    cleanup();
    canWrite = true;
    renderPane(r);
    await waitFor(() => expect((screen.getByTestId('run-draft-dispatch') as HTMLButtonElement).disabled).toBe(false));
    fireEvent.click(screen.getByTestId('run-draft-dispatch'));
    await waitFor(() => expect(screen.getByTestId('run-draft-error').textContent).toBe('Forbidden: document:edit required'));
  });

  it('an approved document offers the lifecycle’s real Reopen', async () => {
    canWrite = false;
    lifecycleState.status = 'approved';
    lifecycleState.can = (a: string) => a === 'reopen';
    renderPane(run({ draft: draft(), phase: 'draft' }));
    await waitFor(() => expect(screen.getByTestId('run-draft-access').textContent).toContain('Approved'));
    fireEvent.click(screen.getByRole('button', { name: 'Reopen' }));
    expect(lifecycleState.transition).toHaveBeenCalledWith('reopen');
  });

  it('conflict: the hook’s 409 reads in the pane', () => {
    renderPane(run({ draft: draft(), phase: 'draft', conflict: 'The draft changed in another tab.' }));
    expect(screen.getByTestId('run-draft-error').textContent).toBe('The draft changed in another tab.');
  });
});

describe('RunDraftPane mappings', () => {
  it('estimate rows: loading, none, cost not recorded, ranges', () => {
    expect(estimateRows({ estimate: null, loading: true, noPriorRuns: false }).cost).toEqual({ kind: 'loading' });
    expect(estimateRows({ estimate: null, loading: false, noPriorRuns: true }).cost).toEqual({ kind: 'none', reason: 'No prior runs' });
    const noCost = estimateRows({
      estimate: { pipelineId: 'deck-revise', basis: { runs: 2, repriced: false }, costUsd: null, durationMs: { low: 4322, high: 205932 }, confidence: 'low' },
      loading: false, noPriorRuns: false,
    });
    expect(noCost.cost).toEqual({ kind: 'none', reason: 'Cost not recorded' });
    expect(noCost.duration).toEqual({ kind: 'range', low: 4322, high: 205932, unit: 'ms' });
    expect(noCost.sampleSize).toBe(2);
  });

  it('model and budget facts come from the steps', () => {
    expect(pipelineModelFacts({ nodes: [{ data: { type: 'agent', model: 'sonnet' } }, { data: { type: 'agent', model: 'sonnet' } }] })).toEqual({ model: 'sonnet', agentSteps: 2 });
    expect(pipelineModelFacts({ nodes: [{ data: { type: 'transform' } }] })).toEqual({ agentSteps: 0 });
    expect(pipelineModelFacts({ nodes: [{ data: { type: 'agent', model: 'haiku' } }, { data: { type: 'agent', model: 'opus' } }] })).toEqual({ agentSteps: 2 });
  });

  it('header and card statuses', () => {
    expect(panelStatusOf('none', false, null)).toBe('no-draft');
    expect(panelStatusOf('draft', true, null)).toBe('unsaved');
    expect(panelStatusOf('unconfirmed', false, null)).toBe('saved');
    expect(panelStatusOf('dispatched', false, 'done')).toBe('completed');
    expect(taskStatusOf(undefined, false)).toBe('queued');
    expect(taskStatusOf({ phase: 'failed' }, true)).toBe('stopped');
    expect(taskStatusOf({ phase: 'failed' }, false)).toBe('failed');
  });
});

describe('the strip entry and the panel', () => {
  it('badges an unsent draft, a dispatch and a live run — not a finished run or no draft', () => {
    expect(runDraftEntry({ phase: 'none', runLive: false }).badge).toBeUndefined();
    expect(runDraftEntry({ phase: 'draft', runLive: false }).badge).toBe(1);
    expect(runDraftEntry({ phase: 'dispatching', runLive: false }).badge).toBe(1);
    expect(runDraftEntry({ phase: 'dispatched', runLive: true }).badge).toBe(1);
    expect(runDraftEntry({ phase: 'dispatched', runLive: false }).badge).toBeUndefined();
  });

  it('the workbench drops its own task entry while a draft run is live', () => {
    const task = { title: 't', status: 'running' as const, canStop: false };
    expect(workbenchEntries({ kind: 'page', task }).map((e) => e.id)).toContain('task');
    expect(workbenchEntries({ kind: 'page', task, runDraftLive: true }).map((e) => e.id)).not.toContain('task');
  });

  it('useRunDraftPanel: nothing without a document; one badged panel with a draft', () => {
    runDraftState.current = run();
    expect(renderHook(() => useRunDraftPanel({ documentId: null, idToken: 'tok' })).result.current).toEqual([]);
    runDraftState.current = run({ draft: draft(), phase: 'draft' });
    const { result } = renderHook(() => useRunDraftPanel({ documentId: 'audit-doc', idToken: 'tok' }));
    act(() => {});
    expect(result.current).toHaveLength(1);
    expect(result.current[0]!.id).toBe(RUN_DRAFT_PANEL_ID);
    expect(result.current[0]!.badge).toBe(1);
  });

  it('useRunDraftPanel: a document with no draft gets no pane, unless the Status view asks for one', () => {
    runDraftState.current = run();
    expect(renderHook(() => useRunDraftPanel({ documentId: 'audit-doc', idToken: 'tok' })).result.current).toEqual([]);
    expect(renderHook(() => useRunDraftPanel({ documentId: 'audit-doc', idToken: 'tok', always: true })).result.current).toHaveLength(1);
  });
});

describe('sourceItemsOf', () => {
  const byId = new Map([['a', { id: 'a', title: 'Release plan', type: 'page' }], ['b', { id: 'b', title: '', type: 'presentation' }]]);

  it('shows a readable listed document by its title and opens it', () => {
    const onOpen = vi.fn();
    const [item] = sourceItemsOf([{ kind: 'document', id: 'a' }], byId, new Set(), onOpen);
    expect(item).toMatchObject({ id: 'a', title: 'Release plan' });
    expect(item!.restricted).toBeUndefined();
    item!.onOpen!();
    expect(onOpen).toHaveBeenCalledWith('a');
  });

  it('falls back to Untitled for a listed document with no title', () => {
    expect(sourceItemsOf([{ kind: 'document', id: 'b' }], byId, new Set())[0]).toMatchObject({ id: 'b', title: 'Untitled' });
  });

  it('shows an unlisted document as a Restricted item with no open', () => {
    const [item] = sourceItemsOf([{ kind: 'document', id: 'zz' }], byId, new Set(), vi.fn());
    expect(item).toEqual({ id: 'zz', title: 'Restricted item', restricted: true });
  });

  it('shows a listed document the viewer may not read as a Restricted item', () => {
    const [item] = sourceItemsOf([{ kind: 'document', id: 'a' }], byId, new Set(['a']), vi.fn());
    expect(item).toEqual({ id: 'a', title: 'Restricted item', restricted: true });
  });

  it('skips sources that are not documents, and an absent list', () => {
    expect(sourceItemsOf([{ kind: 'url', id: 'https://x' } as never, { kind: 'document', id: 'a' }], byId, new Set()).map((i) => i.id)).toEqual(['a']);
    expect(sourceItemsOf(undefined, byId, new Set())).toEqual([]);
  });
});
