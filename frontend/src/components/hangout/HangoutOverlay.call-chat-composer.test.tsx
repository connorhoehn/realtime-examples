// frontend/src/components/hangout/HangoutOverlay.call-chat-composer.test.tsx
//
// The in-call chat's composer used to be ChatPanel's bare fallback — plain
// input, no emoji, no attachments, no mentions — while the document/room
// chat next to it (DocumentChatPanel's RoomChatThread) already carried the
// full rich composer. This pins the parity fix: the call chat's `chat`
// side-panel tab now wires the same composer, with two call-specific calls
// baked in —
//
//   * @mentions are scoped to who is actually ON the call (not the whole
//     directory), and mentioning someone who is NOT rings them into the
//     call via the same `handleInvite` the People tab uses — there is no
//     membership store on this ad-hoc channel to "add" them to instead.
//   * reply/quote works the same way MessagesPage and DocumentChatPanel do:
//     a QuoteBlock above the composer, cleared on send or dismiss, riding
//     `metadata.replyTo`.
//
// Other hangout suites (`HangoutOverlay.*.test.tsx`) mock ChatPanel out to
// `null` entirely, so none of them exercise this composer. This file keeps
// ChatPanel and EmptyState real and stubs only the composer itself
// (ContextComposer, with useConversationComposer passing the host's contract
// through) — the same seam DocumentChatPanel's own suite pins — so what is
// checked here is the WIRING, not the library's Tiptap behaviour.

import { describe, it, expect, vi, afterEach } from 'vitest';
import { cleanup, render, screen, fireEvent, waitFor } from '@testing-library/react';
import React from 'react';

const h = vi.hoisted(() => ({
  send: vi.fn(),
  loadHistory: vi.fn(),
  editMessage: vi.fn(),
  deleteMessage: vi.fn(),
  setTyping: vi.fn(),
  messages: [] as Array<Record<string, unknown>>,
}));

// The in-call chat rides the app's useChat adapter over GatewayContext,
// which this focused render doesn't mount. Stub it, recording sends.
vi.mock('../../hooks/useChat', () => ({
  useChat: () => ({
    messages: h.messages,
    send: h.send,
    loadHistory: h.loadHistory,
    typingUsers: [],
    setTyping: h.setTyping,
    editMessage: h.editMessage,
    deleteMessage: h.deleteMessage,
  }),
}));

vi.mock('../../hooks/useAuthedAttachmentSrc', () => ({
  useAuthedAttachmentSrc: () => () => null,
}));

// The composer itself (a Tiptap surface) is ui-components' business — its
// suite covers that. What this panel is responsible for is the CONTRACT
// it hands the surface, so the stub exposes exactly that contract.
const composerProps = vi.hoisted(() => ({ current: null as Record<string, unknown> | null }));
// The hook's transports (uploads, directory search) are its own suite's; here
// it passes the host's contract straight through to the composer's props.
vi.mock('../social/useConversationComposer', () => ({
  useConversationComposer: (o: {
    onSend: (t: string) => void;
    onMentionNonMember?: (id: string) => void;
    disabled?: boolean;
    memberIds?: ReadonlySet<string> | null;
  }) => ({
    onSend: (m: { text: string }) => o.onSend(m.text),
    disabled: !!o.disabled,
    mentionMembers: o.memberIds ?? undefined,
    onMentionNonMember: o.onMentionNonMember,
  }),
}));
vi.mock('@connorhoehn/ui-components/social/rich-composer', async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  ContextComposer: (p: {
    onSend: (m: { text: string }) => void;
    onMentionNonMember?: (id: string) => void;
    disabled?: boolean;
    reply?: { quote: string; onDismiss?: () => void } | null;
    composerTestId?: string;
  }) => {
    composerProps.current = p;
    return (
      <div data-testid={p.composerTestId ?? 'context-composer'} data-disabled={p.disabled ? 'true' : 'false'}>
        {p.reply && (
          <div data-testid="quote-block">
            {p.reply.quote}
            <button type="button" data-testid="quote-block-dismiss" onClick={p.reply.onDismiss}>Dismiss</button>
          </div>
        )}
        <input data-testid="call-chat-input" disabled={p.disabled} />
        <button
          type="button"
          data-testid="call-chat-send"
          onClick={(e) => p.onSend({ text: (e.currentTarget.previousSibling as HTMLInputElement).value })}
        >
          Send
        </button>
        <button type="button" data-testid="call-chat-mention-outsider" onClick={() => p.onMentionNonMember?.('dev-erin')}>
          Mention outsider
        </button>
      </div>
    );
  },
}));

vi.mock('@connorhoehn/ui-components/video', () => ({
  CallNoticePill: () => null,
  // Card-scale sibling of the pill (uic 2.294.0). Listed because a partial
  // mock that omits it renders <undefined/>; this file asserts on the composer,
  // not on call notices.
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
  // Renders every side-panel tab's content unconditionally (keyed so the
  // chat tab is always reachable) — this mock is only about REACHING the
  // composer, not about which tab CallWidget's own chrome currently shows.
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

// Keeping ChatPanel, QuoteBlock and EmptyState REAL — that's the whole point
// of this file. Everything else HangoutOverlay pulls from the package is
// unrelated chrome, stubbed the same way the other hangout suites do.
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
  useIdentityContext: () => ({
    idToken: 'tok',
    displayName: 'Me',
    userId: 'me-cognito-sub',
  }),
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
import { openMessageActions } from '../../test-utils/messageActions';

function hookReturn() {
  return {
    members: [
      {
        memberId: 'me-pid-1', participantId: 'me-pid-1', displayName: 'Me', userId: 'me-cognito-sub',
        sessionId: 'arn:test:channel/abc', isSelf: true, isOwner: true, streams: [], tracks: [],
        connectionQuality: 'excellent' as const,
      },
      {
        memberId: 'them-pid-1', participantId: 'them-pid-1', displayName: 'Dave Williams', userId: 'dev-dave',
        sessionId: 'arn:test:channel/abc', isSelf: false, isOwner: true, streams: [],
        tracks: [{ kind: 'audio' as const, muted: false }],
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

function renderOverlay(sendMessage = vi.fn(), lobbyName?: string) {
  render(<HangoutOverlay open onClose={vi.fn()} sendMessage={sendMessage} onMessage={() => () => {}} {...(lobbyName ? { lobbyName } : {})} />);
  return sendMessage;
}

describe('HangoutOverlay — call chat composer', () => {
  afterEach(() => {
    cleanup();
    mockUseLVSHangout.mockReset();
    h.send.mockClear();
    h.messages = [];
    composerProps.current = null;
  });

  it('gives the call chat the rich composer — emoji and attachments on', () => {
    mockUseLVSHangout.mockReturnValue(hookReturn());
    renderOverlay();
    expect(screen.getByTestId('call-chat-composer')).toBeInTheDocument();
    // ContextComposer's defaults: emoji and attachments on unless turned off.
    expect(composerProps.current?.allowEmoji).not.toBe(false);
    expect(composerProps.current?.allowAttachments).not.toBe(false);
    // One mode: ContextComposer renders it as a static label
    // (`call-chat-composer-mode-pill`, data-single-mode), not a menu.
    expect(composerProps.current?.modes).toEqual(['chat']);
  });

  it('scopes @mentions to who is actually on the call', () => {
    mockUseLVSHangout.mockReturnValue(hookReturn());
    renderOverlay();
    const memberIds = composerProps.current?.mentionMembers as ReadonlySet<string>;
    expect(memberIds.has('me-cognito-sub')).toBe(true);
    expect(memberIds.has('dev-dave')).toBe(true);
    expect(memberIds.has('dev-erin')).toBe(false);
  });

  it('rings an off-call mention into the call rather than opening an add-to-chat step', async () => {
    mockUseLVSHangout.mockReturnValue(hookReturn());
    const sendMessage = renderOverlay();
    fireEvent.click(screen.getByTestId('call-chat-mention-outsider'));
    await waitFor(() => expect(sendMessage).toHaveBeenCalledWith(expect.objectContaining({
      service: 'call',
      action: 'invite',
      targetUserIds: ['dev-erin'],
    })));
  });

  // join-knock: a private dm: lobby admits the people it names; an invitee
  // outside it is made a guest of the live call before the ring goes out.
  it('on a private DM call, grants the invitee as a guest before ringing them', async () => {
    mockUseLVSHangout.mockReturnValue(hookReturn());
    const fetchSpy = vi.spyOn(globalThis, 'fetch').mockImplementation(async () => new Response('{}', { status: 200 }));
    const sendMessage = renderOverlay(vi.fn(), 'dm:dev-dave:me-cognito-sub');
    fireEvent.click(screen.getByTestId('call-chat-mention-outsider'));
    await waitFor(() => expect(sendMessage).toHaveBeenCalledWith(expect.objectContaining({ action: 'invite', targetUserIds: ['dev-erin'] })));
    const grant = fetchSpy.mock.calls.find(([u]) => String(u).endsWith('/api/video/sessions/guests'));
    expect(grant).toBeTruthy();
    expect(JSON.parse(String((grant![1] as RequestInit).body))).toEqual({ lobbyName: 'dm:dev-dave:me-cognito-sub', userIds: ['dev-erin'] });
    fetchSpy.mockRestore();
  });

  it('on a private DM call, a refused grant rings nobody', async () => {
    mockUseLVSHangout.mockReturnValue(hookReturn());
    const fetchSpy = vi.spyOn(globalThis, 'fetch').mockImplementation(async (u) =>
      new Response('{}', { status: String(u).endsWith('/api/video/sessions/guests') ? 404 : 200 }));
    const sendMessage = renderOverlay(vi.fn(), 'dm:dev-dave:me-cognito-sub');
    fireEvent.click(screen.getByTestId('call-chat-mention-outsider'));
    await waitFor(() => expect(fetchSpy.mock.calls.some(([u]) => String(u).endsWith('/api/video/sessions/guests'))).toBe(true));
    await new Promise((r) => setTimeout(r, 20));
    expect(sendMessage.mock.calls.map((c) => c[0]).find((m) => m.action === 'invite' && (m.targetUserIds as string[] | undefined)?.includes('dev-erin'))).toBeUndefined();
    fetchSpy.mockRestore();
  });

  it('says what the call chat is for when nothing has been said yet', () => {
    mockUseLVSHangout.mockReturnValue(hookReturn());
    renderOverlay();
    expect(screen.getByTestId('call-chat-intro')).toBeInTheDocument();
  });

  it('quotes the message Reply was clicked on, and clears the quote once sent', () => {
    mockUseLVSHangout.mockReturnValue(hookReturn());
    h.messages = [{
      id: 'm1', clientId: 'c-dave', userId: 'dev-dave', displayName: 'Dave',
      content: 'can you screen share?', timestamp: new Date().toISOString(),
    }];
    renderOverlay();

    openMessageActions();
    fireEvent.click(screen.getByRole('button', { name: 'Reply' }));
    expect(screen.getByTestId('quote-block')).toHaveTextContent('can you screen share?');

    fireEvent.change(screen.getByTestId('call-chat-input'), { target: { value: 'one sec' } });
    fireEvent.click(screen.getByTestId('call-chat-send'));

    expect(h.send).toHaveBeenCalledWith('one sec', {
      replyTo: { messageId: 'm1', author: 'Dave', text: 'can you screen share?', timestamp: h.messages[0].timestamp },
    });
    expect(screen.queryByTestId('quote-block')).toBeNull();
  });

  it('drops a pending quote when it is dismissed instead of sent', () => {
    mockUseLVSHangout.mockReturnValue(hookReturn());
    h.messages = [{
      id: 'm1', clientId: 'c-dave', userId: 'dev-dave', displayName: 'Dave', content: 'hey', timestamp: new Date().toISOString(),
    }];
    renderOverlay();

    openMessageActions();
    fireEvent.click(screen.getByRole('button', { name: 'Reply' }));
    expect(screen.getByTestId('quote-block')).toBeInTheDocument();
    fireEvent.click(screen.getByTestId('quote-block-dismiss'));
    expect(screen.queryByTestId('quote-block')).toBeNull();
  });
});
