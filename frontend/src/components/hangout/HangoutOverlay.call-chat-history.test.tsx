// frontend/src/components/hangout/HangoutOverlay.call-chat-history.test.tsx
//
// The in-call chat was the one chat surface in the app with no history. The
// gateway's join push carries twenty messages; nothing here ever asked for
// more, so everything said before that was gone from the UI with no
// affordance hinting it had ever existed. The adapter has always had
// `loadHistory` — the panel was simply never handed `onLoadMore`.
//
// What is pinned here is the seam, in the shape DocumentChatPanel already
// uses: the button appears only when the gateway's OWN answer says there may
// be more behind it, the next click asks for the next page, and the paging
// starts over when the overlay is repointed at a different call's thread.
//
// The call-specific trap has its own test below: this channel is where the
// speaker's client posts its final caption lines, so `messages.length` is not
// a measure of history here and must never be the thing that decides.
//
// ChatPanel is kept REAL (the button is its render, not ours) and only the
// composer is stubbed — the same seam HangoutOverlay.call-chat-composer.test
// picks.

import { describe, it, expect, vi, afterEach } from 'vitest';
import { cleanup, render, screen, fireEvent, act } from '@testing-library/react';
import React from 'react';
import type { GatewayMessage } from '../../types/gateway';

const CALL_CHAT_CHANNEL = 'chat:call:global-hangout';

const h = vi.hoisted(() => ({
  send: vi.fn(),
  loadHistory: vi.fn(),
  messages: [] as Array<Record<string, unknown>>,
}));

vi.mock('../../hooks/useChat', () => ({
  useChat: () => ({
    messages: h.messages,
    send: h.send,
    loadHistory: h.loadHistory,
    typingUsers: [],
    setTyping: vi.fn(),
    editMessage: vi.fn(),
    deleteMessage: vi.fn(),
  }),
}));

vi.mock('../../hooks/useAuthedAttachmentSrc', () => ({
  useAuthedAttachmentSrc: () => () => null,
}));

vi.mock('../social/useConversationComposer', () => ({ useConversationComposer: () => ({ onSend: () => {} }) }));
vi.mock('@connorhoehn/ui-components/social/rich-composer', async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  ContextComposer: () => <div data-testid="call-chat-composer" />,
}));

vi.mock('@connorhoehn/ui-components/video', () => ({
  CallNoticePill: () => null,
  // Partial factories over this module render <undefined/> and throw for any
  // symbol they leave out, so every name HangoutOverlay imports is listed
  // even where this file has no opinion about it.
  CallInterruptedNotice: () => null,
  CircularIconToggle: () => null,
  SparklesIcon: () => null,
  CallSettingsDialog: () => null,
  CallSidePanel: () => null,
  CallSidePanelToggles: () => null,
  DeviceSettingsPanel: () => null,
  CaptionsIcon: () => null,
  TranscriptOverlay: () => null,
  ChatBubbleIcon: () => null,
  UserPlusIcon: () => null,
  // Renders every side-panel tab unconditionally so the chat tab is reachable
  // without driving the widget's own chrome, which is not what is under test.
  CallWidget: ({
    layoutComponent, dataAttrs, sidePanelTabs,
  }: {
    layoutComponent?: React.ReactNode;
    dataAttrs?: Record<string, string>;
    sidePanelTabs?: Array<{ id: string; label?: string; content?: React.ReactNode }>;
  }) =>
    React.createElement(
      'div',
      dataAttrs,
      layoutComponent,
      (sidePanelTabs ?? []).map((t) =>
        React.createElement('div', { key: t.id, 'data-testid': `tab-content-${t.id}` }, t.content)),
    ),
  HangoutLayout: () => React.createElement('div', { 'data-testid': 'hangout-layout' }),
  CallParticipantStrip: () => React.createElement('div', { 'data-testid': 'call-participant-strip' }),
  AutoplayGate: () => null,
  RosterPanel: () => null,
  useActiveSpeaker: () => ({ activeSpeakerId: null }),
  useMuteWhileTalking: () => false,
  StreamVideo: () => null,
  RemoteTileSlot: () => null,
  CallingStatusPill: () => null,
  ReconnectingBanner: () => null,
  MuteWhileTalkingToast: () => null,
    RecordingChip: () => null,
    ReactionOverlay: () => null,
    ReactionPickerButton: () => null,
}));

vi.mock('@connorhoehn/ui-components', async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
    InviteToCallDialog: () => null,
    InviteCandidateList: () => null,
}));

vi.mock('@connorhoehn/ui-components/shared', async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
    useToastOptional: () => null,
    Avatar: () => null,
    FloatingPanel: () => null,
    IconButton: () => null,
    Banner: ({ children, 'data-testid': testId }: { children?: React.ReactNode; 'data-testid'?: string }) =>
      React.createElement('div', { 'data-testid': testId }, children),
    Button: ({ children, onClick, 'data-testid': testId }: { children?: React.ReactNode; onClick?: () => void; 'data-testid'?: string }) =>
      React.createElement('button', { onClick, 'data-testid': testId }, children),
}));

vi.mock('../../hooks/useVideoCall', () => ({
  useVideoCall: () => ({
    callState: 'active',
    stageToken: 'tok',
    participantId: 'me-pid-1',
    sessionId: 'sess-1',
    userId: 'me',
    error: null,
    startCall: vi.fn(),
    endCall: vi.fn(),
  }),
}));

vi.mock('../../contexts/IdentityContext', () => ({
  useIdentityContext: () => ({ idToken: 'tok', displayName: 'Me', userId: 'me-cognito-sub' }),
}));

vi.mock('../../hooks/useRecordingState', () => ({
  useRecordingState: () => ({ isRecording: false, recordingId: null, startedAt: null }),
}));

const mockUseLVSHangout = vi.fn();
vi.mock('@connorhoehn/lvs-react', async () => {
  const actual = await vi.importActual<Record<string, unknown>>('@connorhoehn/lvs-react');
  return {
    ...actual,
    decodeArn: () => 'arn:test:channel/abc',
    LVSHangoutSessionProvider: ({ children }: { children?: React.ReactNode }) => children,
    useLVSHangoutShared: () => mockUseLVSHangout(),
  };
});

import { HangoutOverlay } from './HangoutOverlay';

function hookReturn() {
  return {
    members: [
      {
        memberId: 'me-pid-1', participantId: 'me-pid-1', displayName: 'Me', userId: 'me-cognito-sub',
        sessionId: 'arn:test:channel/abc', isSelf: true, isOwner: true, streams: [], tracks: [],
        connectionQuality: 'excellent' as const,
      },
    ],
    isJoined: true,
    isScreenSharing: false,
    isCameraEnabled: false,
    error: null,
    connectionState: 'connected' as const,
    toggleMute: vi.fn(),
    toggleCamera: vi.fn(),
    enableCamera: vi.fn(),
    disableCamera: vi.fn(),
    setCameraEnabled: vi.fn(),
    startScreenShare: vi.fn(),
    stopScreenShare: vi.fn(),
    leave: vi.fn(),
  };
}

/** The gateway side of the overlay's `onMessage`, so history frames can be answered. */
function makeSocket() {
  const handlers: Array<(msg: GatewayMessage) => void> = [];
  return {
    onMessage: (handler: (msg: GatewayMessage) => void) => {
      handlers.push(handler);
      return () => { handlers.splice(handlers.indexOf(handler), 1); };
    },
    deliver(msg: GatewayMessage) {
      act(() => { handlers.slice().forEach((fn) => fn(msg)); });
    },
  };
}

/** A thread `n` messages deep, as the panel would have it. */
function thread(n: number) {
  return Array.from({ length: n }, (_, i) => ({
    id: `m${i}`, clientId: 'c-dave', userId: 'dev-dave', displayName: 'Dave',
    content: `line ${i}`, timestamp: new Date(1_700_000_000_000 + i).toISOString(),
  }));
}

/** What the gateway puts on the wire in answer to a history request. */
const historyFrame = (count: number, channel = CALL_CHAT_CHANNEL): GatewayMessage => ({
  type: 'chat', action: 'history', channel, messages: Array.from({ length: count }, (_, i) => ({ id: `m${i}` })),
});

describe('HangoutOverlay — reaching the rest of the call chat', () => {
  afterEach(() => {
    cleanup();
    mockUseLVSHangout.mockReset();
    h.loadHistory.mockClear();
    h.messages = [];
  });

  const mount = (socket: ReturnType<typeof makeSocket>, lobbyName?: string) =>
    render(
      <HangoutOverlay open onClose={vi.fn()} sendMessage={vi.fn()} onMessage={socket.onMessage} lobbyName={lobbyName} />,
    );

  it('offers earlier messages when the join push came back full, and asks for the next page', () => {
    mockUseLVSHangout.mockReturnValue(hookReturn());
    const socket = makeSocket();
    h.messages = thread(20);
    mount(socket);
    socket.deliver(historyFrame(20));

    fireEvent.click(screen.getByText('Load earlier messages'));
    expect(h.loadHistory).toHaveBeenCalledWith(70);
  });

  it('says nothing on a thread short enough to be entirely on screen', () => {
    mockUseLVSHangout.mockReturnValue(hookReturn());
    const socket = makeSocket();
    h.messages = thread(15);
    mount(socket);
    socket.deliver(historyFrame(15));

    expect(screen.queryByText('Load earlier messages')).toBeNull();
  });

  it('does not invent earlier messages because captions filled the thread', () => {
    // The speaker's own client posts every final caption line into this
    // channel, so a call that is entirely on screen crosses the join limit
    // within a minute of anybody talking. Counting messages would offer
    // earlier ones that have never existed; the gateway's answer would not.
    mockUseLVSHangout.mockReturnValue(hookReturn());
    const socket = makeSocket();
    h.messages = thread(15);
    const view = mount(socket);
    socket.deliver(historyFrame(15));
    expect(screen.queryByText('Load earlier messages')).toBeNull();

    h.messages = thread(25);
    act(() => {
      view.rerender(
        <HangoutOverlay open onClose={vi.fn()} sendMessage={vi.fn()} onMessage={socket.onMessage} />,
      );
    });

    expect(screen.queryByText('Load earlier messages')).toBeNull();
  });

  it('retires the button once the gateway has given us the whole thread', () => {
    mockUseLVSHangout.mockReturnValue(hookReturn());
    const socket = makeSocket();
    h.messages = thread(20);
    mount(socket);
    socket.deliver(historyFrame(20));

    fireEvent.click(screen.getByText('Load earlier messages'));
    // Fewer than the 70 asked for: this IS the start of the thread, and the
    // frame is also the receipt that clears the pending state — a reload
    // returning what was already on screen never changes `messages.length`.
    socket.deliver(historyFrame(42));

    expect(screen.queryByTestId('chat-panel-load-more')).toBeNull();
  });

  it('starts paging over when the overlay is repointed at another call', () => {
    // `chat:call:<lobbyName>` follows the lobby, which can change while this
    // overlay stays mounted. A limit carried across would describe the thread
    // nobody is looking at any more.
    mockUseLVSHangout.mockReturnValue(hookReturn());
    const socket = makeSocket();
    h.messages = thread(20);
    const view = mount(socket);
    socket.deliver(historyFrame(20));
    fireEvent.click(screen.getByText('Load earlier messages'));
    expect(h.loadHistory).toHaveBeenLastCalledWith(70);
    socket.deliver(historyFrame(70));
    h.loadHistory.mockClear();

    h.messages = thread(20);
    act(() => {
      view.rerender(
        <HangoutOverlay open onClose={vi.fn()} sendMessage={vi.fn()} onMessage={socket.onMessage} lobbyName="room:design" />,
      );
    });
    socket.deliver(historyFrame(20, 'chat:call:room:design'));

    fireEvent.click(screen.getByText('Load earlier messages'));
    expect(h.loadHistory).toHaveBeenCalledWith(70);
  });
});
