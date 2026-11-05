// frontend/src/components/hangout/HangoutOverlay.screen-share-binding.test.tsx
//
// Regression coverage for hub#1240: spotlight must light up purely from
// the transport-level signal — in the v0.3.0 SessionMember world that's
// `member.screenStream` being populated by lvs-react (precomputed from
// SessionTrack[kind='screen']). No app-level `call.participant-state`
// envelope is required. Pre-b972d05 this was the `${basePid}:screen`
// participant; the new authoritative shape collapses screen onto the
// same SessionMember as camera/audio and surfaces it via screenStream.

import { describe, it, expect, vi, afterEach } from 'vitest';
import { cleanup, render, screen } from '@testing-library/react';
import React from 'react';

let lastSpotlight: React.ReactNode = null;

// In-call chat rides the app useChat adapter -> library GatewayContext,
// which these focused tests don't mount. Stub the adapter.
vi.mock('../../hooks/useChat', () => ({
  useChat: () => ({ messages: [], send: () => {} }),
}));

vi.mock('@connorhoehn/ui-components/video', () => ({
  // The one-line call notices (failed / stalled): stubbed to their contract —
  // shown iff `show`, with message and actions reachable under the testid.
  CallNoticePill: ({ show, message, actions, 'data-testid': testId }: { show: boolean; message?: React.ReactNode; actions?: React.ReactNode; 'data-testid'?: string }) =>
    (show ? <div data-testid={testId}>{message}{actions}</div> : null),
  // Card-scale sibling of the pill (uic 2.294.0), used for the terminal
  // 'failed' state. Listed because a partial mock that omits it renders
  // <undefined/>; stubbed faithfully so presence/absence assertions still mean
  // something.
  CallInterruptedNotice: ({ show, title, description, actions, 'data-testid': testId }: { show: boolean; title?: React.ReactNode; description?: React.ReactNode; actions?: React.ReactNode; 'data-testid'?: string }) =>
    (show ? <div data-testid={testId}>{title}{description}{actions}</div> : null),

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
  CallWidget: ({ layoutComponent, dataAttrs }: { layoutComponent?: React.ReactNode; dataAttrs?: Record<string, string> }) =>
    React.createElement('div', dataAttrs, layoutComponent),
  HangoutLayout: ({ spotlightContent }: { spotlightContent?: React.ReactNode }) => {
    lastSpotlight = spotlightContent ?? null;
    return React.createElement(
      'div',
      { 'data-testid': 'hangout-layout' },
      spotlightContent
        ? React.createElement('div', { 'data-testid': 'hangout-spotlight' }, spotlightContent)
        : null,
    );
  },
  RosterPanel: () => null,
  useActiveSpeaker: () => ({ activeSpeakerId: null }),
  useMuteWhileTalking: () => false,
  StreamVideo: ({ stream }: { stream?: MediaStream }) =>
    React.createElement('video', {
      'data-testid': 'spotlight-video',
      'data-stream-id': (stream as MediaStream | undefined)?.id ?? '',
    }),
  AutoplayGate: ({ stream }: { stream?: MediaStream }) =>
    React.createElement('video', {
      'data-testid': 'spotlight-video',
      'data-stream-id': (stream as MediaStream | undefined)?.id ?? '',
    }),
  RemoteTileSlot: () => null,
  CallingStatusPill: () => null,
  ReconnectingBanner: () => null,
  MuteWhileTalkingToast: () => null,
  // The REC chip (uic 2.234.0): HangoutOverlay renders it from this module in
  // both chromes. Stubbed to its contract — present iff armed or active — so
  // the pill-gating assertions below keep testing the overlay, not the chip.
  RecordingChip: ({ armed, active, 'data-testid': testId }: { armed: boolean; active: boolean; 'data-testid'?: string }) =>
    (armed || active ? <div data-testid={testId ?? 'recording-chip'} data-active={active ? 'true' : 'false'} /> : null),
  // Reactions chrome (2026-08-25): HangoutOverlay renders these from the
  // same module, so a partial mock must list them or the render throws.
  ReactionOverlay: () => null,
  ReactionPickerButton: () => null,
}));

vi.mock('@connorhoehn/ui-components', () => ({
  // Mid-call invite surface (2026-08-23). Stubbed: these tests assert
  // overlay phase/banner behaviour, not the picker.
  InviteToCallDialog: () => null,
  InviteCandidateList: () => null,
}));

vi.mock('@connorhoehn/ui-components/shared', async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  // Banner/Button (pre-existing in HangoutOverlay's chrome): rendered as plain
  // elements so their testids and clicks stay reachable.
  Banner: ({ children, 'data-testid': testId }: { children?: React.ReactNode; 'data-testid'?: string }) =>
    <div data-testid={testId}>{children}</div>,
  Button: ({ children, onClick, 'data-testid': testId }: { children?: React.ReactNode; onClick?: () => void; 'data-testid'?: string }) =>
    <button type="button" onClick={onClick} data-testid={testId}>{children}</button>,
  useToastOptional: () => null,
  Avatar: () => null,
  FloatingPanel: () => null,
  IconButton: () => null,
  EmptyState: ({ title }: { title?: string }) => React.createElement('div', null, title ?? null),
}));

vi.mock('@connorhoehn/ui-components/social', async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  ChatPanel: () => null,
  QuoteBlock: () => null,
}));

const mockUseLVSHangout = vi.fn();

vi.mock('../../hooks/useVideoCall', () => ({
  useVideoCall: () => ({
    callState: 'active',
    stageToken: 'tok',
    participantId: 'me-pid-1',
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

vi.mock('@connorhoehn/lvs-react', async () => {
  const actual = await vi.importActual<Record<string, unknown>>(
    '@connorhoehn/lvs-react',
  );
  return {
    ...actual,
    decodeArn: () => 'arn:test:channel/abc',
    // Mock the session-sharing surface directly: provider passthrough +
    // useLVSHangoutShared returns the mock session (the real provider imports
    // useLVSHangout from its own module path, bypassing a barrel override).
    LVSHangoutSessionProvider: ({ children }: { children?: React.ReactNode }) => children,
    useLVSHangoutShared: () => mockUseLVSHangout(),
  };
});

import { HangoutOverlay } from './HangoutOverlay';

function fakeStream(id: string): MediaStream {
  // Minimal MediaStream stand-in. jsdom doesn't provide MediaStream, so
  // construct a duck-typed object that satisfies the consumer's reads
  // (id + getTracks/getVideoTracks).
  return {
    id,
    active: true,
    getTracks: () => [],
    getVideoTracks: () => [],
    getAudioTracks: () => [],
    addEventListener: () => {},
    removeEventListener: () => {},
  } as unknown as MediaStream;
}

function fakeTrack(kind: 'audio' | 'video' | 'screen'): unknown {
  // Minimal MediaStreamTrack stand-in. The render path never invokes
  // anything on it — we just need `kind` to be readable by the
  // SessionTrack filter.
  return { kind, muted: false } as unknown;
}

function lateBindingHookReturn() {
  // Single remote SessionMember carrying both camera + screen. In the
  // v0.3.0 shape, lvs-react groups by member and precomputes
  // screenStream — the legacy `:screen` suffix participant routing is
  // gone. The screen track shows up as SessionTrack[kind='screen'] on
  // the same member as the camera; screenStream is the corresponding
  // MediaStream the consumer renders.
  const remotePeer = {
    memberId: 'whip-peer-pid',
    participantId: 'whip-peer-pid',
    displayName: 'Peer',
    userId: 'peer-user',
    sessionId: 'arn:test:channel/abc',
    isSelf: false,
    isOwner: true,
    streams: [fakeStream('peer-cam')],
    screenStream: fakeStream('peer-screen'),
    tracks: [
      { trackId: 't-audio', kind: 'audio' as const, memberId: 'whip-peer-pid', mediaStreamTrack: fakeTrack('audio') as MediaStreamTrack, muted: false },
      { trackId: 't-video', kind: 'video' as const, memberId: 'whip-peer-pid', mediaStreamTrack: fakeTrack('video') as MediaStreamTrack, muted: false },
      { trackId: 't-screen', kind: 'screen' as const, memberId: 'whip-peer-pid', mediaStreamTrack: fakeTrack('screen') as MediaStreamTrack, muted: false },
    ],
    connectionQuality: 'excellent' as const,
  };
  return {
    members: [
      {
        memberId: 'me-pid-1',
        participantId: 'me-pid-1',
        displayName: 'Me',
        userId: 'me',
        sessionId: 'arn:test:channel/abc',
        isSelf: true,
        isOwner: true,
        streams: [],
        tracks: [],
        connectionQuality: 'excellent' as const,
      },
      remotePeer,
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

function renderOverlay() {
  // Always render a participant-state listener that NEVER fires — the
  // whole point is to prove the spotlight resolves WITHOUT the peer's
  // app-level state envelope arriving.
  return render(
    <HangoutOverlay
      open
      onClose={vi.fn()}
      sendMessage={vi.fn()}
      onMessage={() => () => {}}
    />,
  );
}

describe('HangoutOverlay — screen-share spotlight (transport-truth binding)', () => {
  afterEach(() => {
    cleanup();
    mockUseLVSHangout.mockReset();
    lastSpotlight = null;
  });

  it('lights the spotlight from member.screenStream alone (no app-level envelope received)', () => {
    mockUseLVSHangout.mockReturnValue(lateBindingHookReturn());
    renderOverlay();

    // sendMessage/onMessage are no-ops here — there's no app-signal
    // envelope feeding the render. Before b972d05, the spotlight
    // consulted a FE-tracked `remoteParticipantState[pid].screenSharing`
    // map fed off `call.participant-state` broadcasts. Now the
    // resolution reads directly off `member.screenStream`, which
    // lvs-react v0.3.0 precomputes from SessionTrack[kind='screen'].
    expect(screen.getByTestId('hangout-spotlight')).toBeInTheDocument();
    const video = screen.getByTestId('spotlight-video');
    expect(video.getAttribute('data-stream-id')).toBe('peer-screen');
  });

  it('leaves the spotlight empty when no member has a screenStream', () => {
    const noScreen = lateBindingHookReturn();
    // Drop screenStream + the screen track from the remote peer — only
    // camera/audio remain. The screen-sharer search returns null.
    const peer = noScreen.members[1] as { screenStream?: MediaStream; tracks: { kind: string }[] };
    delete peer.screenStream;
    peer.tracks = peer.tracks.filter(t => t.kind !== 'screen');
    mockUseLVSHangout.mockReturnValue(noScreen);
    renderOverlay();

    expect(screen.queryByTestId('hangout-spotlight')).not.toBeInTheDocument();
  });
});
