/**
 * `/deck` — the grammar, the recording picker, and the two send paths.
 *
 * The grammar is a MIRROR of platform-api's `parseDeckCommand` and the server
 * re-parses and wins, so what is worth asserting here is the thing only the
 * client knows: which recording `--from transcript` means, and that it reaches
 * the server as `extra.recordingId`. Everything else in these tests is about
 * the difference between the two paths — a preview writes nothing and creates
 * no document; a build creates the deck first and opens it.
 */
import { describe, it, expect, afterEach, vi } from 'vitest';
import { isChatCommandInScope } from '@connorhoehn/ui-components/social';
import { deckCommand, deckTitleFrom, parseDeckText, recordingIdFor } from '../deckCommand';
import { makeCtx, makeDeps, stubDispatch } from './fixtures';

afterEach(() => vi.restoreAllMocks());

const RECORDINGS = [
  { recordingId: 'rec-1', label: '#design · 21 Sept, 08:42', hint: '2 on the call' },
  { recordingId: 'rec-2', label: '#design · 21 Sept, 14:10' },
];

describe('parseDeckText', () => {
  it('lifts --preview and --from out and leaves everything else as the prompt', () => {
    expect(parseDeckText('the release risks --from transcript --preview')).toEqual({
      prompt: 'the release risks', preview: true, from: 'transcript',
    });
    expect(parseDeckText('--from=meeting sprint review')).toEqual({ prompt: 'sprint review', preview: false, from: 'transcript' });
    expect(parseDeckText('what shipped')).toEqual({ prompt: 'what shipped', preview: false });
  });

  it('reads the three spellings of the transcript, and anything else as documents', () => {
    for (const word of ['transcript', 'recording', 'meeting', 'transcripts']) {
      expect(parseDeckText(`x --from ${word}`).from).toBe('transcript');
    }
    expect(parseDeckText('x --from documents').from).toBe('documents');
  });

  it('keeps an unrecognised flag in the prompt rather than dropping it', () => {
    expect(parseDeckText('ship it --wide').prompt).toBe('ship it --wide');
  });
});

describe('deckTitleFrom', () => {
  it('takes the title before an em dash or colon', () => {
    expect(deckTitleFrom('Sprint review — the release risks')).toBe('Sprint review');
    expect(deckTitleFrom('Sprint review: the release risks')).toBe('Sprint review');
  });

  it('otherwise uses the first few words, and falls back to the conversation', () => {
    expect(deckTitleFrom('what shipped this week')).toBe('what shipped this week');
    expect(deckTitleFrom('', '#design')).toBe('#design deck');
    expect(deckTitleFrom('')).toBe('Presentation');
  });
});

describe('recordingIdFor', () => {
  it('honours the pick when it names a real recording', () => {
    expect(recordingIdFor('rec-2', RECORDINGS)).toBe('rec-2');
  });

  it('refuses a pick that names nothing here — it is a stale id, not a hint', () => {
    expect(recordingIdFor('rec-gone', RECORDINGS)).toBeUndefined();
  });

  it('takes the only recording when there is exactly one, and none when there are several', () => {
    expect(recordingIdFor(undefined, [RECORDINGS[0]!])).toBe('rec-1');
    expect(recordingIdFor(undefined, RECORDINGS)).toBeUndefined();
    expect(recordingIdFor(undefined, [])).toBeUndefined();
  });
});

describe('/deck', () => {
  it('offers this conversation’s recordings, filtered by what is typed', () => {
    const command = deckCommand(makeDeps({ loadRecordings: () => RECORDINGS }).deps);
    const all = command.argument!.search('') as Array<{ id: string; hint?: string }>;
    expect(all.map((row) => row.id)).toEqual(['rec-1', 'rec-2']);
    expect(all[0]!.hint).toBe('2 on the call');
    expect((command.argument!.search('14:10') as Array<{ id: string }>).map((row) => row.id)).toEqual(['rec-2']);
    // Picking names the source; the person still says what the deck is about.
    expect(command.argument!.onPick!({ id: 'rec-1', label: 'x' })).toBe('insert');
  });

  it('creates the presentation first, sends the picked recording id, and opens the deck', async () => {
    const stubs = makeDeps({ loadRecordings: () => RECORDINGS });
    const dispatch = stubDispatch();
    const { ctx, opened } = makeCtx('/deck Sprint review — the release risks --from transcript', {
      argument: { id: 'rec-2', label: '#design · 21 Sept, 14:10' },
    });
    const outcome = await deckCommand(stubs.deps).run(ctx);

    expect(stubs.created[0]).toMatchObject({ title: 'Sprint review', type: 'presentation', shape: 'presentation', channel: 'room:design' });
    const req = dispatch.request();
    expect(req.url).toBe('http://api.test/api/chat/commands/deck/run');
    expect(req.body).toMatchObject({ documentId: 'new-1', extra: { recordingId: 'rec-2' } });
    expect(outcome).toMatchObject({ kind: 'run', pipelineId: 'deck-pipeline' });
    expect(opened[0]).toMatchObject({ kind: 'document', id: 'new-1' });
  });

  it('honours a picked recording even when --from transcript was never typed — the menu writes the label, not the flag', async () => {
    const stubs = makeDeps({ loadRecordings: () => RECORDINGS });
    const dispatch = stubDispatch();
    const { ctx } = makeCtx('/deck #design · 21 Sept, 14:10', {
      argument: { id: 'rec-2', label: '#design · 21 Sept, 14:10' },
    });
    await deckCommand(stubs.deps).run(ctx);
    expect(dispatch.request().body).toMatchObject({ extra: { recordingId: 'rec-2' } });
  });

  it('falls back to the conversation’s only recording when nothing was picked', async () => {
    const stubs = makeDeps({ loadRecordings: () => [RECORDINGS[0]!] });
    const dispatch = stubDispatch();
    await deckCommand(stubs.deps).run(makeCtx('/deck what shipped --from transcript').ctx);
    expect(dispatch.request().body).toMatchObject({ extra: { recordingId: 'rec-1' } });
  });

  it('refuses --from transcript rather than guessing which meeting', async () => {
    const none = deckCommand(makeDeps({ loadRecordings: () => [] }).deps);
    await expect(none.run(makeCtx('/deck x --from transcript').ctx))
      .rejects.toThrow(/no recording/i);
    const many = deckCommand(makeDeps({ loadRecordings: () => RECORDINGS }).deps);
    await expect(many.run(makeCtx('/deck x --from transcript').ctx))
      .rejects.toThrow(/Pick which recording/i);
  });

  it('--preview creates NO document, stays private, and marks the card a deck preview', async () => {
    const stubs = makeDeps({ loadRecordings: () => [RECORDINGS[0]!] });
    const dispatch = stubDispatch({ kind: 'deck-preview', persisted: false, spec: { title: 'X', slides: [] } });
    const outcome = await deckCommand(stubs.deps).run(makeCtx('/deck the risks --from transcript --preview').ctx);

    expect(stubs.created).toHaveLength(0);
    expect(dispatch.request().body).not.toHaveProperty('documentId');
    expect(outcome).toMatchObject({ kind: 'run', visibility: 'private' });
    expect((outcome as { card: Record<string, unknown> }).card).toMatchObject({ cardKind: 'deck-preview' });
  });

  it('is out of scope without documents', () => {
    expect(isChatCommandInScope(deckCommand(makeDeps({ docsDomain: null }).deps), makeCtx('/deck').ctx)).toBe(false);
    expect(isChatCommandInScope(deckCommand(makeDeps().deps), makeCtx('/deck').ctx)).toBe(true);
  });
});
