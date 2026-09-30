import { act, cleanup, render, screen, waitFor } from '@testing-library/react';
import { MemoryRouter, useNavigate } from 'react-router';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { useWorkGraphWorkspace } from '../../work-graph/workspace';

const h = vi.hoisted(() => ({ send: vi.fn(), onSend: null as null | ((text: string) => void) }));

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
vi.mock('../../contexts/IdentityContext', () => ({ useIdentityContext: () => ({ userId: 'dev-bob', displayName: 'Bob', idToken: 'tok' }) }));
vi.mock('../../contexts/NotificationsContext', () => ({ useSharedNotifications: () => ({ notifications: [], markAsRead: vi.fn() }) }));
vi.mock('../../hooks/usePeopleDirectory', () => ({ usePeopleDirectory: () => [] }));
vi.mock('../../hooks/useConversations', () => ({ isMuted: () => false, useConversations: () => ({ patchConversation: vi.fn(), conversations: [], loading: false, refresh: vi.fn() }) }));
vi.mock('../../hooks/useChannelRecordings', () => ({ useChannelRecordings: () => ({ recordings: [], loading: false }) }));
vi.mock('../../hooks/useChat', () => ({ useChat: () => ({ messages: [], send: h.send, loadHistory: vi.fn() }) }));
vi.mock('@connorhoehn/ui-components/social/rich-composer', async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  ContextComposer: () => {
    const workspace = useWorkGraphWorkspace();
    return <div data-testid="composer">
      <button onClick={() => workspace.addReference({ version: 1, personId: 'owner', day: '2026-09-19', timezone: 'UTC', target: { kind: 'node', id: 'n1' } })}>Add reference</button>
      <span data-testid="reference-count">{workspace.pendingReferences.length}</span>
    </div>;
  },
}));
vi.mock('../../components/social/useConversationComposer', () => ({
  useConversationComposer: (o: { onSend: NonNullable<typeof h.onSend> }) => { h.onSend = o.onSend; return {}; },
}));
vi.mock('../../components/social/ChatSideDocument', () => ({ ChatSideDocument: () => null }));
vi.mock('../../providers/DocumentsDomainProvider', async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  useDocumentsDomainOptional: () => ({ documents: [], presence: {}, createDocument: vi.fn() }),
}));

import MessagesPage from '../MessagesPage';

function ChangeConversation() {
  const navigate = useNavigate();
  return <><button onClick={() => navigate('/social/chat?channel=other')}>Open another conversation</button><button onClick={() => navigate('/social/chat?channel=general')}>Return to general</button></>;
}

beforeEach(() => {
  h.send.mockReset();
  h.onSend = null;
  vi.spyOn(globalThis, 'fetch').mockResolvedValue(new Response('{}', { status: 200, headers: { 'Content-Type': 'application/json' } }));
});
afterEach(() => { cleanup(); vi.restoreAllMocks(); });

describe('work references in a chat draft', () => {
  it('keeps a reference when sending throws and clears it only after an accepted send', async () => {
    render(<MemoryRouter initialEntries={['/social/chat?channel=general']}><MessagesPage /></MemoryRouter>);
    await waitFor(() => expect(screen.getByTestId('composer')).toBeInTheDocument());
    act(() => screen.getByRole('button', { name: 'Add reference' }).click());
    expect(screen.getByTestId('reference-count')).toHaveTextContent('1');
    h.send.mockImplementationOnce(() => { throw new Error('send failed'); });
    expect(() => act(() => h.onSend!('first attempt'))).toThrow('send failed');
    expect(screen.getByTestId('reference-count')).toHaveTextContent('1');
    act(() => h.onSend!('second attempt'));
    expect(h.send).toHaveBeenLastCalledWith('second attempt', expect.objectContaining({
      workReferences: [expect.objectContaining({ target: { kind: 'node', id: 'n1' } })],
    }));
    expect(screen.getByTestId('reference-count')).toHaveTextContent('0');
  });

  it('keeps each conversation’s references separate and restores the unsent original', async () => {
    render(<MemoryRouter initialEntries={['/social/chat?channel=general']}><ChangeConversation /><MessagesPage /></MemoryRouter>);
    await waitFor(() => expect(screen.getByTestId('composer')).toBeInTheDocument());
    act(() => screen.getByRole('button', { name: 'Add reference' }).click());
    expect(screen.getByTestId('reference-count')).toHaveTextContent('1');
    act(() => screen.getByRole('button', { name: 'Open another conversation' }).click());
    await waitFor(() => expect(screen.getByTestId('reference-count')).toHaveTextContent('0'));
    act(() => h.onSend!('message in other conversation'));
    expect(h.send).toHaveBeenCalledWith('message in other conversation', undefined);
    act(() => screen.getByRole('button', { name: 'Return to general' }).click());
    await waitFor(() => expect(screen.getByTestId('reference-count')).toHaveTextContent('1'));
  });
});
