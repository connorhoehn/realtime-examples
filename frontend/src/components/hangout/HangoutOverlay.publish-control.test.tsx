// frontend/src/components/hangout/HangoutOverlay.publish-control.test.tsx
//
// Who may publish in a hangout, end to end inside the overlay:
//
//   - the revoked participant is told, cannot turn the mic or camera back on,
//     and stays in the call;
//   - after a grant they are offered "Turn on camera and mic", and nothing
//     starts until they press it;
//   - the host (platform-api's `hostOf`, read from the session record) gets a
//     ⋯ on each other person's People row ("Make view only" / "Allow to
//     publish"), confirms, and the change goes to platform-api's participant
//     route; the row then reads "View only". Anyone else gets no row action,
//     and a 403 (not the host) takes it away.
//
// Library composites that carry the behaviour under test (RosterPanel,
// DropdownMenu, ConfirmDialog, Button) are the real ones; the rest of the
// video chrome is stubbed to its contract, as in the overlay's other suites.

import { describe, it, expect, vi, afterEach, beforeEach } from 'vitest';
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import React from 'react';

vi.mock('../../hooks/useChat', () => ({
  useChat: () => ({ messages: [], send: () => {} }),
}));

type Tab = { id: string; content?: React.ReactNode };
const widgetHandlers: { onToggleMute?: () => void; onToggleCamera?: () => void } = {};
const widgetProps: { audioDisabledReason?: string; videoDisabledReason?: string; screenShareDisabledReason?: string } = {};

vi.mock('@connorhoehn/ui-components/video', async (importOriginal) => ({
  RosterPanel: (await importOriginal<Record<string, unknown>>()).RosterPanel,
  CallNoticePill: ({ show, message, actions, 'data-testid': testId }: { show: boolean; message?: React.ReactNode; actions?: React.ReactNode; 'data-testid'?: string }) =>
    (show ? <div data-testid={testId}>{message}{actions}</div> : null),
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
  // The widget: renders the stage, the People tab's body (so the roster and
  // its row menus are reachable) and keeps its mic/camera handlers to press.
  CallWidget: ({ layoutComponent, dataAttrs, sidePanelTabs, onToggleMute, onToggleCamera, audioDisabledReason, videoDisabledReason, screenShareDisabledReason }: {
    layoutComponent?: React.ReactNode;
    dataAttrs?: Record<string, string>;
    sidePanelTabs?: Tab[];
    onToggleMute?: () => void;
    onToggleCamera?: () => void;
    audioDisabledReason?: string;
    videoDisabledReason?: string;
    screenShareDisabledReason?: string;
  }) => {
    widgetHandlers.onToggleMute = onToggleMute;
    widgetHandlers.onToggleCamera = onToggleCamera;
    Object.assign(widgetProps, { audioDisabledReason, videoDisabledReason, screenShareDisabledReason });
    return React.createElement('div', dataAttrs, layoutComponent, sidePanelTabs?.find((t) => t.id === 'people')?.content);
  },
  HangoutLayout: () => React.createElement('div', { 'data-testid': 'hangout-layout' }),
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

const toast = vi.fn();

vi.mock('@connorhoehn/ui-components/shared', async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  useToastOptional: () => ({ toast }),
  Avatar: () => null,
  FloatingPanel: () => null,
  EmptyState: ({ title }: { title?: string }) => React.createElement('div', null, title ?? null),
  IconButton: () => null,
  InviteToCallDialog: () => null,
  InviteCandidateList: () => null,
}));

vi.mock('@connorhoehn/ui-components/social', async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  ChatPanel: () => null,
  QuoteBlock: () => null,
}));

vi.mock('../../hooks/useVideoCall', () => ({
  useVideoCall: () => ({
    callState: 'active',
    sessionId: 'sess-1',
    stageToken: 'tok',
    participantId: 'me-pid-1',
    userId: 'me',
    error: null,
    startCall: vi.fn(),
    endCall: vi.fn(),
  }),
}));

// The REC state hook opens lvs-client's StageDiscovery socket whenever the
// call has a session id (this suite needs one, for the host read). Stubbed as
// the sibling suites do, so no real WebSocket is opened to the fake SFU host.
vi.mock('../../hooks/useRecordingState', () => ({
  useRecordingState: () => ({ isRecording: false, recordingId: null, startedAt: null }),
}));

vi.mock('../../contexts/IdentityContext', () => ({
  useIdentityContext: () => ({ idToken: 'id-tok', displayName: 'Me', userId: 'me-cognito-sub' }),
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

const self = {
  memberId: 'me-pid-1', participantId: 'me-pid-1', displayName: 'Me', userId: 'me',
  sessionId: 'arn:test:channel/abc', isSelf: true, isOwner: true, streams: [], tracks: [],
  attributes: {}, publishRevoked: false, connectionQuality: 'excellent' as const,
};
const bob = {
  memberId: 'bob-m', participantId: 'bob-pid', displayName: 'Bob', userId: 'bob',
  sessionId: 'arn:test:channel/abc', isSelf: false, isOwner: true, streams: [], tracks: [],
  attributes: {}, publishRevoked: false, connectionQuality: 'excellent' as const,
};

function hookReturn(over: Record<string, unknown> = {}) {
  return {
    members: [self, bob],
    isJoined: true,
    isScreenSharing: false,
    isCameraEnabled: true,
    error: null,
    connectionState: 'connected',
    connectionQuality: 'excellent',
    mediaStalled: false,
    canPublish: true,
    publishRevoked: false,
    publishRevokedReason: null,
    startPublishing: vi.fn().mockResolvedValue(true),
    toggleMute: vi.fn(),
    toggleCamera: vi.fn(),
    enableCamera: vi.fn(),
    disableCamera: vi.fn(),
    setCameraEnabled: vi.fn(),
    startScreenShare: vi.fn(),
    stopScreenShare: vi.fn(),
    leave: vi.fn(),
    ...over,
  };
}

const overlay = () => <HangoutOverlay open onClose={vi.fn()} sendMessage={vi.fn()} onMessage={() => () => {}} />;

let fetchFn: ReturnType<typeof vi.fn>;
function routeFetch(host: { startedBy?: string; hostUserId?: string; refuse?: boolean }) {
  fetchFn = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    if (url.includes('/api/video/sessions/sess-1?lobbyName=')) {
      return new Response(JSON.stringify({ sessionId: 'sess-1', startedBy: host.startedBy, hostUserId: host.hostUserId }), { status: 200 });
    }
    if (url.endsWith('/participants/bob-pid/revoke-publish') && init?.method === 'POST') {
      if (host.refuse) return new Response('{}', { status: 403 });
      return new Response(JSON.stringify({
        sessionId: 'sess-1', participantId: 'bob-pid', userId: 'bob', role: 'subscriber', changed: true,
        publishPermission: { state: 'revoked', reason: null, by: 'svc', at: 'now' },
      }), { status: 200 });
    }
    return new Response('{}', { status: 404 });
  });
  vi.stubGlobal('fetch', fetchFn);
}

beforeEach(() => { routeFetch({ startedBy: 'someone-else' }); });

afterEach(() => {
  cleanup();
  mockUseLVSHangout.mockReset();
  toast.mockReset();
  vi.unstubAllGlobals();
});

describe('HangoutOverlay — a participant whose publishing was revoked', () => {
  it('is told, stays in the call, and the mic and camera stay off', () => {
    const hook = hookReturn({ publishRevoked: true, canPublish: false, publishRevokedReason: 'off topic' });
    mockUseLVSHangout.mockReturnValue(hook);
    render(overlay());
    expect(screen.getByTestId('call-publish-revoked-notice').textContent).toBe('The host made you view-only: off topic. You can still watch and listen.');
    expect(screen.getByTestId('hangout-overlay')).toBeInTheDocument();
    act(() => { widgetHandlers.onToggleMute?.(); widgetHandlers.onToggleCamera?.(); });
    expect(hook.toggleMute).not.toHaveBeenCalledWith(false);
    expect(hook.setCameraEnabled).not.toHaveBeenCalled();
    expect(hook.leave).not.toHaveBeenCalled();
    expect(toast).toHaveBeenCalledWith(expect.stringMatching(/You can still watch and listen/), { type: 'warning' });
    // The widget's mic, camera and share say why they are off.
    expect(widgetProps).toEqual({
      audioDisabledReason: 'The host made you view-only',
      videoDisabledReason: 'The host made you view-only',
      screenShareDisabledReason: 'The host made you view-only',
    });
    // Your own People row says it too.
    expect(within(screen.getByRole('complementary', { name: 'Call participants' })).getByText('View only')).toBeInTheDocument();
  });

  it('after a grant is offered the start button, and nothing starts until it is pressed', async () => {
    const revoked = hookReturn({ publishRevoked: true, canPublish: false });
    mockUseLVSHangout.mockReturnValue(revoked);
    const { rerender } = render(overlay());
    const granted = hookReturn();
    mockUseLVSHangout.mockReturnValue(granted);
    rerender(overlay());
    expect(screen.queryByTestId('call-publish-revoked-notice')).not.toBeInTheDocument();
    expect(screen.getByTestId('call-publish-granted-notice')).toBeInTheDocument();
    expect(granted.startPublishing).not.toHaveBeenCalled();
    expect(toast).toHaveBeenCalledWith(
      'The host let you turn your camera and mic back on',
      expect.objectContaining({ actionLabel: 'Turn on camera and mic' }),
    );

    await act(async () => { fireEvent.click(screen.getByTestId('call-publish-start')); });
    expect(granted.startPublishing).toHaveBeenCalledTimes(1);
    await waitFor(() => expect(screen.queryByTestId('call-publish-granted-notice')).not.toBeInTheDocument());
  });

  it('after a grant the mic button starts publishing rather than toggling a mic that is not there', async () => {
    mockUseLVSHangout.mockReturnValue(hookReturn({ publishRevoked: true, canPublish: false }));
    const { rerender } = render(overlay());
    const granted = hookReturn();
    mockUseLVSHangout.mockReturnValue(granted);
    rerender(overlay());
    await act(async () => { widgetHandlers.onToggleMute?.(); });
    expect(granted.startPublishing).toHaveBeenCalledTimes(1);
    expect(granted.toggleMute).not.toHaveBeenCalled();
  });

  it('a refused publish after a grant is shown, not swallowed', async () => {
    mockUseLVSHangout.mockReturnValue(hookReturn({ publishRevoked: true, canPublish: false }));
    const { rerender } = render(overlay());
    const granted = hookReturn({ startPublishing: vi.fn().mockRejectedValue(new Error('Your role in this call is fixed; only the host can change it')) });
    mockUseLVSHangout.mockReturnValue(granted);
    rerender(overlay());
    await act(async () => { fireEvent.click(screen.getByTestId('call-publish-start')); });
    expect(toast).toHaveBeenCalledWith('Your role in this call is fixed; only the host can change it', { type: 'error' });
    expect(screen.getByTestId('call-publish-granted-notice')).toBeInTheDocument();
  });

  it('a healthy call shows none of it', () => {
    mockUseLVSHangout.mockReturnValue(hookReturn());
    render(overlay());
    expect(screen.queryByTestId('call-publish-revoked-notice')).not.toBeInTheDocument();
    expect(screen.queryByTestId('call-publish-granted-notice')).not.toBeInTheDocument();
    expect(toast).not.toHaveBeenCalled();
  });
});

describe('HangoutOverlay — the host’s publish control', () => {
  const bobMenu = () => screen.findByRole('button', { name: 'Publishing for Bob' });

  it('the host makes a participant view only from their row, after confirming, through platform-api', async () => {
    routeFetch({ startedBy: 'me' });
    mockUseLVSHangout.mockReturnValue(hookReturn());
    render(overlay());
    // No action on your own row.
    await bobMenu();
    expect(screen.queryByRole('button', { name: 'Publishing for Me' })).not.toBeInTheDocument();
    fireEvent.click(await bobMenu());
    fireEvent.click(await screen.findByRole('menuitem', { name: /Make view only/ }));
    const dialog = await screen.findByRole('dialog', { name: 'Make Bob view only?' });
    fireEvent.click(within(dialog).getByRole('button', { name: 'Make view only' }));
    await waitFor(() => expect(fetchFn.mock.calls.some(([u]) => String(u).endsWith('/participants/bob-pid/revoke-publish'))).toBe(true));
    const [, init] = fetchFn.mock.calls.find(([u]) => String(u).endsWith('/revoke-publish'))!;
    expect(JSON.parse(String((init as RequestInit).body))).toEqual({ lobbyName: 'global-hangout' });
    await waitFor(() => expect(toast).toHaveBeenCalledWith('Bob is now view-only', { type: 'success' }));
    // Bob's row now reads View only, and its action is the way back.
    expect(within(screen.getByRole('complementary', { name: 'Call participants' })).getByText('View only')).toBeInTheDocument();
    fireEvent.click(await bobMenu());
    expect(await screen.findByRole('menuitem', { name: /Allow to publish/ })).toBeInTheDocument();
  });

  it('cancelling the confirm changes nothing', async () => {
    routeFetch({ startedBy: 'me' });
    mockUseLVSHangout.mockReturnValue(hookReturn());
    render(overlay());
    fireEvent.click(await bobMenu());
    fireEvent.click(await screen.findByRole('menuitem', { name: /Make view only/ }));
    const dialog = await screen.findByRole('dialog', { name: 'Make Bob view only?' });
    fireEvent.click(within(dialog).getByRole('button', { name: 'Cancel' }));
    expect(fetchFn.mock.calls.some(([u]) => String(u).endsWith('/revoke-publish'))).toBe(false);
    expect(within(screen.getByRole('complementary', { name: 'Call participants' })).queryByText('View only')).not.toBeInTheDocument();
  });

  it('a 403 (not the host) is shown and the row action goes away', async () => {
    routeFetch({ startedBy: 'me', refuse: true });
    mockUseLVSHangout.mockReturnValue(hookReturn());
    render(overlay());
    fireEvent.click(await bobMenu());
    fireEvent.click(await screen.findByRole('menuitem', { name: /Make view only/ }));
    fireEvent.click(within(await screen.findByRole('dialog')).getByRole('button', { name: 'Make view only' }));
    await waitFor(() => expect(toast).toHaveBeenCalledWith('Only the host can change who may publish', { type: 'error' }));
    await waitFor(() => expect(screen.queryByRole('button', { name: 'Publishing for Bob' })).not.toBeInTheDocument());
  });

  it('a participant LVS reports view-only reads View only and offers Allow to publish', async () => {
    routeFetch({ startedBy: 'me' });
    mockUseLVSHangout.mockReturnValue(hookReturn({ members: [self, { ...bob, publishRevoked: true }] }));
    render(overlay());
    expect(within(screen.getByRole('complementary', { name: 'Call participants' })).getByText('View only')).toBeInTheDocument();
    fireEvent.click(await bobMenu());
    expect(await screen.findByRole('menuitem', { name: /Allow to publish/ })).toBeInTheDocument();
  });

  it('the document-review host wins over whoever started the session', async () => {
    routeFetch({ startedBy: 'me', hostUserId: 'carol' });
    mockUseLVSHangout.mockReturnValue(hookReturn());
    render(overlay());
    await waitFor(() => expect(fetchFn).toHaveBeenCalled());
    // Let the session read settle (fetch, then json, then the state update).
    await act(async () => { await new Promise((r) => setTimeout(r, 20)); });
    expect(screen.queryByRole('button', { name: 'Publishing for Bob' })).not.toBeInTheDocument();
  });

  it('anyone else gets no row action', async () => {
    routeFetch({ startedBy: 'someone-else' });
    mockUseLVSHangout.mockReturnValue(hookReturn());
    render(overlay());
    await waitFor(() => expect(fetchFn).toHaveBeenCalled());
    // Let the session read settle (fetch, then json, then the state update).
    await act(async () => { await new Promise((r) => setTimeout(r, 20)); });
    expect(screen.queryByRole('button', { name: 'Publishing for Bob' })).not.toBeInTheDocument();
  });
});
