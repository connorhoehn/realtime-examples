// What guards the four platform calls the presentation editor is built on.
//
// The interesting behaviour lives off the happy path: the server's own error
// text surviving a failure, a pre-spec revision reading as "nothing to
// reopen" rather than an error, the recordings picker refusing a transcript
// that is not ready yet, and the debounced preview hook not resetting the
// stage to 'loading' once it has something on screen (a render per keystroke
// would otherwise blank the slide the person is looking at).

import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { renderHook, act, waitFor } from '@testing-library/react';
import type { DeckSpec } from '@connorhoehn/ui-components/doc-editor';
import {
  previewDeck,
  fetchDeckFixture,
  saveDeckRevision,
  fetchRevisionSpec,
  useDeckPreview,
  useDeckRecordings,
  useDeckRowSummaries,
  MAX_DECK_ROW_SUMMARIES,
  PREVIEW_DEBOUNCE_MS,
  DeckReviseError,
  deckGenerateSources,
  generateDeck,
  reviseDeck,
  previewSlidesOf,
} from '../deckApi';

describe('previewSlidesOf', () => {
  it('marks the slides the renderer appended past the spec as generated, by position against the spec sent', () => {
    const slides = previewSlidesOf(
      { slides: [{ id: 's1', index: 1, title: 'Q3 review', svg: '<svg/>' }, { id: 'sources', index: 2, title: 'Sources', svg: '<svg/>' }] },
      SPEC,
    );
    expect(slides).toEqual([
      { id: 's1', svg: '<svg/>', title: 'Q3 review' },
      { id: 'sources', svg: '<svg/>', title: 'Sources', generated: true },
    ]);
  });

  it('falls back to the answer\'s order when a slide carries no index', () => {
    const slides = previewSlidesOf(
      { slides: [{ id: 's1', svg: '<svg/>' }, { id: 'sources', svg: '<svg/>' }] as never },
      SPEC,
    );
    expect(slides[0]!.generated).toBeUndefined();
    expect(slides[1]!.generated).toBe(true);
  });
});

const SPEC: DeckSpec = {
  title: 'Q3 review',
  slides: [{ id: 's1', layout: 'title', title: 'Q3 review', sources: [{ documentId: 'd1', title: 'Plan' }] }],
};

function jsonResponse(body: unknown, init: { status?: number } = {}) {
  return new Response(JSON.stringify(body), {
    status: init.status ?? 200,
    headers: { 'content-type': 'application/json' },
  });
}

let fetchMock: ReturnType<typeof vi.fn>;

beforeEach(() => {
  fetchMock = vi.fn();
  vi.stubGlobal('fetch', fetchMock);
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

describe('previewDeck / fetchDeckFixture / saveDeckRevision — the server refusal survives', () => {
  it('previewDeck surfaces the server\'s own error text, not a generic one', async () => {
    fetchMock.mockResolvedValueOnce(jsonResponse({ error: 'Slide 2 cites nothing' }, { status: 422 }));
    await expect(previewDeck(SPEC, 'tok')).rejects.toThrow('Slide 2 cites nothing');
  });

  it('previewDeck falls back to status text when the body is not JSON', async () => {
    fetchMock.mockResolvedValueOnce(new Response('<html>502</html>', { status: 502 }));
    await expect(previewDeck(SPEC, 'tok')).rejects.toThrow('The preview could not be rendered (502)');
  });

  it('fetchDeckFixture posts `from` and an optional title, and reads `source`/`reason` back', async () => {
    fetchMock.mockResolvedValueOnce(jsonResponse({ spec: SPEC, source: 'fixture', reason: 'no model is configured' }));
    const result = await fetchDeckFixture({ recordingId: 'rec-1' }, 'Q3 review', 'tok');
    expect(result.source).toBe('fixture');
    expect(result.reason).toBe('no model is configured');
    const [, init] = fetchMock.mock.calls[0]!;
    expect(JSON.parse((init as RequestInit).body as string)).toEqual({ from: { recordingId: 'rec-1' }, title: 'Q3 review' });
  });

  it('saveDeckRevision posts the spec and label and returns the revision the server names', async () => {
    fetchMock.mockResolvedValueOnce(jsonResponse({ revision: { id: 'v2', label: 'v2', createdAt: '2026-09-22T00:00:00Z', slideCount: 1, slides: [] } }));
    const revision = await saveDeckRevision('doc-1', SPEC, 'v2', 'tok');
    expect(revision).toEqual({ id: 'v2', label: 'v2', createdAt: '2026-09-22T00:00:00Z', slideCount: 1, slides: [] });
    expect(fetchMock).toHaveBeenCalledWith(
      expect.stringContaining('/api/documents/doc-1/revisions'),
      expect.objectContaining({ method: 'POST' }),
    );
  });

  it('saveDeckRevision surfaces an uncited-slide refusal', async () => {
    fetchMock.mockResolvedValueOnce(jsonResponse({ error: 'every slide must cite at least one source' }, { status: 422 }));
    await expect(saveDeckRevision('doc-1', SPEC, undefined, 'tok')).rejects.toThrow('every slide must cite at least one source');
  });
});

describe('fetchRevisionSpec — a pre-spec revision is "nothing to reopen", not an error', () => {
  it('reads the spec back when the revision has one', async () => {
    fetchMock.mockResolvedValueOnce(jsonResponse({ spec: SPEC }));
    await expect(fetchRevisionSpec('doc-1', 'v1', 'tok')).resolves.toEqual(SPEC);
  });

  it('is null on 404 — nothing to reopen, not a failure', async () => {
    fetchMock.mockResolvedValueOnce(new Response(null, { status: 404 }));
    await expect(fetchRevisionSpec('doc-1', 'v0', 'tok')).resolves.toBeNull();
  });

  it('is null on 409 too', async () => {
    fetchMock.mockResolvedValueOnce(new Response(null, { status: 409 }));
    await expect(fetchRevisionSpec('doc-1', 'v0', 'tok')).resolves.toBeNull();
  });

  it('is null when the body has no slides — never reconstructs a spec from pictures', async () => {
    fetchMock.mockResolvedValueOnce(jsonResponse({ ok: true }));
    await expect(fetchRevisionSpec('doc-1', 'v1', 'tok')).resolves.toBeNull();
  });

  it('throws the server\'s words on a real failure', async () => {
    fetchMock.mockResolvedValueOnce(jsonResponse({ error: 'not authorized' }, { status: 403 }));
    await expect(fetchRevisionSpec('doc-1', 'v1', 'tok')).rejects.toThrow('not authorized');
  });
});

describe('useDeckRecordings — offers only what the generator can read', () => {
  it('drops a recording whose transcript is not ready', async () => {
    fetchMock.mockResolvedValueOnce(jsonResponse({
      items: [
        { recordingId: 'r1', lobbyName: 'room:planning-sync', transcriptStatus: 'ready', startedAt: '2026-09-22T12:30:00Z' },
        { recordingId: 'r2', lobbyName: 'room:still-transcribing', transcriptStatus: 'processing' },
      ],
    }));
    const { result } = renderHook(() => useDeckRecordings('tok'));
    await waitFor(() => expect(result.current).toHaveLength(1));
    expect(result.current[0]?.id).toBe('r1');
    expect(result.current[0]?.kind).toBe('transcript');
    // The full label — "#planning-sync · Sep 22, <local time>" — is pinned
    // by src/lib/__tests__/recordingLabel.test.ts; here just the room part,
    // to stay independent of the runner's timezone.
    expect(result.current[0]?.title).toMatch(/^#planning-sync( ·|$)/);
  });

  it('makes no call and offers nothing without a token', () => {
    const { result } = renderHook(() => useDeckRecordings(null));
    expect(result.current).toEqual([]);
    expect(fetchMock).not.toHaveBeenCalled();
  });
});

describe('useDeckRowSummaries — one batched read, capped, unreadable decks absent', () => {
  it('asks once, about at most MAX_DECK_ROW_SUMMARIES documents', async () => {
    const ids = Array.from({ length: MAX_DECK_ROW_SUMMARIES + 5 }, (_, i) => `doc-${i}`);
    fetchMock.mockResolvedValue(jsonResponse({ summaries: {} }));
    renderHook(() => useDeckRowSummaries(ids, 'tok'));
    await waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(1));
    const url = String(fetchMock.mock.calls[0]![0]);
    expect(url).toContain('/api/deck/row-summaries?ids=');
    expect(new URL(url).searchParams.get('ids')!.split(',')).toHaveLength(MAX_DECK_ROW_SUMMARIES);
  });

  it('keeps what the server answered and gives a deck it left out no chip', async () => {
    fetchMock.mockResolvedValueOnce(jsonResponse({ summaries: { 'doc-1': { revisionLabel: 'v2', slideCount: 7 } } }));
    const { result } = renderHook(() => useDeckRowSummaries(['doc-1', 'doc-hidden'], 'tok'));
    await waitFor(() => expect(result.current['doc-1']).toEqual({ revisionLabel: 'v2', slideCount: 7 }));
    expect(result.current['doc-hidden']).toBeUndefined();
  });
});

describe('useDeckPreview — debounced, and the stage never blanks once it has drawn', () => {
  beforeEach(() => vi.useFakeTimers());

  it('a revisited render key draws from memory: no second request (a revision tab switched back to)', async () => {
    fetchMock.mockResolvedValue(jsonResponse({ title: 'x', slideCount: 1, slides: [{ id: 's1', index: 1, title: 'x', svg: '<svg/>' }], warnings: ['w'] }));
    const warn = vi.fn();
    const { result } = renderHook(() => useDeckPreview('tok', warn));
    act(() => result.current.request(SPEC, 'rev-1'));
    await act(async () => { vi.advanceTimersByTime(PREVIEW_DEBOUNCE_MS); });
    await act(async () => { await Promise.resolve(); await Promise.resolve(); });
    expect(fetchMock).toHaveBeenCalledTimes(1);
    act(() => result.current.request(SPEC, 'rev-1'));
    await act(async () => { vi.advanceTimersByTime(PREVIEW_DEBOUNCE_MS); });
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(result.current.preview).toMatchObject({ slides: [{ id: 's1' }] });
    expect(warn).toHaveBeenLastCalledWith(['w']);
    // No key (a Retry): always asks.
    act(() => result.current.request(SPEC));
    await act(async () => { vi.advanceTimersByTime(PREVIEW_DEBOUNCE_MS); });
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  it('waits the full debounce before rendering', async () => {
    fetchMock.mockResolvedValue(jsonResponse({ title: 'x', slideCount: 1, slides: [{ id: 's1', index: 1, title: 'x', svg: '<svg/>' }], warnings: [] }));
    const { result } = renderHook(() => useDeckPreview('tok'));
    act(() => result.current.request(SPEC));
    expect(fetchMock).not.toHaveBeenCalled();
    await act(async () => { vi.advanceTimersByTime(PREVIEW_DEBOUNCE_MS); });
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it('a second request within the debounce window replaces the first, not adds to it', async () => {
    fetchMock.mockResolvedValue(jsonResponse({ title: 'x', slideCount: 1, slides: [], warnings: [] }));
    const { result } = renderHook(() => useDeckPreview('tok'));
    act(() => result.current.request(SPEC));
    await act(async () => { vi.advanceTimersByTime(PREVIEW_DEBOUNCE_MS / 2); });
    act(() => result.current.request(SPEC));
    await act(async () => { vi.advanceTimersByTime(PREVIEW_DEBOUNCE_MS); });
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it('reports the slides once drawn, and the warnings alongside them', async () => {
    const warn = vi.fn();
    fetchMock.mockResolvedValue(jsonResponse({
      title: 'x', slideCount: 1, slides: [{ id: 's1', index: 1, title: 'x', svg: '<svg/>' }],
      warnings: ['Slide 1 has no speaker notes.'],
    }));
    const { result } = renderHook(() => useDeckPreview('tok', warn));
    act(() => result.current.request(SPEC));
    await act(async () => { vi.advanceTimersByTime(PREVIEW_DEBOUNCE_MS); });
    await act(async () => { await Promise.resolve(); await Promise.resolve(); });
    expect(result.current.preview).toEqual({ slides: [{ id: 's1', svg: '<svg/>', title: 'x' }] });
    expect(warn).toHaveBeenCalledWith(['Slide 1 has no speaker notes.']);
  });

  it('a render failure reports { error }, not a stage stuck on loading', async () => {
    fetchMock.mockResolvedValue(jsonResponse({ error: 'the spec is too big' }, { status: 413 }));
    const { result } = renderHook(() => useDeckPreview('tok'));
    act(() => result.current.request(SPEC));
    await act(async () => { vi.advanceTimersByTime(PREVIEW_DEBOUNCE_MS); });
    await act(async () => { await Promise.resolve(); await Promise.resolve(); });
    expect(result.current.preview).toEqual({ error: 'the spec is too big' });
  });
});

describe('reviseDeck — target, progress ids, refusals', () => {
  it('sends target, documentId and requestId only when given', async () => {
    fetchMock.mockResolvedValueOnce(jsonResponse({ spec: SPEC, summary: 's', changedSlideIds: ['s1'], warnings: [], source: 'model', requestId: 'req-9' }));
    const result = await reviseDeck(SPEC, 'Sharper', { slideId: 's1', target: { field: 'bullets', index: 2 }, documentId: 'doc-1', requestId: 'req-9' }, 'tok');
    const body = JSON.parse((fetchMock.mock.calls[0]![1] as RequestInit).body as string);
    expect(body).toMatchObject({ instruction: 'Sharper', slideId: 's1', target: { field: 'bullets', index: 2 }, documentId: 'doc-1', requestId: 'req-9' });
    expect(result.requestId).toBe('req-9');

    fetchMock.mockResolvedValueOnce(jsonResponse({ spec: SPEC, summary: 's', changedSlideIds: [], warnings: [], source: 'model' }));
    await reviseDeck(SPEC, 'x', {}, 'tok');
    const bare = JSON.parse((fetchMock.mock.calls[1]![1] as RequestInit).body as string);
    expect(Object.keys(bare).sort()).toEqual(['instruction', 'spec']);
  });

  it('throws a DeckReviseError with the status, the sentence and the reason', async () => {
    fetchMock.mockResolvedValueOnce(jsonResponse({ error: 'The model did not answer in time.', reason: 'timeout', requestId: 'req-1' }, { status: 503 }));
    const err = await reviseDeck(SPEC, 'x', {}, 'tok').catch((e: unknown) => e);
    expect(err).toBeInstanceOf(DeckReviseError);
    expect(err).toMatchObject({ status: 503, message: 'The model did not answer in time.', reason: 'timeout', requestId: 'req-1' });
  });

  it('a refusal with no JSON body still says the status', async () => {
    fetchMock.mockResolvedValueOnce(new Response('upstream', { status: 502 }));
    await expect(reviseDeck(SPEC, 'x', {}, 'tok')).rejects.toMatchObject({ status: 502, message: 'The agent could not change the deck (502)' });
  });
});

describe('generateDeck', () => {
  it('drafts through /api/deck/fixture from the grounded source', async () => {
    fetchMock.mockResolvedValueOnce(jsonResponse({ spec: SPEC, source: 'model' }));
    const drafted = await generateDeck({ from: { recordingId: 'rec-1' }, title: 'Planning sync' }, 'tok', { title: 'Q3 review' });
    expect(String(fetchMock.mock.calls[0]![0])).toMatch(/\/api\/deck\/fixture$/);
    expect(JSON.parse((fetchMock.mock.calls[0]![1] as RequestInit).body as string)).toEqual({ from: { recordingId: 'rec-1' }, title: 'Q3 review' });
    expect(drafted.source).toBe('model');
  });
});

describe('deckGenerateSources', () => {
  it('offers page documents by documentId and recordings by recordingId, never a cited transcript id', () => {
    expect(deckGenerateSources(
      [
        { documentId: 'plan', title: 'Release plan' },
        { documentId: 'tx-1', title: 'Call transcript', kind: 'transcript' },
        { documentId: 'plan', title: 'Release plan (dupe)', kind: 'document' },
      ],
      [{ id: 'rec-1', title: 'Planning sync' }],
    )).toEqual([
      { from: { documentId: 'plan' }, title: 'Release plan' },
      { from: { recordingId: 'rec-1' }, title: 'Planning sync' },
    ]);
  });
});

describe('revise-run', () => {
  it('starts a run with the base revision and the spec on screen, and answers the run id', async () => {
    const { startDeckReviseRun } = await import('../deckApi');
    fetchMock.mockResolvedValueOnce(jsonResponse({ runId: 'run-1', pipelineId: 'deck-revise', documentId: 'd', requestId: 'r', replay: false }, { status: 202 }));
    const started = await startDeckReviseRun({ documentId: 'd', instruction: 'x', requestId: 'r', baseRevisionId: 'v4', spec: SPEC, slideId: 's1', target: { field: 'title' } }, 'tok');
    expect(String(fetchMock.mock.calls[0]![0])).toMatch(/\/api\/deck\/revise-run$/);
    expect(JSON.parse((fetchMock.mock.calls[0]![1] as RequestInit).body as string)).toEqual({ documentId: 'd', instruction: 'x', requestId: 'r', baseRevisionId: 'v4', slideId: 's1', target: { field: 'title' }, spec: SPEC });
    expect(started.runId).toBe('run-1');
  });

  it('sends the requester’s display name for the run header', async () => {
    const { startDeckReviseRun } = await import('../deckApi');
    fetchMock.mockResolvedValueOnce(jsonResponse({ runId: 'run-2', pipelineId: 'deck-revise', documentId: 'd', requestId: 'r', replay: false }, { status: 202 }));
    await startDeckReviseRun({ documentId: 'd', instruction: 'x', requestId: 'r', baseRevisionId: null, requestedByName: ' Frank Davis ' }, 'tok');
    expect(JSON.parse((fetchMock.mock.calls[0]![1] as RequestInit).body as string).requestedByName).toBe('Frank Davis');
  });

  it('a refused start throws with the status and sentence', async () => {
    const { startDeckReviseRun } = await import('../deckApi');
    fetchMock.mockResolvedValueOnce(jsonResponse({ error: 'no such presentation' }, { status: 404 }));
    await expect(startDeckReviseRun({ documentId: 'd', instruction: 'x', requestId: 'r', baseRevisionId: null }, 'tok')).rejects.toMatchObject({ status: 404, message: 'no such presentation', requestId: 'r' });
  });

  it('reads the write step’s output wherever the engine nests it', async () => {
    const { deckReviseRunOutcomeOf, generateSourceRef } = await import('../deckApi');
    expect(deckReviseRunOutcomeOf({ run: { status: 'completed', steps: [{ nodeId: 'load', output: {} }, { nodeId: 'write', output: { revisionId: 'v5', summary: 'ok', warnings: ['w'], changedSlideIds: ['s1'], rebasedOnto: 'v4' } }] } }))
      .toEqual({ status: 'completed', revisionId: 'v5', summary: 'ok', warnings: ['w'], changedSlideIds: ['s1'], rebasedOnto: 'v4' });
    expect(deckReviseRunOutcomeOf({ status: 'failed', error: { message: 'boom' }, steps: [] })).toMatchObject({ status: 'failed', error: 'boom', warnings: [] });
    // The write step's summary (the check's measured facts) wins over propose's (the model's claim), whichever is listed first.
    expect(deckReviseRunOutcomeOf({ run: { status: 'completed', steps: [
      { nodeId: 'propose', output: { summary: 'Made it one word shorter.', changedSlideIds: ['s1'] } },
      { nodeId: 'check', output: { summary: 'Made it one word shorter. Measured: Title: 3 → 2 words.', facts: ['Title: 3 → 2 words'] } },
      { nodeId: 'write', output: { revisionId: 'v5', summary: 'Made it one word shorter. Measured: Title: 3 → 2 words.', warnings: [], changedSlideIds: ['s1'] } },
    ] } })).toMatchObject({ revisionId: 'v5', summary: 'Made it one word shorter. Measured: Title: 3 → 2 words.' });
    expect(deckReviseRunOutcomeOf({ status: 'completed', steps: {
      propose: { output: { summary: 'claim' } },
      write: { output: { revisionId: 'v2', summary: 'measured', changedSlideIds: [] } },
    } })).toMatchObject({ revisionId: 'v2', summary: 'measured' });
    expect(generateSourceRef({ from: { documentId: 'plan' }, title: 'P' })).toEqual({ kind: 'document', id: 'plan' });
  });
});
