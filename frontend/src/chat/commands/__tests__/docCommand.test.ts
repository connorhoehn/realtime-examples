import { describe, it, expect, afterEach, vi } from 'vitest';
import { isChatCommandInScope } from '@connorhoehn/ui-components/social';
import { docCommand } from '../docCommand';
import { makeCtx, makeDeps, stubDispatch } from './fixtures';

afterEach(() => vi.restoreAllMocks());

describe('/doc', () => {
  const cmd = docCommand(makeDeps().deps);

  it('is only offered while a document is open beside the chat', () => {
    const closed = makeCtx('/doc x').ctx;
    expect(isChatCommandInScope(cmd, closed)).toBe(false);
    const open = makeCtx('/doc x', { sidePanel: { current: { kind: 'document', id: 'd-road' }, open: () => {}, close: () => {} } }).ctx;
    expect(isChatCommandInScope(cmd, open)).toBe(true);
    // A non-document panel open beside the chat is not a document to edit.
    const graph = makeCtx('/doc x', { sidePanel: { current: { kind: 'graph', id: 'g1' }, open: () => {}, close: () => {} } }).ctx;
    expect(isChatCommandInScope(cmd, graph)).toBe(false);
  });

  it('dispatches the instruction against the open document and echoes the command', async () => {
    const dispatch = stubDispatch();
    const { ctx } = makeCtx('/doc make the intro shorter', { sidePanel: { current: { kind: 'document', id: 'd-road' }, open: () => {}, close: () => {} } });
    const outcome = await cmd.run(ctx);
    const req = dispatch.request();
    expect(req.url).toBe('http://api.test/api/chat/commands/doc/run');
    expect(req.headers.Authorization).toBe('Bearer tok');
    expect(req.body).toEqual({ channel: 'room:design', text: 'make the intro shorter', argumentText: 'make the intro shorter', documentId: 'd-road', requestedByName: 'Ada', clientPostsCard: true });
    expect(outcome).toMatchObject({ kind: 'run', runId: 'r-1', pipelineId: 'doc-pipeline', echo: '/doc make the intro shorter' });
    // The card is what the thread renders: the server's `agent` is lifted to the name the card reads.
    // …and the document's TITLE, which the server never had: the expanded card's Document row reads it.
    expect((outcome as { card: Record<string, unknown> }).card).toMatchObject({ kind: 'agent-run', command: '/doc', documentId: 'd-road', documentTitle: 'Roadmap', agentName: 'Haiku', agentUserId: 'agent:haiku', runId: 'r-1' });
  });

  it('names the document from the side panel when there is no documents domain (the editor\'s own chat), and leaves the title off when nobody knows it', async () => {
    stubDispatch();
    const panelOnly = docCommand({ apiBaseUrl: 'http://api.test' });
    const titled = await panelOnly.run(makeCtx('/doc x', { sidePanel: { current: { kind: 'document', id: 'd-road', title: 'Roadmap (panel)' }, open: () => {}, close: () => {} } }).ctx);
    expect((titled as { card: Record<string, unknown> }).card).toMatchObject({ documentId: 'd-road', documentTitle: 'Roadmap (panel)' });
    const unknown = await panelOnly.run(makeCtx('/doc x', { sidePanel: { current: { kind: 'document', id: 'd-road' }, open: () => {}, close: () => {} } }).ctx);
    expect((unknown as { card: Record<string, unknown> }).card).not.toHaveProperty('documentTitle');
  });

  it('refuses an empty instruction and a missing token in words the toast can show', async () => {
    const open = { current: { kind: 'document', id: 'd-road' } as const, open: () => {}, close: () => {} };
    await expect(cmd.run(makeCtx('/doc', { sidePanel: open }).ctx)).rejects.toThrow(/say what to change/i);
    await expect(cmd.run(makeCtx('/doc x', { sidePanel: open, idToken: null }).ctx)).rejects.toThrow(/not signed in/i);
    await expect(cmd.run(makeCtx('/doc x').ctx)).rejects.toThrow(/open a document/i);
  });

  it('surfaces the server\'s reason when the run cannot start', async () => {
    vi.spyOn(globalThis, 'fetch').mockResolvedValueOnce(new Response(JSON.stringify({ error: 'document is locked' }), { status: 409 }));
    const { ctx } = makeCtx('/doc x', { sidePanel: { current: { kind: 'document', id: 'd-road' }, open: () => {}, close: () => {} } });
    await expect(cmd.run(ctx)).rejects.toThrow('document is locked');
  });
});
