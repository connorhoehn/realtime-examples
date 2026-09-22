/**
 * Lab mode: the chat column, lent to a running agent loop.
 *
 * `?lab=<runId>` is the whole mode. What this asserts is the PAGE's half of
 * the contract — that the param swaps the message list and composer for the
 * shell, that the shell is fed the run's real numbers rather than a
 * placeholder, that "Back to chat" gives the column back without ending the
 * run, and that a loop left running stays reachable from the composer.
 *
 * `ChatLabShell` itself is the library's and is NOT stubbed: the point of the
 * test is that the page's props reach the rendered status line, and a stub
 * would assert only that the page held an object.
 */
import { render, screen, waitFor, cleanup, fireEvent } from '@testing-library/react';
import { MemoryRouter, useLocation } from 'react-router';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

interface ChatMessage { id: string; content: string; timestamp: string; userId: string; displayName: string; metadata?: Record<string, unknown> }

const h = vi.hoisted(() => ({
  messages: [] as ChatMessage[],
  /** What `GET /api/agent-loops/:runId` answers in this test. */
  loop: null as Record<string, unknown> | null,
  loopStatus: 200,
  toolbarExtras: null as unknown,
}));

vi.mock('@connorhoehn/realtime-modules/client', () => ({
  useGateway: () => ({ send: vi.fn(), onMessage: () => () => {}, connectionState: 'connected', clientId: 'c1', currentChannel: 'general' }),
  useGatewayOptional: () => null,
  useChatReadReceipts: () => ({
    receipts: [], enabled: false, reason: 'disabled', limit: 0, loading: false,
    markRead: vi.fn(), readersOf: () => [], readCountOf: () => 0, refresh: vi.fn(),
  }),
  useReactions: () => ({ reactions: [], react: vi.fn(), reactionsFor: () => [], unreact: vi.fn(), toggle: vi.fn() }),
  usePins: () => ({ pins: [], pinnedIds: new Set(), pin: vi.fn(), unpin: vi.fn(), refresh: vi.fn(), isLoading: false }),
  useCapabilities: () => ({ capabilities: {}, enabled: {}, isLoading: false }),
  useFileUpload: () => ({ upload: vi.fn(), uploads: [], transfers: [], cancel: vi.fn(), cancelTransfer: vi.fn() }),
  useAttachmentSrc: () => undefined,
}));
vi.mock('../../contexts/IdentityContext', () => ({
  // A token, unlike the other page suites: the loop is read with a bearer and
  // a null token is a page that never asks.
  useIdentityContext: () => ({ userId: 'dev-frank', displayName: 'Frank', idToken: 'dev-token' }),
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
  useChat: () => ({ messages: h.messages, send: vi.fn(), loadHistory: vi.fn() }),
}));
// The composer is stubbed down to the one slot this suite cares about: what
// the page puts in `toolbarExtras` is where the running-loop pill lives.
vi.mock('../../components/social/RichChatSurface', () => ({
  RichChatSurface: (p: { toolbarExtras?: unknown }) => {
    h.toolbarExtras = p.toolbarExtras;
    return <div data-testid="composer">{p.toolbarExtras as never}</div>;
  },
}));
vi.mock('../../components/social/ChatSideDocument', () => ({
  ChatSideDocument: () => <div data-testid="chat-side-document" />,
}));
vi.mock('@connorhoehn/ui-components', async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  ChatPanel: (p: { composer?: React.ReactNode }) => <div data-testid="chat-panel">{p.composer}</div>,
}));

import MessagesPage from '../MessagesPage';

function LocationProbe() {
  const loc = useLocation();
  return <div data-testid="location" data-search={loc.search} />;
}

const renderAt = (path: string) =>
  render(
    <MemoryRouter initialEntries={[path]}>
      <MessagesPage />
      <LocationProbe />
    </MemoryRouter>,
  );

const RUNNING_LOOP = {
  runId: 'run-7',
  pipelineId: 'chat-agent-loop',
  status: 'running',
  model: 'sonnet',
  contextBudgetTokens: 200_000,
  contextTokens: 42_000,
  iterations: 2,
  lab: { sessionId: 'sess-1', boxId: 'box-1', runtime: 'devbox' },
  steps: [
    { id: 's1', nodeId: 'agent:s1', title: 'Plan the meeting', kind: 'meeting', status: 'running', iterations: 2, contextTokens: 42_000, tokensIn: 10, tokensOut: 5 },
    { id: 's2', nodeId: 'agent:s2', title: 'Build the deck', kind: 'deck', status: 'pending', iterations: 0, contextTokens: 0, tokensIn: 0, tokensOut: 0 },
  ],
  plan: { source: 'planner', steps: [{ id: 's1', title: 'Plan the meeting', kind: 'meeting' }, { id: 's2', title: 'Build the deck', kind: 'deck' }] },
};

beforeEach(() => {
  h.messages = [];
  h.loop = RUNNING_LOOP;
  h.loopStatus = 200;
  h.toolbarExtras = null;
  vi.spyOn(globalThis, 'fetch').mockImplementation((input: RequestInfo | URL) => {
    const url = String(typeof input === 'string' || input instanceof URL ? input : input.url);
    if (url.includes('/api/agent-loops/') && url.endsWith('/tail')) {
      // The live stream is a separate concern (and 502s against the real
      // platform today); the lab must be complete without it.
      return Promise.resolve(new Response('', { status: 502 }));
    }
    if (url.includes('/api/agent-loops/')) {
      return Promise.resolve(new Response(JSON.stringify(h.loop ?? {}), { status: h.loopStatus, headers: { 'Content-Type': 'application/json' } }));
    }
    return Promise.resolve(new Response('{}', { status: 200, headers: { 'Content-Type': 'application/json' } }));
  });
});
afterEach(() => { cleanup(); vi.restoreAllMocks(); });

describe('?lab=<runId>', () => {
  it('replaces the message list and composer with the lab shell', async () => {
    renderAt('/social/chat?channel=general&lab=run-7');
    expect(await screen.findByTestId('chat-lab-shell')).toBeInTheDocument();
    expect(screen.queryByTestId('chat-panel')).toBeNull();
    expect(screen.queryByTestId('composer')).toBeNull();
  });

  it('shows the run\'s model, its budget and its steps — not placeholders', async () => {
    renderAt('/social/chat?channel=general&lab=run-7');
    await waitFor(() => expect(screen.getByTestId('chat-lab-shell-model')).toHaveTextContent('sonnet'));
    expect(screen.getByTestId('chat-lab-shell-budget')).toHaveTextContent('42k / 200k');
    expect(screen.getByTestId('chat-lab-shell-iterations')).toHaveTextContent('2 turns');
    expect(screen.getByTestId('chat-lab-shell-status-label')).toHaveTextContent(/running/i);
    const rail = screen.getByTestId('chat-lab-shell-steps');
    expect(rail).toHaveTextContent('Plan the meeting');
    expect(rail).toHaveTextContent('Build the deck');
  });

  it('says so when the planner fell back to one step, rather than passing it off as a plan', async () => {
    h.loop = {
      ...RUNNING_LOOP,
      plan: { source: 'fallback', notice: 'Planner answered with nothing · single step', steps: [{ id: 's1', title: 'create a ppt', kind: 'other' }] },
    };
    renderAt('/social/chat?channel=general&lab=run-7');
    await waitFor(() => expect(screen.getByTestId('chat-lab-shell-notice')).toHaveTextContent('Planner answered with nothing'));
  });

  it('back to chat drops `lab` and gives the column back, keeping the loop one press away', async () => {
    renderAt('/social/chat?channel=general&lab=run-7');
    fireEvent.click(await screen.findByTestId('chat-lab-shell-back'));
    await waitFor(() => expect(screen.getByTestId('location').getAttribute('data-search')).not.toContain('lab='));
    expect(await screen.findByTestId('chat-panel')).toBeInTheDocument();
    // The run is still going, so the composer keeps the pill — and the pill
    // shows the SAME numbers the status line did.
    const pill = await screen.findByTestId('chat-lab-pill');
    expect(pill).toHaveTextContent('42k/200k');
    fireEvent.click(pill);
    await waitFor(() => expect(screen.getByTestId('location').getAttribute('data-search')).toContain('lab=run-7'));
  });

  it('offers no pill in a conversation that never started a loop', async () => {
    renderAt('/social/chat?channel=general');
    await screen.findByTestId('chat-panel');
    expect(screen.queryByTestId('chat-lab-pill')).toBeNull();
  });
});
