// The kinds that can open beside a conversation, and where the graph one
// gets its data.
import { describe, it, expect, afterEach, vi } from 'vitest';
import { buildAppSidePanelRenderers, dmPathFor, graphPanelUrl, loadGraphPanel } from '../sidePanels';

vi.mock('../../components/social/ChatSideDocument', () => ({
  ChatSideDocument: () => null,
}));

afterEach(() => vi.restoreAllMocks());

describe('app side-panel renderers', () => {
  it('render the document and the graph kinds', () => {
    const renderers = buildAppSidePanelRenderers({ apiBaseUrl: 'http://api.test', idToken: 'tok', navigate: () => {} });
    expect(Object.keys(renderers).sort()).toEqual(['document', 'graph']);
    expect(typeof renderers.graph).toBe('function');
  });

  it('build the graph load URL from the panel id, percent-encoded, with the bearer', async () => {
    expect(graphPanelUrl('http://api.test', 'search:redis experts')).toBe('http://api.test/api/chat/panels/graph/search%3Aredis%20experts');
    const fetchMock = vi.spyOn(globalThis, 'fetch').mockResolvedValue(
      new Response(JSON.stringify({ people: [{ id: 'u-1', name: 'Grace' }], query: 'redis' }), { status: 200, headers: { 'Content-Type': 'application/json' } }),
    );
    const data = await loadGraphPanel('http://api.test', 'tok')({ kind: 'graph', id: 'g-1' });
    const [url, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    expect(url).toBe('http://api.test/api/chat/panels/graph/g-1');
    expect((init.headers as Record<string, string>).Authorization).toBe('Bearer tok');
    expect(data).toEqual({ people: [{ id: 'u-1', name: 'Grace' }], query: 'redis' });
  });

  it('surface a failed load as the panel\'s error, not an empty graph', async () => {
    vi.spyOn(globalThis, 'fetch').mockResolvedValue(new Response('{}', { status: 404 }));
    await expect(loadGraphPanel('http://api.test', 'tok')({ kind: 'graph', id: 'missing' })).rejects.toThrow(/404/);
  });

  it('message a person through the DM route', () => {
    expect(dmPathFor('dev-frank')).toBe('/social/chat/dm/dev-frank');
    expect(dmPathFor('a/b')).toBe('/social/chat/dm/a%2Fb');
  });
});
