/**
 * A run beside the chat.
 *
 * Clicking a run in Activity used to leave for the pipeline page. Now it is
 * a side panel: `?panel=run:<pipelineId>:<runId>` opens beside the Activity
 * feed (no conversation in the URL) or beside a conversation, the card's
 * "run" link opens the same panel instead of navigating, and `?jump=<id>`
 * lands on a message. The panel's body is the library's; here it is the
 * PAGE's contract — the URL, the split, and the highlight.
 *
 * ChatPanel is stubbed to capture what the page hands it (`onOpenRun`,
 * `highlightedMessageId`), the way the private-run test does.
 */
import { render, screen, waitFor, cleanup, fireEvent, act } from '@testing-library/react';
import { MemoryRouter, useLocation } from 'react-router';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

interface ChatMessage { id: string; content: string; timestamp: string; userId: string; displayName: string; metadata?: Record<string, unknown> }

const h = vi.hoisted(() => ({
  messages: [] as ChatMessage[],
  lastPanelProps: null as null | { onOpenRun?: (runId: string) => void; highlightedMessageId?: string | null },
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
  useIdentityContext: () => ({ userId: 'dev-bob', displayName: 'Bob', idToken: null }),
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
vi.mock('@connorhoehn/ui-components/social/rich-composer', async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  ContextComposer: () => <div data-testid="composer" />,
}));
vi.mock('../../components/social/useConversationComposer', () => ({ useConversationComposer: () => ({}) }));
vi.mock('../../components/social/ChatSideDocument', () => ({
  ChatSideDocument: () => <div data-testid="chat-side-document" />,
}));
// The page imports ChatPanel from the /social subpath, so that is what is stubbed.
vi.mock('@connorhoehn/ui-components/social', async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  ChatPanel: (p: { onOpenRun?: (runId: string) => void; highlightedMessageId?: string | null }) => {
    h.lastPanelProps = p;
    return <div data-testid="chat-panel" data-highlighted={p.highlightedMessageId ?? ''} />;
  },
}));

import MessagesPage from '../MessagesPage';

function LocationProbe() {
  const loc = useLocation();
  return <div data-testid="location" data-pathname={loc.pathname} data-search={loc.search} />;
}

const renderAt = (path: string) =>
  render(
    <MemoryRouter initialEntries={[path]}>
      <MessagesPage />
      <LocationProbe />
    </MemoryRouter>,
  );

const location = () => screen.getByTestId('location');

beforeEach(() => {
  h.messages = [];
  h.lastPanelProps = null;
  // The run panel's loader; the snapshot and definition are not the subject here.
  vi.spyOn(globalThis, 'fetch').mockResolvedValue(new Response('{}', { status: 200, headers: { 'Content-Type': 'application/json' } }));
});
afterEach(() => { cleanup(); vi.restoreAllMocks(); });

describe('a run beside the Activity feed', () => {
  // The URL an Activity row produces when the event knows no conversation.
  it('opens ?panel=run:<pipelineId>:<runId> beside Activity, in the same split a conversation gets', async () => {
    renderAt('/social/chat?panel=run:call-transcription:run-9');
    expect(screen.getByTestId('activity-view')).toBeInTheDocument();
    expect(screen.getByTestId('activity-split')).toBeInTheDocument();
    const panel = await screen.findByTestId('chat-side-panel');
    expect(panel).toBeInTheDocument();
    const body = panel.querySelector('[data-kind="run"]');
    expect(body?.getAttribute('data-id')).toBe('call-transcription:run-9');
    expect(screen.queryByTestId('chat-side-panel-empty')).toBeNull();
    expect(screen.queryByTestId('dm-thread')).toBeNull();
  });

  it('keeps the full run one click away in the frame header', async () => {
    renderAt('/social/chat?panel=run:call-transcription:run-9');
    fireEvent.click(await screen.findByTestId('chat-side-panel-open-full'));
    await waitFor(() => expect(location().getAttribute('data-pathname')).toBe('/pipelines/call-transcription/runs/run-9'));
  });

  it('closes back to the feed alone', async () => {
    renderAt('/social/chat?panel=run:call-transcription:run-9');
    fireEvent.click(await screen.findByTestId('chat-side-panel-close'));
    await waitFor(() => expect(screen.queryByTestId('chat-side-panel')).toBeNull());
    expect(screen.getByTestId('activity-view')).toBeInTheDocument();
    expect(location().getAttribute('data-search')).toBe('');
  });
});

describe('the card\'s run link', () => {
  it('opens the run panel beside the conversation instead of navigating away', async () => {
    h.messages = [{ id: 'm-1', content: '/doc tighten', timestamp: '2026-09-10T10:00:00Z', userId: 'dev-bob', displayName: 'Bob', metadata: { kind: 'agent-run', runId: 'r-1', pipelineId: 'document-agent-edit', instruction: 'tighten', agentName: 'Haiku' } }];
    renderAt('/social/chat?channel=general');
    await waitFor(() => expect(h.lastPanelProps?.onOpenRun).toBeTypeOf('function'));
    act(() => { h.lastPanelProps!.onOpenRun!('r-1'); });
    await waitFor(() => expect(location().getAttribute('data-search')).toContain('panel=run%3Adocument-agent-edit%3Ar-1'));
    expect(location().getAttribute('data-pathname')).toBe('/social/chat/c/general');
    const panel = await screen.findByTestId('chat-side-panel');
    expect(panel.querySelector('[data-kind="run"]')?.getAttribute('data-id')).toBe('document-agent-edit:r-1');
    // Still in the conversation.
    expect(screen.getByTestId('chat-panel')).toBeInTheDocument();
  });

  it('lands on the run\'s own card when the panel opens with no jump', async () => {
    h.messages = [
      { id: 'm-0', content: 'hello', timestamp: '2026-09-10T09:00:00Z', userId: 'dev-frank', displayName: 'Frank' },
      { id: 'm-2', content: '/doc tighten', timestamp: '2026-09-10T10:00:00Z', userId: 'dev-bob', displayName: 'Bob', metadata: { kind: 'agent-run', runId: 'r-1', pipelineId: 'document-agent-edit', instruction: 'tighten', agentName: 'Haiku' } },
    ];
    renderAt('/social/chat?channel=general&panel=run:document-agent-edit:r-1');
    await waitFor(() => expect(screen.getByTestId('chat-panel').getAttribute('data-highlighted')).toBe('m-2'));
  });
});

describe('?jump=<messageId>', () => {
  it('highlights the message once it is in the transcript, then strips the param', async () => {
    h.messages = [{ id: 'm-7', content: 'hello', timestamp: '2026-09-10T09:00:00Z', userId: 'dev-frank', displayName: 'Frank' }];
    renderAt('/social/chat?channel=general&jump=m-7');
    await waitFor(() => expect(screen.getByTestId('chat-panel').getAttribute('data-highlighted')).toBe('m-7'));
    await waitFor(() => expect(location().getAttribute('data-search')).not.toContain('jump='));
    expect(location().getAttribute('data-pathname')).toBe('/social/chat/c/general');
  });

  it('waits for a message that is not loaded yet rather than dropping the request', async () => {
    h.messages = [];
    renderAt('/social/chat?channel=general&jump=m-7');
    await waitFor(() => expect(screen.getByTestId('chat-panel')).toBeInTheDocument());
    expect(screen.getByTestId('chat-panel').getAttribute('data-highlighted')).toBe('');
    expect(location().getAttribute('data-search')).toContain('jump=m-7');
  });
});
