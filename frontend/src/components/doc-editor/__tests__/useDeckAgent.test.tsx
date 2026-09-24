// useDeckAgent: composer edits as pipeline runs.
//
// The browser starts a run (`POST /api/deck/revise-run`), follows its events,
// and opens the revision the RUN wrote — it never applies a model answer to
// the page. Off the happy path: a refused start and a failed run edit nothing,
// a conflict says nothing was saved, a lost terminal event is settled by ONE
// read of the run, and Undo restores the previous revision as a new one.

import { act, renderHook, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { useState } from 'react';
import type { DeckSpec } from '@connorhoehn/ui-components/doc-editor';
import {
  DECK_CHANGED_WHILE_WORKING,
  PLACEHOLDER_SLIDE_PREFIX,
  createSlideInstruction,
  deckAgentErrorFromStatus,
  deckAgentErrorOf,
  deckRunHref,
  generateDeckInstruction,
  undoableFromRevisions,
  useDeckAgent,
  type UseDeckAgentOptions,
} from '../useDeckAgent';
import { DeckReviseError, DeckRevisionConflictError } from '../deckApi';

const SOURCE = { documentId: 'plan-transcript', title: 'Call with Connor & Frank' };
const SPEC: DeckSpec = {
  title: 'audit-deck',
  slides: [
    { id: 'cover', layout: 'title', title: 'audit-deck', sources: [SOURCE] },
    { id: 'decisions', layout: 'bullets', title: 'Decisions', bullets: ['Ship Thursday', 'Risks before noon'], sources: [SOURCE] },
  ],
};

function json(body: unknown, status = 200) {
  return new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
}

type Frame = Record<string, unknown>;
function fakeSocket() {
  const handlers = new Set<(frame: unknown) => void>();
  const sent: unknown[] = [];
  return {
    sent,
    transport: {
      send: (frame: unknown) => { sent.push(frame); },
      onMessage: (fn: (frame: unknown) => void) => { handlers.add(fn); return () => handlers.delete(fn); },
    },
    emit: (kind: string, payload: Frame) => act(() => {
      for (const fn of handlers) {
        fn({
          type: 'pipeline:event',
          channel: 'pipeline:run:deck-revise:doc-deck',
          eventType: `pipeline.deck.revise.${kind}`,
          payload: { documentId: 'doc-deck', userId: 'dev-connor', occurredAt: new Date().toISOString(), pipelineRunId: 'run-1', ...payload },
        });
      }
    }),
  };
}

let fetchMock: ReturnType<typeof vi.fn>;
let startAnswer: () => Response;
let runRead: () => Response;

beforeEach(() => {
  startAnswer = () => json({ runId: 'run-1', pipelineId: 'deck-revise', documentId: 'doc-deck', requestId: 'req-1', replay: false }, 202);
  runRead = () => json({ runId: 'run-1', status: 'completed', steps: [{ nodeId: 'write', output: { revisionId: 'v5', summary: 'Named the rollback owner.', warnings: ['Bullet 2 restates slide 1.'], changedSlideIds: ['decisions'] } }] });
  fetchMock = vi.fn(async (url: string) => {
    if (url.endsWith('/api/deck/revise-run')) return startAnswer();
    if (url.includes('/api/pipelines/deck-revise/runs/')) return runRead();
    if (url.endsWith('/revisions/v4/spec')) return json({ spec: SPEC });
    if (url.endsWith('/revisions')) return json({ revision: { id: 'v6', label: 'v6', createdAt: '', slideCount: 2, slides: [] } }, 201);
    return json({}, 404);
  });
  vi.stubGlobal('fetch', fetchMock);
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

function renderAgent(extra: Partial<UseDeckAgentOptions> = {}) {
  let n = 0;
  const written: string[] = [];
  const socket = fakeSocket();
  const view = renderHook(() => {
    const [spec, setSpec] = useState<DeckSpec | null>(SPEC);
    const [base, setBase] = useState<string | null>('v4');
    const agent = useDeckAgent({
      documentId: 'doc-deck',
      idToken: 'token',
      spec,
      baseRevisionId: base,
      onRevisionWritten: (id) => { written.push(id); setBase(id); },
      sources: [{ kind: 'transcript', id: 'plan-transcript' }],
      status: { transport: socket.transport },
      newRequestId: () => `req-${++n}`,
      ...extra,
    });
    return { agent, spec, setSpec, base };
  });
  return { ...view, socket, written };
}

function bodyOf(call: number): Record<string, unknown> {
  return JSON.parse((fetchMock.mock.calls[call]![1] as RequestInit).body as string) as Record<string, unknown>;
}

describe('useDeckAgent — a run', () => {
  it('starts a slide-scoped run with the spec on screen and its base revision, follows its phases, and opens the revision it wrote', async () => {
    const { result, socket, written } = renderAgent();
    let p!: Promise<unknown>;
    act(() => { p = result.current.agent.revise('Name the rollback owner', { kind: 'slide', slideId: 'decisions' }); });
    expect(String(fetchMock.mock.calls[0]![0])).toMatch(/\/api\/deck\/revise-run$/);
    expect(bodyOf(0)).toMatchObject({ documentId: 'doc-deck', instruction: 'Name the rollback owner', slideId: 'decisions', requestId: 'req-1', baseRevisionId: 'v4', spec: SPEC, sources: [{ kind: 'transcript', id: 'plan-transcript' }] });
    expect(result.current.agent.phaseLabel).toBe('Sending');
    expect(result.current.agent.generatingSlideIds).toEqual(['decisions']);

    await waitFor(() => expect(result.current.agent.pending?.runId).toBe('run-1'));
    expect(result.current.agent.phaseLabel).toBe('Starting');
    socket.emit('phase', { requestId: 'req-1', scope: 'slide', slideId: 'decisions', phase: 'asking-model' });
    expect(result.current.agent.phaseLabel).toBe('Writing the edit');
    socket.emit('phase', { requestId: 'req-1', scope: 'slide', slideId: 'decisions', phase: 'saving' });
    expect(result.current.agent.phaseLabel).toBe('Saving the new revision');
    socket.emit('completed', { requestId: 'req-1', scope: 'slide', slideId: 'decisions', phase: 'completed', changedSlideIds: ['decisions'], revisionId: 'v5' });

    const outcome = await act(async () => p) as Awaited<ReturnType<typeof result.current.agent.revise>>;
    expect(outcome).toMatchObject({ ok: true, result: { runId: 'run-1', revisionId: 'v5', summary: 'Named the rollback owner.', warnings: ['Bullet 2 restates slide 1.'], changedSlideIds: ['decisions'] } });
    expect(written).toEqual(['v5']);
    expect(result.current.spec).toBe(SPEC); // the page's spec was never touched by the hook
    expect(result.current.agent.busy).toBe(false);
    expect(result.current.agent.generatingSlideIds).toEqual([]);
    expect(result.current.agent.canUndo).toBe(true);
  });

  it('sends a field target for one bullet', async () => {
    const { result, socket } = renderAgent();
    act(() => { void result.current.agent.revise('Sharper', { kind: 'element', slideId: 'decisions', target: { field: 'bullets', index: 1 } }); });
    expect(bodyOf(0)).toMatchObject({ slideId: 'decisions', target: { field: 'bullets', index: 1 } });
    await waitFor(() => expect(result.current.agent.pending?.runId).toBe('run-1'));
    socket.emit('completed', { requestId: 'req-1', phase: 'completed', revisionId: 'v5', changedSlideIds: ['decisions'] });
    await waitFor(() => expect(result.current.agent.busy).toBe(false));
  });

  it('a run that changed nothing opens nothing and offers no Undo', async () => {
    runRead = () => json({ status: 'completed', steps: [{ output: { revisionId: null, summary: 'Already tight.' } }] });
    const { result, socket, written } = renderAgent();
    let p!: Promise<unknown>;
    act(() => { p = result.current.agent.revise('x', { kind: 'deck' }); });
    await waitFor(() => expect(result.current.agent.pending?.runId).toBe('run-1'));
    socket.emit('completed', { requestId: 'req-1', scope: 'deck', phase: 'completed', revisionId: null, changedSlideIds: [] });
    await act(async () => { await p; });
    expect(written).toEqual([]);
    expect(result.current.agent.lastResult).toMatchObject({ revisionId: null, summary: 'Already tight.' });
    expect(result.current.agent.canUndo).toBe(false);
  });

  it('a deck-scoped run sends no slideId', async () => {
    const { result } = renderAgent();
    act(() => { void result.current.agent.revise('Shorter titles', { kind: 'deck' }); });
    expect(bodyOf(0)).not.toHaveProperty('slideId');
    expect(bodyOf(0)).not.toHaveProperty('target');
  });
});

describe('useDeckAgent — refusals', () => {
  it('a refused start (400) keeps the server’s sentence and starts nothing', async () => {
    startAnswer = () => json({ error: 'target.index 7 is not a bullet on slide decisions' }, 400);
    const { result } = renderAgent();
    await act(async () => { await result.current.agent.revise('x', { kind: 'element', slideId: 'decisions', target: { field: 'bullets', index: 7 } }); });
    expect(result.current.agent.error).toMatchObject({ kind: 'invalid', message: 'target.index 7 is not a bullet on slide decisions' });
    expect(result.current.agent.busy).toBe(false);
  });

  it('503 from the engine says the agent is not available', async () => {
    startAnswer = () => json({ error: 'The pipeline engine is not running.' }, 503);
    const { result } = renderAgent();
    await act(async () => { await result.current.agent.revise('x', { kind: 'deck' }); });
    expect(result.current.agent.error?.kind).toBe('model-unavailable');
  });

  it('a failed run (502) says nothing was saved and clears the generating mark', async () => {
    const { result, socket, written } = renderAgent();
    let p!: Promise<unknown>;
    act(() => { p = result.current.agent.revise('x', { kind: 'slide', slideId: 'decisions' }); });
    await waitFor(() => expect(result.current.agent.pending?.runId).toBe('run-1'));
    socket.emit('failed', { requestId: 'req-1', scope: 'slide', slideId: 'decisions', phase: 'failed', status: 502, reason: 'Slide 2 cites a source it was not given.' });
    await act(async () => { await p; });
    expect(result.current.agent.error).toMatchObject({ kind: 'bad-edit', runId: 'run-1' });
    expect(result.current.agent.error?.message).toMatch(/nothing was saved.*cites a source/);
    expect(result.current.agent.generatingSlideIds).toEqual([]);
    expect(written).toEqual([]);
  });

  it('a revision-conflict run says to ask again on the newest revision', async () => {
    const { result, socket } = renderAgent();
    let p!: Promise<unknown>;
    act(() => { p = result.current.agent.revise('x', { kind: 'deck' }); });
    await waitFor(() => expect(result.current.agent.pending?.runId).toBe('run-1'));
    socket.emit('failed', { requestId: 'req-1', scope: 'deck', phase: 'failed', status: 409, code: 'revision-conflict', reason: 'v5 was saved while the agent worked.' });
    await act(async () => { await p; });
    expect(result.current.agent.error).toMatchObject({ kind: 'conflict', status: 409 });
    expect(result.current.agent.error?.message).toBe('v5 was saved while the agent worked. Nothing was saved — ask again on the newest revision.');
  });

  it('a run that lands after the person typed is not opened over their edits', async () => {
    const { result, socket, written } = renderAgent();
    let p!: Promise<unknown>;
    act(() => { p = result.current.agent.revise('x', { kind: 'slide', slideId: 'decisions' }); });
    await waitFor(() => expect(result.current.agent.pending?.runId).toBe('run-1'));
    act(() => { result.current.setSpec({ ...SPEC, title: 'typed meanwhile' }); });
    socket.emit('completed', { requestId: 'req-1', phase: 'completed', revisionId: 'v5', changedSlideIds: ['decisions'] });
    await act(async () => { await p; });
    expect(written).toEqual([]);
    expect(result.current.spec?.title).toBe('typed meanwhile');
    expect(result.current.agent.error).toMatchObject({ kind: 'conflict', message: DECK_CHANGED_WHILE_WORKING });
  });

  it('no terminal event (a reconnect lost it): one read of the run settles it at the deadline', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    // The deadline path on its own (the silence watchdog is the next test).
    const { result, written } = renderAgent({ timeoutMs: 30_000, silenceMs: 60_000 });
    let p!: Promise<unknown>;
    act(() => { p = result.current.agent.revise('x', { kind: 'slide', slideId: 'decisions' }); });
    await waitFor(() => expect(result.current.agent.pending?.runId).toBe('run-1'));
    const before = fetchMock.mock.calls.length;
    await act(async () => { vi.advanceTimersByTime(30_000); await p; });
    const reads = fetchMock.mock.calls.slice(before).filter(([url]) => String(url).includes('/api/pipelines/deck-revise/runs/run-1'));
    expect(reads).toHaveLength(1);
    expect(written).toEqual(['v5']);
  });

  it('frames lost mid-run (a gateway rollout): a quiet stretch reads the run once and settles it long before the deadline', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    const { result, socket, written } = renderAgent({ timeoutMs: 120_000, silenceMs: 15_000 });
    let p!: Promise<unknown>;
    act(() => { p = result.current.agent.revise('x', { kind: 'slide', slideId: 'decisions' }); });
    await waitFor(() => expect(result.current.agent.pending?.runId).toBe('run-1'));
    socket.emit('phase', { requestId: 'req-1', scope: 'slide', slideId: 'decisions', phase: 'asking-model' });
    const before = fetchMock.mock.calls.length;
    // An event re-arms the watchdog: 10 s of quiet after it reads nothing.
    await act(async () => { vi.advanceTimersByTime(10_000); });
    const runReads = () => fetchMock.mock.calls.slice(before).filter(([url]) => String(url).includes('/api/pipelines/deck-revise/runs/run-1'));
    expect(runReads()).toHaveLength(0);
    await act(async () => { vi.advanceTimersByTime(5_500); await p; });
    expect(runReads()).toHaveLength(1);
    expect(written).toEqual(['v5']);
    expect(result.current.agent.pending).toBeNull();
  });

  it('a run still going at the deadline says so and points at the run', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    runRead = () => json({ status: 'running', steps: [] });
    const { result } = renderAgent({ timeoutMs: 30_000 });
    let p!: Promise<unknown>;
    act(() => { p = result.current.agent.revise('x', { kind: 'deck' }); });
    await waitFor(() => expect(result.current.agent.pending?.runId).toBe('run-1'));
    await act(async () => { vi.advanceTimersByTime(30_000); await p; });
    expect(result.current.agent.error).toMatchObject({ kind: 'timeout', runId: 'run-1' });
    expect(result.current.agent.error?.message).toMatch(/still going — Open run/);
    expect(result.current.agent.generatingSlideIds).toEqual([]);
  });

  it('refuses a second request while one is in flight; asks for a sign-in without calling', async () => {
    const { result } = renderAgent();
    act(() => { void result.current.agent.revise('x', { kind: 'deck' }); });
    let second: Awaited<ReturnType<typeof result.current.agent.revise>> | undefined;
    await act(async () => { second = await result.current.agent.revise('y', { kind: 'deck' }); });
    expect(second?.ok).toBe(false);
    expect(fetchMock.mock.calls.filter(([url]) => String(url).endsWith('/revise-run'))).toHaveLength(1);

    const signedOut = renderAgent({ idToken: null });
    await act(async () => { await signedOut.result.current.agent.revise('x', { kind: 'deck' }); });
    expect(signedOut.result.current.agent.error?.kind).toBe('signed-out');
  });

  it('classifies errors', () => {
    expect(deckAgentErrorOf(new DeckRevisionConflictError({ id: 'v5', label: 'v5' }))).toMatchObject({ kind: 'conflict', status: 409 });
    expect(deckAgentErrorOf(new DeckReviseError('nope', 404))).toMatchObject({ kind: 'not-found' });
    expect(deckAgentErrorOf(new Error('network down'))).toMatchObject({ kind: 'failed', message: 'network down' });
    // A fetch that never reached the server (pod swap, dropped forward) — live 2026-09-23 showed "Failed to fetch".
    expect(deckAgentErrorOf(new TypeError('Failed to fetch'))).toMatchObject({ kind: 'failed', message: expect.stringMatching(/could not be reached.*instruction is kept/) });
    expect(deckAgentErrorFromStatus(500, '')).toMatchObject({ kind: 'failed', message: 'The agent could not change the deck.' });
    // The platform's own sentence is not repeated under a lead that says the same.
    expect(deckAgentErrorFromStatus(502, 'The agent\'s edit broke the deck\'s rules, so nothing was changed.').message)
      .toBe('The agent\'s edit broke the deck\'s rules, so nothing was changed.');
    expect(deckRunHref('run 1')).toBe('/pipelines/deck-revise/runs/run%201');
  });
});

describe('useDeckAgent — create a slide, draft a deck, undo', () => {
  it('create-slide is a deck-scoped run with a placeholder generating id', async () => {
    const { result } = renderAgent();
    act(() => { void result.current.agent.createSlide('A slide about risks.', 'decisions'); });
    expect(bodyOf(0)).not.toHaveProperty('slideId');
    expect(bodyOf(0).instruction).toBe(createSlideInstruction('A slide about risks.', 2));
    expect(bodyOf(0).instruction).toBe('Add exactly one new slide — A slide about risks. Place it directly after slide 2. Leave every other slide unchanged.');
    const ids = result.current.agent.generatingSlideIds;
    expect(ids).toHaveLength(1);
    expect(ids[0]!.startsWith(PLACEHOLDER_SLIDE_PREFIX)).toBe(true);
  });

  it('draft-a-deck is a run given only the chosen source', async () => {
    const { result } = renderAgent();
    act(() => { void result.current.agent.generateDeck({ from: { recordingId: 'rec-1' }, title: 'Planning sync' }); });
    expect(bodyOf(0)).toMatchObject({ instruction: generateDeckInstruction('Planning sync'), sources: [{ kind: 'recording', id: 'rec-1' }] });
    expect(result.current.agent.pending?.kind).toBe('generate-deck');
  });

  it('Undo restores the base revision as a new revision on top of the run’s', async () => {
    const { result, socket, written } = renderAgent();
    let p!: Promise<unknown>;
    act(() => { p = result.current.agent.revise('x', { kind: 'slide', slideId: 'decisions' }); });
    await waitFor(() => expect(result.current.agent.pending?.runId).toBe('run-1'));
    socket.emit('completed', { requestId: 'req-1', phase: 'completed', revisionId: 'v5', changedSlideIds: ['decisions'] });
    await act(async () => { await p; });
    let undone = false;
    await act(async () => { undone = await result.current.agent.undo(); });
    expect(undone).toBe(true);
    const save = fetchMock.mock.calls.find(([url, init]) => String(url).endsWith('/documents/doc-deck/revisions') && (init as RequestInit)?.method === 'POST');
    expect(JSON.parse((save![1] as RequestInit).body as string)).toMatchObject({ spec: SPEC, baseRevisionId: 'v5' });
    expect(written).toEqual(['v5', 'v6']);
    expect(result.current.agent.canUndo).toBe(false);
  });
});

describe('useDeckAgent — Undo derived from the revision history', () => {
  const byRun = { pipelineId: 'deck-revise', runId: 'run-9', requestId: 'req-9' };
  const HISTORY = [{ id: 'v4', label: 'v4' }, { id: 'v5', label: 'v5', producedBy: byRun }];

  it('the head written by a deck-revise run is undoable back to the revision before it', () => {
    expect(undoableFromRevisions(HISTORY, 'v5')).toEqual({ revisionId: 'v5', beforeRevisionId: 'v4', label: 'v5', beforeLabel: 'v4', runId: 'run-9' });
    expect(undoableFromRevisions(HISTORY, 'v4')).toBeNull(); // not the one on screen
    expect(undoableFromRevisions([...HISTORY, { id: 'v6', label: 'v6' }], 'v6')).toBeNull(); // a person's save on top
    expect(undoableFromRevisions([{ id: 'v5', producedBy: byRun }], 'v5')).toBeNull(); // nothing before it
    expect(undoableFromRevisions([{ id: 'v4' }, { id: 'v5', producedBy: { ...byRun, pipelineId: 'other' } }], 'v5')).toBeNull();
  });

  it('a fresh mount (no run in this tab) offers Undo and restores the base on top of the agent’s revision', async () => {
    const written: string[] = [];
    const socket = fakeSocket();
    const { result } = renderHook(() => useDeckAgent({
      documentId: 'doc-deck', idToken: 'token', spec: SPEC, baseRevisionId: 'v5',
      onRevisionWritten: (id) => { written.push(id); },
      status: { transport: socket.transport },
      revisions: HISTORY,
    }));
    expect(result.current.canUndo).toBe(true);
    expect(result.current.undoable).toMatchObject({ revisionId: 'v5', beforeRevisionId: 'v4' });
    let undone = false;
    await act(async () => { undone = await result.current.undo(); });
    expect(undone).toBe(true);
    const save = fetchMock.mock.calls.find(([url, init]) => String(url).endsWith('/documents/doc-deck/revisions') && (init as RequestInit)?.method === 'POST');
    expect(JSON.parse((save![1] as RequestInit).body as string)).toMatchObject({ spec: SPEC, baseRevisionId: 'v5' });
    expect(written).toEqual(['v6']);
  });

  it('an Undo that cannot reach the server says nothing was restored and keeps the offer', async () => {
    const socket = fakeSocket();
    const { result } = renderHook(() => useDeckAgent({
      documentId: 'doc-deck', idToken: 'token', spec: SPEC, baseRevisionId: 'v5',
      status: { transport: socket.transport },
      revisions: HISTORY,
    }));
    fetchMock.mockImplementationOnce(async () => { throw new TypeError('Failed to fetch'); });
    let undone = true;
    await act(async () => { undone = await result.current.undo(); });
    expect(undone).toBe(false);
    expect(result.current.error?.message).toMatch(/nothing was restored\. Undo is still offered/);
    expect(result.current.canUndo).toBe(true);
  });
});

describe('useDeckAgent — other tabs', () => {
  it('marks another tab’s slide-scoped run as generating until it completes', () => {
    const { result, socket } = renderAgent();
    socket.emit('started', { requestId: 'other-tab', scope: 'slide', slideId: 'cover', phase: 'started' });
    expect(result.current.agent.generatingSlideIds).toEqual(['cover']);
    socket.emit('completed', { requestId: 'other-tab', scope: 'slide', slideId: 'cover', phase: 'completed', revisionId: 'v5' });
    expect(result.current.agent.generatingSlideIds).toEqual([]);
  });
});
