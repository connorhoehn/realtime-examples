/**
 * Private run cards.
 *
 * `/summarize` answers with `visibility: 'private'`: the card is shown to the
 * person who ran it and nobody else, and nothing is sent until they choose
 * "Post to conversation". Posting sends the card's metadata once through the
 * normal send path, binds the summary page to the channel, and drops the
 * private card. "Dismiss" drops it without sending.
 *
 * ChatPanel is stubbed: the installed ui-components (2.235.0) predates the
 * `localMessages` prop, so the stub renders what the real panel will — the
 * note and the action buttons — and the test is about the PAGE's contract
 * with it (what it hands over, and what the actions do).
 */
import { render, screen, waitFor, cleanup, fireEvent, act } from '@testing-library/react';
import type { ReactNode } from 'react';
import { MemoryRouter } from 'react-router';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { ComposerCommand } from '@connorhoehn/ui-components/social';

interface StubLocalMessage {
  id: string;
  timestamp: string;
  content: string;
  metadata: Record<string, unknown>;
  note?: string;
  actions?: Array<{ id: string; label: string; onSelect: () => void; primary?: boolean }>;
}

const h = vi.hoisted(() => ({
  send: vi.fn(),
  updateDocumentMeta: vi.fn(),
  composerCommands: [] as ComposerCommand[],
  onSend: null as null | ((text: string) => void),
  lastPanelProps: null as null | { messages: unknown[]; localMessages?: StubLocalMessage[]; agentRunStatus?: (runId: string) => unknown },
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
vi.mock('@connorhoehn/ui-components/social/rich-composer', async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  ContextComposer: (p: { commands?: ComposerCommand[] }) => {
    h.composerCommands = p.commands ?? [];
    return <div data-testid="composer" />;
  },
}));
vi.mock('../../components/social/useConversationComposer', () => ({
  useConversationComposer: (o: { onSend: NonNullable<typeof h.onSend> }) => { h.onSend = o.onSend; return {}; },
}));
vi.mock('../../components/social/ChatSideDocument', () => ({
  ChatSideDocument: () => <div data-testid="chat-side-document" />,
}));
// The real panel is in the installed library, which predates `localMessages`;
// this stub renders the same observable surface the library's tests cover.
// The page imports ChatPanel from the /social subpath, so that is what is mocked.
vi.mock('@connorhoehn/ui-components/social', async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  ChatPanel: (p: { messages: unknown[]; localMessages?: StubLocalMessage[]; agentRunStatus?: (runId: string) => unknown; composer?: ReactNode }) => {
    h.lastPanelProps = p;
    return (
      <div data-testid="chat-panel">
        {/* The page's composer (the ContextComposer stub above) rides in this slot. */}
        {p.composer}
        {(p.localMessages ?? []).map((m) => (
          <div key={m.id} data-testid="chat-local-message" data-local-message-id={m.id}>
            <span>{m.content}</span>
            <span data-testid="chat-local-message-note">{m.note ?? 'Only you can see this'}</span>
            {(m.actions ?? []).map((a) => <button key={a.id} type="button" onClick={a.onSelect}>{a.label}</button>)}
          </div>
        ))}
      </div>
    );
  },
}));
// Documents exist here, so /summarize is in scope; createDocument reports the
// new page back the way the gateway does, and updateDocumentMeta is what
// posting uses to bind the page to the channel.
vi.mock('../../providers/DocumentsDomainProvider', async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  useDocumentsDomainOptional: () => ({
    documents: [],
    presence: {},
    createDocument: (meta: { title: string; onCreated?: (doc: Record<string, unknown>) => void }) => {
      meta.onCreated?.({ id: 'page-1', title: meta.title, type: 'custom', status: 'active', createdBy: 'dev-bob', createdAt: 'now', updatedAt: 'now', icon: '📄' });
    },
    updateDocumentMeta: h.updateDocumentMeta,
  }),
}));

import MessagesPage from '../MessagesPage';

const CARD = { kind: 'agent-run', command: '/summarize', instruction: 'Summarise this conversation', runId: 'r-sum', pipelineId: 'summarize', documentId: 'page-1', agent: { userId: 'agent:haiku', displayName: 'Haiku' } };

beforeEach(() => {
  h.send.mockClear();
  h.updateDocumentMeta.mockClear();
  h.composerCommands = [];
  h.onSend = null;
  h.lastPanelProps = null;
  vi.spyOn(globalThis, 'fetch').mockImplementation(async (input) => {
    const url = String(input);
    if (url.endsWith('/api/chat/commands')) return new Response(JSON.stringify({ commands: [] }), { status: 200, headers: { 'Content-Type': 'application/json' } });
    if (url.endsWith('/api/chat/commands/summarize/run')) {
      return new Response(JSON.stringify({ runId: 'r-sum', pipelineId: 'summarize', card: CARD }), { status: 202, headers: { 'Content-Type': 'application/json' } });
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

async function runSummarize() {
  renderAt('/social/chat?channel=general');
  await waitFor(() => expect(h.composerCommands.some((c) => c.trigger === '/summarize')).toBe(true));
  await act(async () => { h.onSend!('/summarize'); });
  await waitFor(() => expect(screen.getByTestId('chat-local-message')).toBeInTheDocument());
}

describe('private run cards', () => {
  it('shows a private outcome to the viewer alone: a local card with "Only you can see this", and nothing sent', async () => {
    await runSummarize();
    expect(screen.getByTestId('chat-local-message-note').textContent).toMatch(/^Only you can see this/);
    expect(screen.getByRole('button', { name: 'Post to conversation' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Dismiss' })).toBeInTheDocument();
    expect(h.send).not.toHaveBeenCalled();
    // The card carries the dispatcher's metadata, so the panel renders it as an agent-run card.
    const local = h.lastPanelProps!.localMessages![0];
    expect(local.metadata).toMatchObject({ kind: 'agent-run', runId: 'r-sum', pipelineId: 'summarize', documentId: 'page-1', agentName: 'Haiku' });
    // Its run is tracked like a posted one: the status lookup answers for it.
    expect(typeof h.lastPanelProps!.agentRunStatus).toBe('function');
  });

  it('"Post to conversation" sends the card metadata once, binds the page to the channel, and removes the local card', async () => {
    await runSummarize();
    fireEvent.click(screen.getByRole('button', { name: 'Post to conversation' }));
    await waitFor(() => expect(h.send).toHaveBeenCalledTimes(1));
    expect(h.send).toHaveBeenCalledWith('/summarize', expect.objectContaining({ kind: 'agent-run', runId: 'r-sum', pipelineId: 'summarize', documentId: 'page-1', agentName: 'Haiku' }));
    expect(h.updateDocumentMeta).toHaveBeenCalledWith('page-1', { channel: 'general' });
    await waitFor(() => expect(screen.queryByTestId('chat-local-message')).toBeNull());
    expect(h.send).toHaveBeenCalledTimes(1);
  });

  it('"Dismiss" removes the local card without sending or binding anything', async () => {
    await runSummarize();
    fireEvent.click(screen.getByRole('button', { name: 'Dismiss' }));
    await waitFor(() => expect(screen.queryByTestId('chat-local-message')).toBeNull());
    expect(h.send).not.toHaveBeenCalled();
    expect(h.updateDocumentMeta).not.toHaveBeenCalled();
  });
});
