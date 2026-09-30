/**
 * The agent lab as a side pane (LAB-PANE-PLAN.md).
 *
 * A running loop is a thing happening in the conversation, like a call: a
 * card in the transcript, the lab in the right-hand pane
 * (`?panel=lab:<runId>`), and the pill above the composer while the pane is
 * closed. What this asserts is that the conversation never leaves — the
 * message list, the composer slot and the call shelf in ChatPanel's `dock`
 * slot are in the DOM the whole time — and that old `?lab=` links still land
 * on the lab, as the pane.
 *
 * `ChatPanel` and `ChatLabShell` are the library's and are NOT stubbed: the
 * slots and the shell's controls are what is being asserted. Only the Tiptap
 * composer is, down to the two things the page hands it: `onSend` and the
 * `toolbarExtras` slot the pill rides.
 */
import { render, screen, waitFor, cleanup, fireEvent, act } from '@testing-library/react';
import { MemoryRouter, useLocation } from 'react-router';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

interface ChatMessage { id: string; content: string; timestamp: string; userId: string; displayName: string; metadata?: Record<string, unknown> }

const h = vi.hoisted(() => ({
  messages: [] as ChatMessage[],
  send: null as unknown as ReturnType<typeof import('vitest').vi.fn>,
  onSend: null as null | ((text: string) => void),
  /** What `GET /api/agent-loops/:runId` answers in this test. */
  loop: null as Record<string, unknown> | null,
  loopStatus: 200,
}));

vi.mock('@connorhoehn/realtime-modules/client', async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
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
vi.mock('@connorhoehn/realtime-modules/client/hangout-rooms', () => ({ updateRoom: vi.fn().mockResolvedValue({}) }));
vi.mock('../../contexts/IdentityContext', () => ({
  // A token: the loop is read with a bearer and a null token is a page that never asks.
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
  useChat: () => ({ messages: h.messages, send: h.send, loadHistory: vi.fn() }),
}));
vi.mock('@connorhoehn/ui-components/social/rich-composer', async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  ContextComposer: (p: { toolbarExtras?: unknown }) => {
    return <div data-testid="composer">{p.toolbarExtras as never}</div>;
  },
}));
vi.mock('../../components/social/useConversationComposer', () => ({
  useConversationComposer: (o: { onSend: NonNullable<typeof h.onSend> }) => { h.onSend = o.onSend; return {}; },
}));
vi.mock('../../components/social/ChatSideDocument', () => ({
  ChatSideDocument: () => <div data-testid="chat-side-document" />,
}));

// A live call in #design-guild, docked in its conversation — the case the
// user reported. `general` has no call.
const rooms = [{ slug: 'design-guild', name: 'Design Guild', createdBy: 'dev-frank', lastActiveAt: '2026-09-17T10:00:00.000Z' }];
const dock_ = vi.hoisted(() => ({ targets: [] as Array<Record<string, unknown>>, unregistered: new Set<Record<string, unknown>>() }));
vi.mock('../../providers/HangoutDomainProvider', () => ({
  useHangoutDomainOptional: () => ({ hangoutRooms: { rooms, refetch: vi.fn().mockResolvedValue(undefined) } }),
  useActiveSession: () => ({
    session: { phase: 'live', inCall: true, lobbyName: 'room:design-guild' },
    registerDockTarget: (t: Record<string, unknown>) => { dock_.targets.push(t); return () => { dock_.unregistered.add(t); }; },
    activeDockId: 'chat-canvas',
    dockTo: vi.fn(),
  }),
}));

import MessagesPage from '../MessagesPage';

function LocationProbe() {
  const loc = useLocation();
  return <div data-testid="location" data-search={loc.search} />;
}
const search = () => decodeURIComponent(screen.getByTestId('location').getAttribute('data-search') ?? '');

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
  startedAt: '2026-09-28T12:00:00.000Z',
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

const LOOP_CARD = { kind: 'agent-run', command: '/agent', instruction: 'write a haiku about this call', runId: 'run-7', pipelineId: 'chat-agent-loop', lab: { runId: 'run-7' } };

beforeEach(() => {
  h.messages = [];
  h.send = vi.fn();
  h.onSend = null;
  h.loop = RUNNING_LOOP;
  h.loopStatus = 200;
  dock_.targets.length = 0;
  dock_.unregistered.clear();
  vi.spyOn(globalThis, 'fetch').mockImplementation((input: RequestInfo | URL) => {
    const url = String(typeof input === 'string' || input instanceof URL ? input : input.url);
    if (url.endsWith('/api/chat/commands/agent/run')) {
      return Promise.resolve(new Response(JSON.stringify({ runId: 'run-7', pipelineId: 'chat-agent-loop', card: LOOP_CARD }), { status: 202, headers: { 'Content-Type': 'application/json' } }));
    }
    if (url.includes('/api/agent-loops/') && url.endsWith('/tail')) {
      // The live stream is a separate concern; the lab must be complete without it.
      return Promise.resolve(new Response('', { status: 502 }));
    }
    if (url.includes('/api/agent-loops/')) {
      return Promise.resolve(new Response(JSON.stringify(h.loop ?? {}), { status: h.loopStatus, headers: { 'Content-Type': 'application/json' } }));
    }
    return Promise.resolve(new Response('{}', { status: 200, headers: { 'Content-Type': 'application/json' } }));
  });
});
afterEach(() => { cleanup(); vi.restoreAllMocks(); });

/**
 * The conversation's own furniture — none of it may leave while the lab is
 * open. The dock slot exists only while a call is docked (`withShelf`).
 */
function expectConversationStays(withShelf = false) {
  expect(screen.getByTestId('composer')).toBeInTheDocument();
  expect(screen.getByTestId('chat-panel-composer-slot')).toBeInTheDocument();
  expect(screen.getByTestId('chat-panel-messages')).toBeInTheDocument();
  if (withShelf) expect(screen.getByTestId('chat-panel-dock-slot').contains(screen.getByTestId('chat-call-dock'))).toBe(true);
}

describe('/agent opens the lab beside the chat', () => {
  it('opens ?panel=lab:<id> and keeps the thread, the composer slot and the dock slot', async () => {
    renderAt('/social/chat?channel=general');
    await waitFor(() => expect(h.onSend).not.toBeNull());
    await act(async () => { h.onSend!('/agent write a haiku about this call'); });
    await waitFor(() => expect(search()).toContain('panel=lab:run-7'));
    expect(search()).not.toMatch(/(^|[?&])lab=/);
    // The command still lands in the thread as the loop's card.
    expect(h.send).toHaveBeenCalledWith(expect.any(String), expect.objectContaining({ kind: 'agent-run', runId: 'run-7', lab: expect.anything() }));
    const shell = await screen.findByTestId('chat-lab-shell');
    expect(shell.dataset.variant).toBe('pane');
    expectConversationStays();
  });

  it('keeps the docked call shelf — the same node — while the pane opens', async () => {
    renderAt('/social/chat?channel=room:design-guild');
    await waitFor(() => expect(screen.getByTestId('chat-call-dock')).toBeInTheDocument());
    const shelf = screen.getByTestId('chat-call-dock');
    expect(screen.getByTestId('chat-panel-dock-slot').contains(shelf)).toBe(true);
    await waitFor(() => expect(h.onSend).not.toBeNull());
    await act(async () => { h.onSend!('/agent write a haiku about this call'); });
    await screen.findByTestId('chat-lab-shell');
    expect(search()).toContain('panel=lab:run-7');
    expect(screen.getByTestId('chat-call-dock')).toBe(shelf);
    expect(screen.getByTestId('chat-panel-dock-slot').contains(shelf)).toBe(true);
    const target = dock_.targets[dock_.targets.length - 1]!;
    expect(dock_.unregistered.has(target)).toBe(false);
    expect(target.layout).toBe('shelf');
    expectConversationStays(true);
  });

  it('shows the run\'s model, budget and steps in the pane — not placeholders', async () => {
    renderAt('/social/chat?channel=general&panel=lab:run-7');
    await waitFor(() => expect(screen.getByTestId('chat-lab-shell-model')).toHaveTextContent('sonnet'));
    expect(screen.getByTestId('chat-lab-shell-budget')).toHaveTextContent('42k / 200k');
    expect(screen.getByTestId('chat-lab-shell-iterations')).toHaveTextContent('2 turns');
    expect(screen.getByTestId('chat-lab-shell-status-label')).toHaveTextContent(/running/i);
    const rail = screen.getByTestId('chat-lab-shell-steps');
    expect(rail).toHaveTextContent('Plan the meeting');
    expect(rail).toHaveTextContent('Build the deck');
  });

  it('says so when the planner fell back to one step', async () => {
    h.loop = { ...RUNNING_LOOP, plan: { source: 'fallback', notice: 'Planner answered with nothing · single step', steps: [{ id: 's1', title: 'create a ppt', kind: 'other' }] } };
    renderAt('/social/chat?channel=general&panel=lab:run-7');
    await waitFor(() => expect(screen.getByTestId('chat-lab-shell-notice')).toHaveTextContent('Planner answered with nothing'));
  });
});

describe('closing the pane', () => {
  it('Close clears the pane, the loop stays one press away on the pill', async () => {
    renderAt('/social/chat?channel=general&panel=lab:run-7');
    const close = await screen.findByTestId('chat-lab-shell-back');
    expect(close).toHaveTextContent('Close');
    fireEvent.click(close);
    await waitFor(() => expect(search()).not.toContain('panel=lab'));
    expect(screen.queryByTestId('chat-lab-shell')).toBeNull();
    expectConversationStays();
    const pill = await screen.findByTestId('chat-lab-pill');
    expect(pill).toHaveTextContent('42k/200k');
    fireEvent.click(pill);
    await waitFor(() => expect(search()).toContain('panel=lab:run-7'));
    expect(screen.queryByTestId('chat-lab-pill')).toBeNull();
  });

  it('Escape inside the pane closes it too, and the pill appears', async () => {
    renderAt('/social/chat?channel=general&panel=lab:run-7');
    await screen.findByTestId('chat-lab-shell');
    fireEvent.keyDown(screen.getByTestId('chat-lab-shell-prompt'), { key: 'Escape' });
    await waitFor(() => expect(search()).not.toContain('panel=lab'));
    expect(await screen.findByTestId('chat-lab-pill')).toBeInTheDocument();
  });

  it('offers no pill for a finished loop — its card opens the lab', async () => {
    h.loop = { ...RUNNING_LOOP, status: 'completed', steps: RUNNING_LOOP.steps.map((s) => ({ ...s, status: 'completed' })) };
    renderAt('/social/chat?channel=general&panel=lab:run-7');
    fireEvent.click(await screen.findByTestId('chat-lab-shell-back'));
    await waitFor(() => expect(search()).not.toContain('panel=lab'));
    await waitFor(() => expect(screen.getByTestId('composer')).toBeInTheDocument());
    expect(screen.queryByTestId('chat-lab-pill')).toBeNull();
  });

  it('offers no pill in a conversation that never started a loop', async () => {
    renderAt('/social/chat?channel=general');
    await screen.findByTestId('composer');
    expect(screen.queryByTestId('chat-lab-pill')).toBeNull();
  });
});

describe('old ?lab= links', () => {
  it('?lab=<id> on arrival becomes ?panel=lab:<id>, and the lab opens as the pane', async () => {
    renderAt('/social/chat?channel=general&lab=run-7');
    await waitFor(() => expect(search()).toContain('panel=lab:run-7'));
    expect(search()).not.toMatch(/(^|[?&])lab=/);
    expect((await screen.findByTestId('chat-lab-shell')).dataset.variant).toBe('pane');
    expectConversationStays();
  });
});

describe('the loop card in the transcript', () => {
  it('streams the phase and opens the lab from "Open lab"', async () => {
    h.messages = [{ id: 'm1', content: '/agent write a haiku about this call', timestamp: '2026-09-28T12:00:00.000Z', userId: 'dev-frank', displayName: 'Frank', metadata: LOOP_CARD }];
    renderAt('/social/chat?channel=general');
    const card = await screen.findByTestId('agent-run-card');
    await waitFor(() => expect(card.dataset.phase).toBe('running'));
    expect(card.dataset.mode).toBe('loop');
    expect(screen.getByTestId('agent-run-card-detail')).toHaveTextContent('Running step 1 of 2 — Plan the meeting');
    fireEvent.click(screen.getByTestId('agent-run-card-open-lab'));
    await waitFor(() => expect(search()).toContain('panel=lab:run-7'));
    expect(await screen.findByTestId('chat-lab-shell')).toBeInTheDocument();
    // The card is still in the thread beside the open pane.
    expect(screen.getByTestId('agent-run-card')).toBeInTheDocument();
  });

  it('says Planning… before the summary has anything to say', async () => {
    h.loop = { ...RUNNING_LOOP, status: 'planning', steps: [], plan: { source: 'pending', steps: [] } };
    h.messages = [{ id: 'm1', content: '/agent x', timestamp: '2026-09-28T12:00:00.000Z', userId: 'dev-frank', displayName: 'Frank', metadata: LOOP_CARD }];
    renderAt('/social/chat?channel=general');
    const card = await screen.findByTestId('agent-run-card');
    await waitFor(() => expect(card.dataset.phase).toBe('planning'));
    expect(screen.getByTestId('agent-run-card-detail')).toHaveTextContent('Planning…');
    expect(screen.getByTestId('agent-run-card-clock')).toBeInTheDocument();
    expect(screen.queryByTestId('agent-run-card-loop-steps')).toBeNull();
  });
});
