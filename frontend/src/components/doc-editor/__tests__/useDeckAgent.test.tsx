// useDeckAgent: the deck agent the floating composer drives.
//
// What matters is off the happy path — a refusal never edits the deck, an
// answer that arrives after the deck moved is not applied over it, a timeout
// clears the `Generating…` mark, and the live phase events are progress only
// (the HTTP answer settles the request even when `completed` never arrives).

import { act, renderHook, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { useState } from 'react';
import type { DeckSpec } from '@connorhoehn/ui-components/doc-editor';
import {
  DECK_CHANGED_WHILE_WORKING,
  PLACEHOLDER_SLIDE_PREFIX,
  createSlideInstruction,
  deckAgentErrorOf,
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
const EDITED: DeckSpec = {
  ...SPEC,
  slides: [SPEC.slides[0]!, { ...SPEC.slides[1]!, bullets: ['Ship Thursday', 'Frank owns the rollback'] }],
};

function json(body: unknown, status = 200) {
  return new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
}

type Frame = Record<string, unknown>;
function fakeTransport() {
  const handlers = new Set<(frame: unknown) => void>();
  const sent: unknown[] = [];
  return {
    sent,
    transport: {
      send: (frame: unknown) => { sent.push(frame); },
      onMessage: (fn: (frame: unknown) => void) => { handlers.add(fn); return () => handlers.delete(fn); },
    },
    emit: (frame: Frame) => act(() => { for (const fn of handlers) fn(frame); }),
  };
}

function reviseEvent(kind: string, payload: Frame): Frame {
  return {
    type: 'pipeline:event',
    channel: 'pipeline:run:deck-revise:doc-deck',
    eventType: `pipeline.deck.revise.${kind}`,
    payload: { documentId: 'doc-deck', userId: 'dev-connor', occurredAt: new Date().toISOString(), ...payload },
  };
}

let fetchMock: ReturnType<typeof vi.fn>;
let answer: () => Response | Promise<Response>;

beforeEach(() => {
  answer = () => json({ spec: EDITED, summary: 'Named the rollback owner.', changedSlideIds: ['decisions'], warnings: [], source: 'model', requestId: 'req-1' });
  fetchMock = vi.fn(async () => answer());
  vi.stubGlobal('fetch', fetchMock);
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

/** The hook over real page-like state: the spec lives in useState, applied through its setter. */
function renderAgent(extra: Partial<UseDeckAgentOptions> = {}) {
  let n = 0;
  return renderHook(() => {
    const [spec, setSpec] = useState<DeckSpec | null>(SPEC);
    const agent = useDeckAgent({
      documentId: 'doc-deck',
      idToken: 'token',
      spec,
      onApplySpec: setSpec,
      sources: [{ kind: 'transcript', id: 'plan-transcript' }],
      status: { transport: null },
      newRequestId: () => `req-${++n}`,
      ...extra,
    });
    return { agent, spec, setSpec };
  });
}

function bodyOf(call: number): Record<string, unknown> {
  return JSON.parse((fetchMock.mock.calls[call]![1] as RequestInit).body as string) as Record<string, unknown>;
}

describe('useDeckAgent — revise', () => {
  it('posts a slide-scoped revise with documentId and requestId, applies the answer, and offers one Undo', async () => {
    const { result } = renderAgent();
    let outcome: Awaited<ReturnType<typeof result.current.agent.revise>> | undefined;
    await act(async () => { outcome = await result.current.agent.revise('Name the rollback owner', { kind: 'slide', slideId: 'decisions' }); });

    expect(String(fetchMock.mock.calls[0]![0])).toMatch(/\/api\/deck\/revise$/);
    expect(bodyOf(0)).toMatchObject({ instruction: 'Name the rollback owner', slideId: 'decisions', documentId: 'doc-deck', requestId: 'req-1', sources: [{ kind: 'transcript', id: 'plan-transcript' }] });
    expect(bodyOf(0)).not.toHaveProperty('target');
    expect(outcome).toMatchObject({ ok: true, result: { summary: 'Named the rollback owner.', changedSlideIds: ['decisions'] } });
    expect(result.current.spec).toEqual(EDITED);
    expect(result.current.agent.canUndo).toBe(true);

    act(() => { result.current.agent.undo(); });
    expect(result.current.spec).toBe(SPEC);
    expect(result.current.agent.canUndo).toBe(false);
  });

  it('sends an element target (one bullet) and marks only that slide generating while in flight', async () => {
    let release!: () => void;
    answer = () => new Promise<Response>((resolve) => { release = () => resolve(json({ spec: EDITED, summary: 'ok', changedSlideIds: ['decisions'], warnings: [], source: 'model' })); });
    const { result } = renderAgent();
    let pending!: Promise<unknown>;
    act(() => { pending = result.current.agent.revise('Sharper', { kind: 'element', slideId: 'decisions', target: { field: 'bullets', index: 1 } }); });

    expect(bodyOf(0)).toMatchObject({ slideId: 'decisions', target: { field: 'bullets', index: 1 } });
    expect(result.current.agent.busy).toBe(true);
    expect(result.current.agent.generatingSlideIds).toEqual(['decisions']);
    expect(result.current.agent.phaseLabel).toBe('Sending');

    await act(async () => { release(); await pending; });
    expect(result.current.agent.generatingSlideIds).toEqual([]);
    expect(result.current.agent.busy).toBe(false);
  });

  it('a deck-scoped revise sends no slideId', async () => {
    const { result } = renderAgent();
    await act(async () => { await result.current.agent.revise('Shorter titles', { kind: 'deck' }); });
    expect(bodyOf(0)).not.toHaveProperty('slideId');
    expect(bodyOf(0)).toMatchObject({ documentId: 'doc-deck' });
  });

  it('a hand edit after the agent’s edit drops Undo', async () => {
    const { result } = renderAgent();
    await act(async () => { await result.current.agent.revise('x', { kind: 'slide', slideId: 'decisions' }); });
    act(() => { result.current.setSpec({ ...EDITED, title: 'typed by hand' }); });
    expect(result.current.agent.canUndo).toBe(false);
    let undone = true;
    act(() => { undone = result.current.agent.undo(); });
    expect(undone).toBe(false);
    expect(result.current.spec?.title).toBe('typed by hand');
  });
});

describe('useDeckAgent — refusals', () => {
  it('503 says the model did not answer, applies nothing and clears the generating mark', async () => {
    answer = () => json({ error: 'The model did not answer in time.', reason: 'timeout after 45s', requestId: 'req-1' }, 503);
    const { result } = renderAgent();
    let outcome: Awaited<ReturnType<typeof result.current.agent.revise>> | undefined;
    await act(async () => { outcome = await result.current.agent.revise('x', { kind: 'slide', slideId: 'decisions' }); });
    expect(outcome?.ok).toBe(false);
    expect(result.current.agent.error).toMatchObject({ kind: 'model-unavailable', status: 503, requestId: 'req-1' });
    expect(result.current.agent.error?.message).toContain('The model did not answer in time.');
    expect(result.current.spec).toBe(SPEC);
    expect(result.current.agent.generatingSlideIds).toEqual([]);
    expect(result.current.agent.canUndo).toBe(false);
  });

  it('502 says the edit broke the deck’s rules', async () => {
    answer = () => json({ error: 'Slide 2 cites a source it was not given.' }, 502);
    const { result } = renderAgent();
    await act(async () => { await result.current.agent.revise('x', { kind: 'deck' }); });
    expect(result.current.agent.error?.kind).toBe('bad-edit');
    expect(result.current.agent.error?.message).toMatch(/broke the deck’s rules.*cites a source/);
  });

  it('400 keeps the server’s sentence (an invalid target)', async () => {
    answer = () => json({ error: 'target.index 7 is not a bullet on slide decisions' }, 400);
    const { result } = renderAgent();
    await act(async () => { await result.current.agent.revise('x', { kind: 'element', slideId: 'decisions', target: { field: 'bullets', index: 7 } }); });
    expect(result.current.agent.error).toMatchObject({ kind: 'invalid', message: 'target.index 7 is not a bullet on slide decisions' });
  });

  it('an answer that arrives after the deck changed is not applied over it (409 conflict)', async () => {
    let release!: () => void;
    answer = () => new Promise<Response>((resolve) => { release = () => resolve(json({ spec: EDITED, summary: 'ok', changedSlideIds: ['decisions'], warnings: [], source: 'model' })); });
    const { result } = renderAgent();
    let pending!: Promise<unknown>;
    act(() => { pending = result.current.agent.revise('x', { kind: 'slide', slideId: 'decisions' }); });
    const handEdit = { ...SPEC, title: 'typed meanwhile' };
    act(() => { result.current.setSpec(handEdit); });
    await act(async () => { release(); await pending; });
    expect(result.current.spec).toBe(handEdit);
    expect(result.current.agent.error).toMatchObject({ kind: 'conflict', status: 409, message: DECK_CHANGED_WHILE_WORKING });
  });

  it('times out: the generating id clears and the reason says nothing changed', async () => {
    vi.useFakeTimers();
    fetchMock.mockImplementation((_url: string, init: RequestInit) => new Promise((_resolve, reject) => {
      init.signal?.addEventListener('abort', () => reject(init.signal!.reason));
    }));
    const { result } = renderAgent({ timeoutMs: 45_000 });
    let pending!: Promise<unknown>;
    act(() => { pending = result.current.agent.revise('x', { kind: 'slide', slideId: 'decisions' }); });
    expect(result.current.agent.generatingSlideIds).toEqual(['decisions']);
    await act(async () => { vi.advanceTimersByTime(45_000); await pending; });
    expect(result.current.agent.generatingSlideIds).toEqual([]);
    expect(result.current.agent.error).toMatchObject({ kind: 'timeout' });
    expect(result.current.agent.error?.message).toMatch(/within 45 seconds, so nothing was changed/);
    expect(result.current.spec).toBe(SPEC);
  });

  it('refuses a second request while one is in flight', async () => {
    answer = () => new Promise<Response>(() => undefined);
    const { result } = renderAgent();
    act(() => { void result.current.agent.revise('x', { kind: 'deck' }); });
    let second: Awaited<ReturnType<typeof result.current.agent.revise>> | undefined;
    await act(async () => { second = await result.current.agent.revise('y', { kind: 'deck' }); });
    expect(second?.ok).toBe(false);
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it('classifies a save conflict and unknown errors', () => {
    expect(deckAgentErrorOf(new DeckRevisionConflictError({ id: 'v5', label: 'v5' }))).toMatchObject({ kind: 'conflict', status: 409 });
    expect(deckAgentErrorOf(new DeckReviseError('nope', 500))).toMatchObject({ kind: 'failed', message: 'nope' });
    expect(deckAgentErrorOf(new Error('network down'))).toMatchObject({ kind: 'failed', message: 'network down' });
  });
});

describe('useDeckAgent — create a slide, generate a deck', () => {
  it('create-slide is deck scope with a placeholder generating id and a one-slide instruction', async () => {
    let release!: () => void;
    const withNew: DeckSpec = { ...SPEC, slides: [...SPEC.slides, { id: 'risks', layout: 'bullets', title: 'Risks', bullets: ['Rollback'], sources: [SOURCE] }] };
    answer = () => new Promise<Response>((resolve) => { release = () => resolve(json({ spec: withNew, summary: 'Added Risks.', changedSlideIds: ['risks'], warnings: [], source: 'model' })); });
    const { result } = renderAgent();
    let pending!: Promise<unknown>;
    act(() => { pending = result.current.agent.createSlide('A slide about risks.', 'decisions'); });
    expect(bodyOf(0)).not.toHaveProperty('slideId');
    expect(bodyOf(0).instruction).toBe(createSlideInstruction('A slide about risks.', 2));
    expect(bodyOf(0).instruction).toBe('Add exactly one new slide — A slide about risks. Place it directly after slide 2. Leave every other slide unchanged.');
    const ids = result.current.agent.generatingSlideIds;
    expect(ids).toHaveLength(1);
    expect(ids[0]!.startsWith(PLACEHOLDER_SLIDE_PREFIX)).toBe(true);
    expect(result.current.agent.pending?.kind).toBe('create-slide');
    await act(async () => { release(); await pending; });
    expect(result.current.spec?.slides.map((s) => s.id)).toEqual(['cover', 'decisions', 'risks']);
    expect(result.current.agent.generatingSlideIds).toEqual([]);
  });

  it('generateDeck drafts from the fixture path, keeps the deck’s own title, and says when the model did not write it', async () => {
    fetchMock.mockImplementation(async () => json({ spec: { title: 'Drafted title', slides: [SPEC.slides[1]] }, source: 'fixture', reason: 'model unavailable' }));
    const { result } = renderAgent();
    let outcome: Awaited<ReturnType<typeof result.current.agent.generateDeck>> | undefined;
    await act(async () => { outcome = await result.current.agent.generateDeck({ from: { documentId: 'release-plan' }, title: 'Release plan' }); });
    expect(String(fetchMock.mock.calls[0]![0])).toMatch(/\/api\/deck\/fixture$/);
    expect(bodyOf(0)).toMatchObject({ from: { documentId: 'release-plan' }, title: 'audit-deck' });
    expect(result.current.spec?.title).toBe('audit-deck');
    expect(result.current.spec?.slides).toHaveLength(1);
    expect(outcome?.ok && outcome.result.summary).toMatch(/model did not draft this \(model unavailable\)/);
    expect(result.current.agent.canUndo).toBe(true);
  });

  it('says it needs a sign-in rather than calling the route', async () => {
    const { result } = renderAgent({ idToken: null });
    await act(async () => { await result.current.agent.revise('x', { kind: 'deck' }); });
    expect(fetchMock).not.toHaveBeenCalled();
    expect(result.current.agent.error?.kind).toBe('signed-out');
  });
});

describe('useDeckAgent — live phases', () => {
  it('shows the platform’s phase words for this request, and the HTTP answer settles it even if `completed` never arrives', async () => {
    const socket = fakeTransport();
    let release!: () => void;
    answer = () => new Promise<Response>((resolve) => { release = () => resolve(json({ spec: EDITED, summary: 'ok', changedSlideIds: ['decisions'], warnings: [], source: 'model', requestId: 'req-1' })); });
    const { result } = renderAgent({ status: { transport: socket.transport } });
    expect(socket.sent).toContainEqual({ service: 'pipeline', action: 'subscribe', channel: 'pipeline:run:deck-revise:doc-deck' });

    let pending!: Promise<unknown>;
    act(() => { pending = result.current.agent.revise('x', { kind: 'slide', slideId: 'decisions' }); });
    socket.emit(reviseEvent('started', { requestId: 'req-1', scope: 'slide', slideId: 'decisions', phase: 'started' }));
    socket.emit(reviseEvent('phase', { requestId: 'req-1', scope: 'slide', slideId: 'decisions', phase: 'asking-model' }));
    expect(result.current.agent.phaseLabel).toBe('Writing the edit');

    // The `completed` frame is lost (a reconnect, a replica switch).
    await act(async () => { release(); await pending; });
    await waitFor(() => expect(result.current.agent.busy).toBe(false));
    expect(result.current.agent.status.generatingSlideIds).toEqual(['decisions']);
    expect(result.current.agent.generatingSlideIds).toEqual([]);
  });

  it('marks another tab’s slide-scoped revise as generating', () => {
    const socket = fakeTransport();
    const { result } = renderAgent({ status: { transport: socket.transport } });
    socket.emit(reviseEvent('started', { requestId: 'other-tab', scope: 'slide', slideId: 'cover', phase: 'started' }));
    expect(result.current.agent.generatingSlideIds).toEqual(['cover']);
    socket.emit(reviseEvent('completed', { requestId: 'other-tab', scope: 'slide', slideId: 'cover', phase: 'completed', changedSlideIds: ['cover'] }));
    expect(result.current.agent.generatingSlideIds).toEqual([]);
  });
});
