// frontend/src/components/hangout/HangoutOverlay.publish-control.test.tsx
//
// Who may publish in a hangout, end to end inside the overlay:
//
//   - the revoked participant is told, cannot turn the mic or camera back on,
//     and stays in the call;
//   - after a grant they are offered "Turn on camera and mic", and nothing
//     starts until they press it;
//   - the host (platform-api's `hostOf`, read from the session record) gets a
//     "Who can publish" menu in the People tab, confirms, and the revoke goes
//     to platform-api's participant route; anyone else gets no menu.
//
// Library composites that carry the behaviour under test (DropdownMenu,
// ConfirmDialog, Button) are the real ones; the video chrome is stubbed to
// its contract, as in the overlay's other suites.

import { describe, it, expect, vi, afterEach, beforeEach } from 'vitest';
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import React from 'react';

vi.mock('../../hooks/useChat', () => ({
  useChat: () => ({ messages: [], send: () => {} }),
}));

type Tab = { id: string; content?: React.ReactNode };
const widgetHandlers: { onToggleMute?: () => void; onToggleCamera?: () => void } = {};

vi.mock('@connorhoehn/ui-components/video', () => ({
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
  // its footer are reachable) and keeps its mic/camera handlers to press.
  CallWidget: ({ layoutComponent, dataAttrs, sidePanelTabs, onToggleMute, onToggleCamera }: {
    layoutComponent?: React.ReactNode;
    dataAttrs?: Record<string, string>;
    sidePanelTabs?: Tab[];
    onToggleMute?: () => void;
    onToggleCamera?: () => void;
  }) => {
    widgetHandlers.onToggleMute = onToggleMute;
    widgetHandlers.onToggleCamera = onToggleCamera;
    return React.createElement('div', dataAttrs, layoutComponent, sidePanelTabs?.find((t) => t.id === 'people')?.content);
  },
  HangoutLayout: () => React.createElement('div', { 'data-testid': 'hangout-layout' }),
  RosterPanel: ({ footer }: { footer?: React.ReactNode }) => <div data-testid="roster">{footer}</div>,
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
function routeFetch(host: { startedBy?: string; hostUserId?: string }) {
  fetchFn = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    if (url.includes('/api/video/sessions/sess-1?lobbyName=')) {
      return new Response(JSON.stringify({ sessionId: 'sess-1', ...host }), { status: 200 });
    }
    if (url.endsWith('/participants/bob-pid/revoke-publish') && init?.method === 'POST') {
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
    expect(screen.getByTestId('call-publish-revoked-notice').textContent).toMatch(/turned off your camera and microphone \(off topic\)/);
    expect(screen.getByTestId('hangout-overlay')).toBeInTheDocument();
    act(() => { widgetHandlers.onToggleMute?.(); widgetHandlers.onToggleCamera?.(); });
    expect(hook.toggleMute).not.toHaveBeenCalledWith(false);
    expect(hook.setCameraEnabled).not.toHaveBeenCalled();
    expect(hook.leave).not.toHaveBeenCalled();
    expect(toast).toHaveBeenCalledWith(expect.stringMatching(/You can still watch and listen/), { type: 'warning' });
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
  it('the host revokes a participant after confirming, through platform-api', async () => {
    routeFetch({ startedBy: 'me' });
    mockUseLVSHangout.mockReturnValue(hookReturn());
    render(overlay());
    const trigger = await screen.findByTestId('call-publish-menu-trigger');
    fireEvent.click(trigger);
    const row = await screen.findByTestId('call-publish-row-bob-pid');
    expect(row.textContent).toMatch(/Bob/);
    expect(row.textContent).toMatch(/Can publish/);
    fireEvent.click(row);
    fireEvent.click(await screen.findByRole('button', { name: 'Make view-only' }));
    await waitFor(() => expect(fetchFn.mock.calls.some(([u]) => String(u).endsWith('/participants/bob-pid/revoke-publish'))).toBe(true));
    const [, init] = fetchFn.mock.calls.find(([u]) => String(u).endsWith('/revoke-publish'))!;
    expect(JSON.parse(String((init as RequestInit).body))).toEqual({ lobbyName: 'global-hangout' });
    await waitFor(() => expect(toast).toHaveBeenCalledWith('Bob is now view-only', { type: 'success' }));
    fireEvent.click(screen.getByTestId('call-publish-menu-trigger'));
    expect((await screen.findByTestId('call-publish-row-bob-pid')).textContent).toMatch(/View only/);
  });

  it('the document-review host wins over whoever started the session', async () => {
    routeFetch({ startedBy: 'me', hostUserId: 'carol' });
    mockUseLVSHangout.mockReturnValue(hookReturn());
    render(overlay());
    await waitFor(() => expect(fetchFn).toHaveBeenCalled());
    // Let the session read settle (fetch, then json, then the state update).
    await act(async () => { await new Promise((r) => setTimeout(r, 20)); });
    expect(screen.queryByTestId('call-publish-menu-trigger')).not.toBeInTheDocument();
  });

  it('anyone else gets no control', async () => {
    routeFetch({ startedBy: 'someone-else' });
    mockUseLVSHangout.mockReturnValue(hookReturn());
    render(overlay());
    await waitFor(() => expect(fetchFn).toHaveBeenCalled());
    // Let the session read settle (fetch, then json, then the state update).
    await act(async () => { await new Promise((r) => setTimeout(r, 20)); });
    expect(screen.queryByTestId('call-publish-menu-trigger')).not.toBeInTheDocument();
  });
});
