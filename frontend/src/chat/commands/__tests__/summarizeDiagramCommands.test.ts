import { describe, it, expect, afterEach, vi } from 'vitest';
import { isChatCommandInScope } from '@connorhoehn/ui-components/social';
import { summarizeCommand } from '../summarizeCommand';
import { diagramCommand, parseDiagramText } from '../diagramCommand';
import { makeCtx, makeDeps, stubDispatch } from './fixtures';

afterEach(() => vi.restoreAllMocks());

describe('/summarize', () => {
  it('creates an empty page named for the conversation and dispatches with it, as a PRIVATE outcome', async () => {
    const stubs = makeDeps();
    const dispatch = stubDispatch();
    const outcome = await summarizeCommand(stubs.deps).run(makeCtx('/summarize').ctx);
    expect(stubs.created[0]).toMatchObject({ title: 'Summary of #design', type: 'custom', shape: 'page', bodyless: true });
    // NOT bound to the channel: the page joins the channel's Documents tab only once the card is posted.
    expect(stubs.created[0]).not.toHaveProperty('channel');
    const req = dispatch.request();
    expect(req.url).toBe('http://api.test/api/chat/commands/summarize/run');
    expect(req.body).toEqual({ channel: 'room:design', text: '/summarize', documentId: 'new-1', requestedByName: 'Ada', clientPostsCard: true });
    // Only the person who asked sees the card until they post it.
    expect(outcome).toMatchObject({ kind: 'run', pipelineId: 'summarize-pipeline', echo: '/summarize', visibility: 'private' });
    // The card carries the page, so its "Open" has somewhere to go once the run has written it.
    expect((outcome as { card: Record<string, unknown> }).card).toMatchObject({ documentId: 'new-1', documentTitle: 'Summary of #design', agentName: 'Haiku' });
  });

  it('is out of scope without documents', () => {
    expect(isChatCommandInScope(summarizeCommand(makeDeps({ docsDomain: null }).deps), makeCtx('/summarize').ctx)).toBe(false);
    expect(isChatCommandInScope(summarizeCommand(makeDeps().deps), makeCtx('/summarize').ctx)).toBe(true);
  });
});

describe('/diagram', () => {
  it('splits a title from the prompt on an em dash or colon, else calls the board Diagram', () => {
    expect(parseDiagramText('Auth flow — login, MFA, session')).toEqual({ title: 'Auth flow', prompt: 'login, MFA, session' });
    expect(parseDiagramText('Auth flow: login then MFA')).toEqual({ title: 'Auth flow', prompt: 'login then MFA' });
    expect(parseDiagramText('how the gateway fans out to cells')).toEqual({ title: 'Diagram', prompt: 'how the gateway fans out to cells' });
    expect(parseDiagramText('')).toEqual({ title: 'Diagram', prompt: '' });
  });

  it('creates the diagram board, dispatches the prompt with the title in extra, and opens the board', async () => {
    const stubs = makeDeps();
    const dispatch = stubDispatch();
    const { ctx, opened } = makeCtx('/diagram Auth flow — login, MFA, session');
    const outcome = await diagramCommand(stubs.deps).run(ctx);
    expect(stubs.created[0]).toMatchObject({ title: 'Auth flow', shape: 'diagram', channel: 'room:design' });
    const req = dispatch.request();
    expect(req.url).toBe('http://api.test/api/chat/commands/diagram/run');
    expect(req.body).toEqual({ channel: 'room:design', text: 'login, MFA, session', argumentText: 'login, MFA, session', documentId: 'new-1', requestedByName: 'Ada', clientPostsCard: true, extra: { title: 'Auth flow' } });
    expect(outcome).toMatchObject({ kind: 'run', pipelineId: 'diagram-pipeline', echo: '/diagram Auth flow — login, MFA, session' });
    expect((outcome as { card: Record<string, unknown> }).card).toMatchObject({ documentId: 'new-1', documentTitle: 'Auth flow' });
    expect(opened).toEqual([{ kind: 'document', id: 'new-1', title: 'Auth flow' }]);
  });

  it('refuses an empty prompt before creating anything', async () => {
    const stubs = makeDeps();
    await expect(diagramCommand(stubs.deps).run(makeCtx('/diagram').ctx)).rejects.toThrow(/say what to draw/i);
    expect(stubs.created).toHaveLength(0);
  });
});
