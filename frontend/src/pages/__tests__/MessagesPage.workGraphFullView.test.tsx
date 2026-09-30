import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { MemoryRouter, useLocation } from 'react-router';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const h = vi.hoisted(() => ({ send: vi.fn(), panels: [] as Array<{ id: string; fullPage?: boolean }> }));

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
  ContextComposer: (props: { channel: string }) => <div data-testid="composer" data-channel={props.context.id} />,
}));
vi.mock('../../components/social/useConversationComposer', () => ({ useConversationComposer: () => ({}) }));
vi.mock('../../components/social/ChatSideDocument', () => ({ ChatSideDocument: () => null }));
// The panel owns its own header now, so the mock has to offer the same two
// controls the real one does — that is the contract under test here.
vi.mock('../../work-graph/WorkGraphPanel', () => ({
  ActiveWorkGraphPanel: ({ panel, expanded, onExpand, onPopOut }: {
    panel: { id: string }; expanded?: boolean; onExpand?: () => void; onPopOut?: () => void;
  }) => (
    <div data-testid="work-graph-panel" data-person={panel.id}>
      <button onClick={onExpand}>{expanded ? 'Show chat' : 'Expand board'}</button>
      <button onClick={onPopOut}>Open full page</button>
    </div>
  ),
}));
vi.mock('../../providers/DocumentsDomainProvider', async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  useDocumentsDomainOptional: () => ({ documents: [], presence: {}, createDocument: vi.fn() }),
}));

import MessagesPage from '../MessagesPage';

function Location() {
  const location = useLocation();
  return <output data-testid="location">{`${location.pathname}${location.search}`}</output>;
}

const PANEL = 'panel=work-graph%3Adev-carol&panel.day=2026-09-21&panel.timezone=UTC';

function renderPage(search: string) {
  return render(
    <MemoryRouter initialEntries={[`/social/chat?channel=general&${search}`]}>
      <Location />
      <MessagesPage />
    </MemoryRouter>,
  );
}

beforeEach(() => {
  h.send.mockReset();
  h.panels = [];
  vi.spyOn(globalThis, 'fetch').mockResolvedValue(
    new Response('[]', { status: 200, headers: { 'Content-Type': 'application/json' } }),
  );
});
afterEach(() => { cleanup(); vi.restoreAllMocks(); });

describe('the in-place full view', () => {
  it('keeps the Social rail and hides the peer chat behind a "Show chat" toggle', async () => {
    renderPage(PANEL);
    await waitFor(() => expect(screen.getByTestId('work-graph-panel')).toBeInTheDocument());
    expect(screen.queryByTestId('work-graph-full-view')).not.toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: 'Expand board' }));

    await waitFor(() => expect(screen.getByTestId('location').textContent).toContain('workGraphFull=1'));
    // Same page: the rail is still there and nothing navigated away.
    expect(screen.getByTestId('dm-rail')).toBeInTheDocument();
    expect(screen.getByTestId('location').textContent).toContain('/social/chat/c/general');
    expect(screen.getByTestId('work-graph-full-view')).toBeInTheDocument();
    // The chat column is hidden rather than unmounted, so its draft and scroll
    // position survive the toggle, and the graph is still the same panel.
    expect(screen.getByTestId('work-graph-full-panel')).toBeInTheDocument();
    expect(screen.getByTestId('work-graph-panel')).toHaveAttribute('data-person', 'dev-carol');

    fireEvent.click(screen.getByRole('button', { name: 'Show chat' }));
    await waitFor(() => expect(screen.getByTestId('location').textContent).not.toContain('workGraphFull=1'));
    expect(screen.queryByTestId('work-graph-full-view')).not.toBeInTheDocument();
  });

  it('keeps the selected node’s details pane across the full-view toggle', async () => {
    renderPage(`${PANEL}&panel.selectionKind=node&panel.selectionId=deck`);
    await waitFor(() => expect(screen.getByTestId('work-graph-panel')).toBeInTheDocument());

    fireEvent.click(screen.getByRole('button', { name: 'Expand board' }));
    await waitFor(() => expect(screen.getByTestId('location').textContent).toContain('workGraphFull=1'));
    // The selection rides in the same panel params, so the pane that is open
    // in split view is the pane that is open in full view.
    const location = screen.getByTestId('location').textContent ?? '';
    expect(location).toContain('panel.selectionKind=node');
    expect(location).toContain('panel.selectionId=deck');
  });

  it('pops out to the standalone route carrying the conversation it left', async () => {
    renderPage(PANEL);
    await waitFor(() => expect(screen.getByTestId('work-graph-panel')).toBeInTheDocument());

    fireEvent.click(screen.getByRole('button', { name: 'Open full page' }));

    await waitFor(() => expect(screen.getByTestId('location').textContent).toContain('/social/work-graph/dev-carol'));
    const location = screen.getByTestId('location').textContent ?? '';
    expect(location).toContain('from=%2Fsocial%2Fchat%2Fc%2Fgeneral');
    expect(location).toContain('day=2026-09-21');
    expect(location).toContain('timezone=UTC');
    // The split panel's own keys do not travel to a page that has no panel.
    expect(location).not.toContain('panel=');
    expect(location).not.toContain('panel.');
  });
});
