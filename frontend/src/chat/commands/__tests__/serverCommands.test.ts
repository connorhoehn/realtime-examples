// The server-listed layer: platform-api's `GET /api/chat/commands` becomes
// generic commands for every trigger the app does not already spell, and each
// one posts to the dispatcher the way the app's own commands do.
import { describe, it, expect, afterEach, vi } from 'vitest';
import { renderHook, waitFor } from '@testing-library/react';
import { isChatCommandInScope } from '@connorhoehn/ui-components/social';
import { serverChatCommands, useServerChatCommands, type ServerChatCommandInfo } from '../serverCommands';
import { docCommand } from '../docCommand';
import { DOCS, makeCtx, makeDeps, stubDispatch } from './fixtures';

afterEach(() => vi.restoreAllMocks());

const LISTED: ServerChatCommandInfo[] = [
  { trigger: '/search', pipelineId: 'people-search', description: 'Find people who know about something', requires: { argumentText: true } },
  { trigger: '/doc', pipelineId: 'document-agent-edit', description: 'The server\'s own /doc', requires: { document: true, argumentText: true } },
  { trigger: '/audit', pipelineId: 'doc-audit', description: 'Audit the open document', requires: { document: true } },
];

function stubList(body: unknown, status = 200) {
  return vi.spyOn(globalThis, 'fetch').mockImplementation(async (input, init) => {
    if (String(input).endsWith('/api/chat/commands')) {
      return new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });
    }
    throw new Error(`unexpected fetch ${String(input)} ${init?.method ?? 'GET'}`);
  });
}

describe('serverChatCommands', () => {
  const existing = [docCommand(makeDeps().deps)];

  it('offers every listed trigger the app does not define; a row with only a description shows it once, as the label', () => {
    const cmds = serverChatCommands(LISTED, { apiBaseUrl: 'http://api.test', existing });
    expect(cmds.map((c) => c.trigger)).toEqual(['/search', '/audit']);
    const search = cmds[0]!;
    expect(search.label).toBe('Find people who know about something');
    expect(search.hint).toBeUndefined();
    expect(search.description).toBe('Find people who know about something');
    expect(search.scope).toBe('always');
    expect(cmds[1]!.scope).toBe('document-open');
  });

  it('uses the server\'s label and hint when it sent them, and the bare trigger when it sent nothing else', () => {
    const [labelled, bare] = serverChatCommands([
      { trigger: '/search', pipelineId: 'people-search', label: 'Find people', hint: 'by what they know', description: 'Find people by what they know' },
      { trigger: '/ping', pipelineId: 'ping' },
    ], { apiBaseUrl: 'http://api.test', existing: [] });
    expect(labelled).toMatchObject({ label: 'Find people', hint: 'by what they know', description: 'Find people by what they know' });
    expect(bare!.label).toBe('/ping');
    expect(bare!.hint).toBeUndefined();
  });

  it('never duplicates a trigger the app already registers, whatever its case', () => {
    const cmds = serverChatCommands([{ trigger: '/DOC', pipelineId: 'x' }, { trigger: 'doc', pipelineId: 'y' }, { trigger: '/search', pipelineId: 'z' }], { apiBaseUrl: 'http://api.test', existing });
    expect(cmds.map((c) => c.trigger)).toEqual(['/search']);
  });

  it('drops document commands where the host ships chat without documents, as the app does its own', () => {
    const cmds = serverChatCommands(LISTED, { apiBaseUrl: 'http://api.test', existing: [], documentsAvailable: false });
    expect(cmds.map((c) => c.trigger)).toEqual(['/search']);
  });

  it('is in scope only with a document open when the server says the command needs one', () => {
    const audit = serverChatCommands(LISTED, { apiBaseUrl: 'http://api.test', existing }).find((c) => c.trigger === '/audit')!;
    expect(isChatCommandInScope(audit, makeCtx('/audit').ctx)).toBe(false);
    expect(isChatCommandInScope(audit, makeCtx('/audit', { sidePanel: { current: { kind: 'document', id: 'd-road' }, open: () => {}, close: () => {} } }).ctx)).toBe(true);
  });

  it('posts /search to the dispatcher and shapes the 202 as a run outcome that echoes the text', async () => {
    const dispatch = stubDispatch();
    const search = serverChatCommands(LISTED, { apiBaseUrl: 'http://api.test', existing })[0]!;
    const outcome = await search.run(makeCtx('/search who knows redis').ctx);
    const req = dispatch.request();
    expect(req.url).toBe('http://api.test/api/chat/commands/search/run');
    expect(req.headers.Authorization).toBe('Bearer tok');
    expect(req.body).toEqual({ channel: 'room:design', text: '/search who knows redis', argumentText: 'who knows redis', requestedByName: 'Ada', clientPostsCard: true });
    expect(outcome).toMatchObject({ kind: 'run', runId: 'r-1', pipelineId: 'search-pipeline', echo: '/search who knows redis' });
    expect((outcome as { card: Record<string, unknown> }).card).toMatchObject({ kind: 'agent-run', command: '/search', agentName: 'Haiku' });
  });

  it('sends the open document when the server asks for one, and refuses without it', async () => {
    const dispatch = stubDispatch();
    const audit = serverChatCommands(LISTED, { apiBaseUrl: 'http://api.test', existing }).find((c) => c.trigger === '/audit')!;
    await expect(audit.run(makeCtx('/audit').ctx)).rejects.toThrow(/open a document/i);
    await audit.run(makeCtx('/audit', { sidePanel: { current: { kind: 'document', id: 'd-road' }, open: () => {}, close: () => {} } }).ctx);
    expect(dispatch.request().body).toMatchObject({ documentId: 'd-road', text: '/audit' });
  });

  it('stamps the open document\'s title on the card from the host\'s documents, read at run time — never on the wire', async () => {
    const dispatch = stubDispatch();
    const audit = serverChatCommands(LISTED, { apiBaseUrl: 'http://api.test', existing, documents: () => DOCS }).find((c) => c.trigger === '/audit')!;
    const outcome = await audit.run(makeCtx('/audit', { sidePanel: { current: { kind: 'document', id: 'd-road' }, open: () => {}, close: () => {} } }).ctx);
    expect((outcome as { card: Record<string, unknown> }).card).toMatchObject({ documentId: 'd-road', documentTitle: 'Roadmap' });
    expect(dispatch.request().body).not.toHaveProperty('documentTitle');
    // Without a documents getter the side panel's own header is the fallback.
    const bare = serverChatCommands(LISTED, { apiBaseUrl: 'http://api.test', existing }).find((c) => c.trigger === '/audit')!;
    const fromPanel = await bare.run(makeCtx('/audit', { sidePanel: { current: { kind: 'document', id: 'd-road', title: 'Roadmap (panel)' }, open: () => {}, close: () => {} } }).ctx);
    expect((fromPanel as { card: Record<string, unknown> }).card).toMatchObject({ documentTitle: 'Roadmap (panel)' });
  });

  it('asks for text when the server requires it', async () => {
    const search = serverChatCommands(LISTED, { apiBaseUrl: 'http://api.test', existing })[0]!;
    await expect(search.run(makeCtx('/search').ctx)).rejects.toThrow(/say what to search/i);
  });
});

describe('useServerChatCommands', () => {
  const existing = [docCommand(makeDeps().deps)];

  it('fetches the list once with the bearer and registers /search but not the app\'s /doc', async () => {
    const fetchMock = stubList({ commands: LISTED });
    const { result, rerender } = renderHook(() => useServerChatCommands({ apiBaseUrl: 'http://api.test', idToken: 'tok', deps: { existing } }));
    expect(result.current).toEqual([]);
    await waitFor(() => expect(result.current.map((c) => c.trigger)).toEqual(['/search', '/audit']));
    const [url, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    expect(url).toBe('http://api.test/api/chat/commands');
    expect((init.headers as Record<string, string>).Authorization).toBe('Bearer tok');
    rerender();
    rerender();
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it('reads the documents domain through a ref: a new domain identity neither refetches nor rebuilds the list, yet the run sees the latest documents', async () => {
    stubList({ commands: LISTED });
    let docsDomain = { documents: DOCS.slice(0, 1), createDocument: () => {} };
    const { result, rerender } = renderHook(() => useServerChatCommands({ apiBaseUrl: 'http://api.test', idToken: 'tok', deps: { existing, docsDomain } }));
    await waitFor(() => expect(result.current.map((c) => c.trigger)).toEqual(['/search', '/audit']));
    const first = result.current;
    docsDomain = { documents: DOCS, createDocument: () => {} };
    rerender();
    expect(result.current).toBe(first);
    vi.restoreAllMocks();
    stubDispatch();
    const outcome = await result.current[1]!.run(makeCtx('/audit', { sidePanel: { current: { kind: 'document', id: 'd-road' }, open: () => {}, close: () => {} } }).ctx);
    expect((outcome as { card: Record<string, unknown> }).card).toMatchObject({ documentTitle: 'Roadmap' });
  });

  it('offers nothing without a token, and nothing when the list cannot be read', async () => {
    const fetchMock = stubList({ error: 'nope' }, 500);
    const none = renderHook(() => useServerChatCommands({ apiBaseUrl: 'http://api.test', idToken: null, deps: { existing } }));
    expect(none.result.current).toEqual([]);
    expect(fetchMock).not.toHaveBeenCalled();
    const failed = renderHook(() => useServerChatCommands({ apiBaseUrl: 'http://api.test', idToken: 'tok', deps: { existing } }));
    await waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(1));
    await waitFor(() => expect(failed.result.current).toEqual([]));
  });
});
