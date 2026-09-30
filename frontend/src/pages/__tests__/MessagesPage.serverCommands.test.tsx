/**
 * Server-listed commands in the composer.
 *
 * A project that only ships a server plugin — `/search`, registered with
 * platform-api's dispatcher — gets its trigger in the composer with no client
 * code: the page reads `GET /api/chat/commands` and registers a generic
 * command for every trigger the app does not already spell. The app's own
 * `/doc` stays the app's, listed once.
 */
import { render, screen, waitFor, cleanup } from '@testing-library/react';
import { MemoryRouter } from 'react-router';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { ComposerCommand } from '@connorhoehn/ui-components/social';

const h = vi.hoisted(() => ({
  send: vi.fn(),
  composerCommands: [] as ComposerCommand[],
  onSend: null as null | ((text: string) => void),
}));

vi.mock('@connorhoehn/realtime-modules/client', async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  useGateway: () => ({
    send: vi.fn(),
    onMessage: () => () => {},
    connectionState: 'connected',
    clientId: 'c1',
    currentChannel: 'general',
  }),
  useGatewayOptional: () => null,
  // Read receipts arrive over the socket; these suites mount the page without
  // one, and an unlisted export throws the moment the module is imported.
  useChatReadReceipts: () => ({
    receipts: [], enabled: false, reason: 'disabled', limit: 0, loading: false,
    markRead: vi.fn(), readersOf: () => [], readCountOf: () => 0, refresh: vi.fn(),
  }),
  useReactions: () => ({
    reactions: [], react: vi.fn(), reactionsFor: () => [], unreact: vi.fn(), toggle: vi.fn(),
  }),
  usePins: () => ({
    pins: [], pinnedIds: new Set(), pin: vi.fn(), unpin: vi.fn(), refresh: vi.fn(), isLoading: false,
  }),
  useCapabilities: () => ({ capabilities: {}, enabled: {}, isLoading: false }),
  useFileUpload: () => ({ upload: vi.fn(), uploads: [], transfers: [], cancel: vi.fn(), cancelTransfer: vi.fn() }),
  useAttachmentSrc: () => undefined,
}));

vi.mock('../../contexts/IdentityContext', () => ({
  useIdentityContext: () => ({ userId: 'dev-bob', displayName: 'Bob', idToken: 'tok' }),
}));
vi.mock('../../contexts/NotificationsContext', () => ({
  useSharedNotifications: () => ({ notifications: [], markAsRead: vi.fn() }),
}));
vi.mock('../../hooks/usePeopleDirectory', () => ({
  usePeopleDirectory: () => [{ userId: 'dev-frank', displayName: 'Frank Davis' }],
}));
vi.mock('../../hooks/useConversations', () => ({
  isMuted: () => false,
  useConversations: () => ({ patchConversation: vi.fn().mockResolvedValue(undefined), conversations: [], loading: false, refresh: vi.fn() }),
}));
vi.mock('../../hooks/useChannelRecordings', () => ({
  useChannelRecordings: () => ({ recordings: [], loading: false }),
}));
vi.mock('../../hooks/useChat', () => ({
  useChat: () => ({ messages: [], send: h.send, loadHistory: vi.fn() }),
}));
// The composer is a Tiptap surface; what matters here is the command list it
// is handed and that a sent draft reaches the page.
vi.mock('@connorhoehn/ui-components/social/rich-composer', async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  ContextComposer: (p: { commands?: ComposerCommand[] }) => {
    h.composerCommands = p.commands ?? [];
    return <div data-testid="composer" data-commands={(p.commands ?? []).map((c) => c.trigger).join(' ')} />;
  },
}));
vi.mock('../../components/social/useConversationComposer', () => ({
  useConversationComposer: (o: { onSend: NonNullable<typeof h.onSend> }) => { h.onSend = o.onSend; return {}; },
}));
vi.mock('../../components/social/ChatSideDocument', () => ({
  ChatSideDocument: () => <div data-testid="chat-side-document" />,
}));
// Documents exist in this deployment, so the app registers its own /doc —
// which is what the server's /doc must not duplicate.
vi.mock('../../providers/DocumentsDomainProvider', async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  useDocumentsDomainOptional: () => ({ documents: [], presence: {}, createDocument: vi.fn() }),
}));

import MessagesPage from '../MessagesPage';
import { PLATFORM_API_URL } from '../../utils/platformApi';

const LIST = {
  commands: [
    { trigger: '/search', pipelineId: 'people-search', description: 'Find people who know about something', requires: { argumentText: true } },
    { trigger: '/doc', pipelineId: 'document-agent-edit', description: 'The server\'s /doc', requires: { document: true } },
  ],
};

let fetchMock: ReturnType<typeof vi.spyOn>;
beforeEach(() => {
  h.send.mockClear();
  h.composerCommands = [];
  h.onSend = null;
  fetchMock = vi.spyOn(globalThis, 'fetch').mockImplementation(async (input) => {
    const url = String(input);
    if (url.endsWith('/api/chat/commands')) return new Response(JSON.stringify(LIST), { status: 200, headers: { 'Content-Type': 'application/json' } });
    if (url.endsWith('/api/chat/commands/search/run')) {
      return new Response(JSON.stringify({
        runId: 'r-s', pipelineId: 'people-search',
        card: { kind: 'agent-run', command: '/search', instruction: 'redis', runId: 'r-s', pipelineId: 'people-search', agent: { userId: 'agent:search', displayName: 'People graph' } },
      }), { status: 202, headers: { 'Content-Type': 'application/json' } });
    }
    return new Response('{}', { status: 200, headers: { 'Content-Type': 'application/json' } });
  });
});
afterEach(() => { cleanup(); vi.restoreAllMocks(); });

const renderAt = (path: string) =>
  render(
    <MemoryRouter initialEntries={[path]}>
      <MessagesPage />
    </MemoryRouter>,
  );

describe('server-listed commands', () => {
  it('lists /search in the composer from the dispatcher, and the app\'s /doc only once', async () => {
    renderAt('/social/chat?channel=general');
    await waitFor(() => expect(screen.getByTestId('composer').getAttribute('data-commands')).toContain('/search'));
    const triggers = h.composerCommands.map((c) => c.trigger);
    expect(triggers.filter((t) => t === '/doc')).toHaveLength(1);
    expect(triggers.filter((t) => t === '/search')).toHaveLength(1);
    // The app's /doc, not the server's generic one: it keeps the app's label.
    expect(h.composerCommands.find((c) => c.trigger === '/doc')!.label).toMatch(/haiku/i);
    // No server label: the description is the row's words, once.
    expect(h.composerCommands.find((c) => c.trigger === '/search')).toMatchObject({ label: 'Find people who know about something' });
    expect(h.composerCommands.find((c) => c.trigger === '/search')!.hint).toBeUndefined();
    const listUrl = fetchMock.mock.calls.map((c) => String(c[0])).find((u) => u.endsWith('/api/chat/commands'));
    expect(listUrl).toBe(`${PLATFORM_API_URL}/api/chat/commands`);
  });

  it('runs /search through the dispatcher and posts the 202\'s card into the thread', async () => {
    renderAt('/social/chat?channel=general');
    await waitFor(() => expect(h.composerCommands.some((c) => c.trigger === '/search')).toBe(true));
    h.onSend!('/search redis');
    await waitFor(() => expect(h.send).toHaveBeenCalledTimes(1));
    const runCall = fetchMock.mock.calls.find((c) => String(c[0]).endsWith('/api/chat/commands/search/run'))!;
    expect(runCall).toBeTruthy();
    expect(JSON.parse(String((runCall[1] as RequestInit).body))).toMatchObject({ channel: 'general', text: '/search redis', argumentText: 'redis', requestedByName: 'Bob' });
    expect(h.send).toHaveBeenCalledWith('/search redis', expect.objectContaining({ kind: 'agent-run', runId: 'r-s', pipelineId: 'people-search', agentName: 'People graph' }));
  });
});

