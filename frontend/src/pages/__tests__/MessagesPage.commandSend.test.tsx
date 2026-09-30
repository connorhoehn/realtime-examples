import { act, cleanup, render, screen, waitFor } from '@testing-library/react';
import { MemoryRouter, useNavigate } from 'react-router';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const h = vi.hoisted(() => ({
  send: vi.fn(),
  onSend: null as null | ((text: string, extra?: Record<string, unknown>) => unknown),
  runCommand: vi.fn(),
  commands: [{ trigger: '/doc', label: 'Ask the doc agent', run: vi.fn() }],
}));

vi.mock('@connorhoehn/realtime-modules/client', async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  useGateway: () => ({ send: vi.fn(), onMessage: () => () => {}, connectionState: 'connected', clientId: 'c1' }),
  useGatewayOptional: () => null,
  useChatReadReceipts: () => ({ receipts: [], enabled: false, reason: 'disabled', limit: 0, loading: false, markRead: vi.fn(), readersOf: () => [], readCountOf: () => 0, refresh: vi.fn() }),
  useReactions: () => ({ reactions: [], react: vi.fn(), reactionsFor: () => [], unreact: vi.fn(), toggle: vi.fn() }),
  usePins: () => ({ pins: [], pinnedIds: new Set(), pin: vi.fn(), unpin: vi.fn(), refresh: vi.fn(), isLoading: false }),
  useCapabilities: () => ({ capabilities: {}, enabled: {}, isLoading: false }),
  useFileUpload: () => ({ upload: vi.fn(), uploads: [], transfers: [], cancel: vi.fn(), cancelTransfer: vi.fn() }),
  useAttachmentSrc: () => undefined,
}));
vi.mock('../../contexts/IdentityContext', () => ({ useIdentityContext: () => ({ userId: 'frank', displayName: 'Frank', idToken: 'tok' }) }));
vi.mock('../../contexts/NotificationsContext', () => ({ useSharedNotifications: () => ({ notifications: [], markAsRead: vi.fn() }) }));
vi.mock('../../hooks/usePeopleDirectory', () => ({ usePeopleDirectory: () => [] }));
vi.mock('../../hooks/useConversations', () => ({ isMuted: () => false, useConversations: () => ({ patchConversation: vi.fn(), conversations: [], loading: false, refresh: vi.fn() }) }));
vi.mock('../../hooks/useChannelRecordings', () => ({ useChannelRecordings: () => ({ recordings: [], loading: false }) }));
vi.mock('../../hooks/useChat', () => ({ useChat: () => ({ messages: [], send: h.send, loadHistory: vi.fn() }) }));
vi.mock('@connorhoehn/ui-components/social/rich-composer', async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  ContextComposer: (props: { context: { id: string } }) => {
    return <div data-testid="composer" data-channel={props.context.id} />;
  },
}));
vi.mock('../../components/social/useConversationComposer', () => ({
  useConversationComposer: (o: { onSend: NonNullable<typeof h.onSend> }) => { h.onSend = o.onSend; return {}; },
}));
vi.mock('../../components/social/ChatSideDocument', () => ({ ChatSideDocument: () => null }));
vi.mock('../../work-graph/WorkGraphPanel', () => ({ ActiveWorkGraphPanel: () => <div data-testid="work-graph-panel" /> }));
vi.mock('../../providers/DocumentsDomainProvider', async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  useDocumentsDomainOptional: () => ({ documents: [], presence: {}, createDocument: vi.fn() }),
}));
// The page's own command registry, replaced with one `/doc` whose outcome this
// test controls — the point under test is what the host does with the promise.
vi.mock('@connorhoehn/ui-components/social', async (importOriginal) => {
  const actual = await importOriginal<Record<string, unknown>>();
  return {
    ...actual,
    useChatCommands: () => h.commands,
    useRunChatCommand: () => h.runCommand,
  };
});

import MessagesPage from '../MessagesPage';

function ChangeConversation() {
  const navigate = useNavigate();
  return (
    <button onClick={() => navigate('/social/chat?channel=other')}>Open another conversation</button>
  );
}

function renderPage() {
  return render(
    <MemoryRouter initialEntries={['/social/chat?channel=general']}>
      <ChangeConversation />
      <MessagesPage />
    </MemoryRouter>,
  );
}

let resolveCommand: (outcome: unknown) => void;
let rejectCommand: (error: Error) => void;

beforeEach(() => {
  h.send.mockReset();
  h.onSend = null;
  h.runCommand.mockReset();
  h.runCommand.mockImplementation(() => new Promise((resolve, reject) => {
    resolveCommand = resolve;
    rejectCommand = reject;
  }));
  vi.spyOn(globalThis, 'fetch').mockResolvedValue(
    new Response('[]', { status: 200, headers: { 'Content-Type': 'application/json' } }),
  );
});
afterEach(() => { cleanup(); vi.restoreAllMocks(); });

describe('sending a slash command', () => {
  it('returns the acceptance so the composer keeps the draft until the command lands', async () => {
    renderPage();
    await waitFor(() => expect(screen.getByTestId('composer')).toBeInTheDocument());

    const accepted = h.onSend!('/doc Add release risks and owners');
    expect(accepted).toBeInstanceOf(Promise);

    // Still in flight: nothing has been posted and nothing has resolved.
    expect(h.send).not.toHaveBeenCalled();
    act(() => { resolveCommand({ kind: 'message', text: 'Added release risks and owners' }); });
    await expect(accepted as Promise<boolean>).resolves.toBe(true);
    expect(h.send).toHaveBeenCalledWith('Added release risks and owners', expect.anything());
  });

  it('rejects the send when the command fails, so the draft is not cleared for nothing', async () => {
    renderPage();
    await waitFor(() => expect(screen.getByTestId('composer')).toBeInTheDocument());

    const accepted = h.onSend!('/doc summarise this') as Promise<boolean>;
    act(() => { rejectCommand(new Error('The agent is unavailable')); });
    await expect(accepted).resolves.toBe(false);
    expect(h.send).not.toHaveBeenCalled();
  });

  it('reports a command that produced no outcome as not accepted', async () => {
    renderPage();
    await waitFor(() => expect(screen.getByTestId('composer')).toBeInTheDocument());
    const accepted = h.onSend!('/doc nothing to do') as Promise<boolean>;
    act(() => { resolveCommand(null); });
    await expect(accepted).resolves.toBe(false);
  });

  it('binds the outcome to the conversation it was typed in, not the one now open', async () => {
    renderPage();
    await waitFor(() => expect(screen.getByTestId('composer')).toBeInTheDocument());

    const accepted = h.onSend!('/doc Add release risks and owners') as Promise<boolean>;
    act(() => { screen.getByRole('button', { name: 'Open another conversation' }).click(); });
    await waitFor(() => expect(screen.getByTestId('composer')).toHaveAttribute('data-channel', 'other'));

    act(() => { resolveCommand({ kind: 'message', text: 'Added release risks and owners' }); });
    await expect(accepted).resolves.toBe(false);

    // The reader left. The outcome does NOT land in whatever thread they moved
    // to, and the send is not accepted, so the original draft survives.
    expect(h.send).not.toHaveBeenCalled();
  });
});
