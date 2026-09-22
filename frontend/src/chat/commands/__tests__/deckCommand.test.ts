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

  it('reads the recording id straight out of a `recording:<id>` token — the one the picker inserts', () => {
    expect(parseDeckText('x --from recording:rec-2')).toEqual({
      prompt: 'x', preview: false, from: 'transcript', recordingId: 'rec-2',
    });
    expect(parseDeckText('--from=recording:rec-2 x')).toEqual({
      prompt: 'x', preview: false, from: 'transcript', recordingId: 'rec-2',
    });
  });

  it('finds --preview and a recording token anywhere in the text, not only trailing — the exact input that reached a real conversation', () => {
    // `/deck` with the recording picker's inserted token, then more typed
    // after it — the bug this guards: --preview must not be lost, and a
    // colon-bearing recording id must not corrupt anything downstream.
    expect(parseDeckText('--from recording:rec-2 Frank Davis · Sep 22, 08:30 AM --preview')).toEqual({
      prompt: 'Frank Davis · Sep 22, 08:30 AM', preview: true, from: 'transcript', recordingId: 'rec-2',
    });
  });
});

describe('deckTitleFrom', () => {
  it('takes the title before an em dash', () => {
    expect(deckTitleFrom('Sprint review — the release risks')).toBe('Sprint review');
    expect(deckTitleFrom('Sprint review – the release risks')).toBe('Sprint review');
  });

  it('keeps a colon rather than splitting on it — a time or a `key:value` option value is not a title separator', () => {
    // This is the exact truncation a real conversation hit: the recording
    // label "Frank Davis · Sep 22, 08:30 AM" has a colon in the time, and
    // splitting on any bare colon cut the title at "08".
    expect(deckTitleFrom('Frank Davis · Sep 22, 08:30 AM')).toBe('Frank Davis · Sep 22, 08:30 AM');
    expect(deckTitleFrom('Sprint review: the release risks')).toBe('Sprint review: the release risks');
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
  it('offers this conversation’s recordings, filtered by what is typed, and inserts a machine token rather than the label', () => {
    const command = deckCommand(makeDeps({ loadRecordings: () => RECORDINGS }).deps);
    const all = command.argument!.search('') as Array<{ id: string; label: string; hint?: string }>;
    expect(all.map((row) => row.id)).toEqual(['rec-1', 'rec-2']);
    // What actually lands in the draft on pick: a token `parseDeckText`
    // understands, not the human label — see `argument.search`'s comment for
    // why a raw label (colons, punctuation) corrupts the title and the grammar.
    expect(all[0]!.label).toBe('--from recording:rec-1');
    expect(all[0]!.hint).toBe('#design · 21 Sept, 08:42 · 2 on the call');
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

  it('reads the recording straight out of the inserted `recording:<id>` token — no dependence on `ctx.argument` surviving further edits', async () => {
    const stubs = makeDeps({ loadRecordings: () => RECORDINGS });
    const dispatch = stubDispatch();
    // The picker inserted the token, then the person kept typing — exactly
    // what the composer's own doc comment says invalidates `ctx.argument`
    // ("an edited-away label means the person changed their mind"). The
    // token itself, not the argument metadata, is what must carry the pick.
    const { ctx } = makeCtx('/deck --from recording:rec-2 what shipped this sprint');
    await deckCommand(stubs.deps).run(ctx);
    expect(dispatch.request().body).toMatchObject({ extra: { recordingId: 'rec-2' } });
  });

  it('honours a bare picked argument id too — the legacy path some callers still use', async () => {
    const stubs = makeDeps({ loadRecordings: () => RECORDINGS });
    const dispatch = stubDispatch();
    const { ctx } = makeCtx('/deck what shipped', {
      argument: { id: 'rec-2', label: '#design · 21 Sept, 14:10' },
    });
    await deckCommand(stubs.deps).run(ctx);
    expect(dispatch.request().body).toMatchObject({ extra: { recordingId: 'rec-2' } });
  });

  it('the reported bug: a picked recording plus --preview typed after it must stay a preview, and its title keeps the colon in the time', async () => {
    const stubs = makeDeps({ loadRecordings: () => RECORDINGS });
    const dispatch = stubDispatch({ kind: 'deck-preview', persisted: false, spec: { title: 'X', slides: [] } });
    // `/deck --from recording:rec-2 Frank Davis · Sep 22, 08:30 AM --preview`
    // — the picker's token followed by free text followed by --preview.
    const { ctx } = makeCtx('/deck --from recording:rec-2 Frank Davis · Sep 22, 08:30 AM --preview');
    const outcome = await deckCommand(stubs.deps).run(ctx);

    expect(stubs.created).toHaveLength(0);
    const req = dispatch.request();
    expect(req.body).not.toHaveProperty('documentId');
    expect(req.body).toMatchObject({ extra: { recordingId: 'rec-2' } });
    expect(outcome).toMatchObject({ kind: 'run', visibility: 'private' });
    // deckTitleFrom is never reached on the preview path, but the same prompt
    // must not truncate if it ever is (save-as-document reuses it).
    expect(deckTitleFrom('Frank Davis · Sep 22, 08:30 AM')).toBe('Frank Davis · Sep 22, 08:30 AM');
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
