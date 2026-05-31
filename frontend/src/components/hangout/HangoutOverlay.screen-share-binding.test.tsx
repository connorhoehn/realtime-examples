// frontend/src/components/hangout/HangoutOverlay.screen-share-binding.test.tsx
//
// Regression coverage for hub#1240: spotlight must light up when the
// SFU broadcasts a `${basePid}:screen` participant, EVEN IF the peer's
// app-level `call.participant-state` envelope (with screenSharing:true)
// has not arrived yet. Before the fix, `remoteScreenSharerId` consulted
// `remoteParticipantState[pid].screenSharing` — eventually-consistent
// over the gateway WS — and the spotlight stayed on the camera tile
// after a peer's WS reconnected mid-share. After the fix, the resolution
// is purely off the `:screen`-suffixed pid coming from WHEP.

import { describe, it, expect, vi, afterEach } from 'vitest';
import { cleanup, render, screen } from '@testing-library/react';
import React from 'react';

let lastSpotlight: React.ReactNode = null;

vi.mock('@connorhoehn/ui-components/video', () => ({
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
}));

vi.mock('@connorhoehn/ui-components', () => ({
  Avatar: () => null,
  EmptyState: ({ title }: { title?: string }) => React.createElement('div', null, title ?? null),
  IconButton: () => null,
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

vi.mock('@connorhoehn/realtime-modules/client/video', async () => {
  const actual = await vi.importActual<Record<string, unknown>>(
    '@connorhoehn/realtime-modules/client/video',
  );
  return {
    ...actual,
    decodeArn: () => 'arn:test:channel/abc',
    useLVSHangout: (opts: unknown) => mockUseLVSHangout(opts),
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

function lateBindingHookReturn() {
  const remoteCamera = {
    participantId: 'whip-peer-pid',
    displayName: 'Peer',
    userId: 'peer-user',
    isLocal: false,
    streams: [fakeStream('peer-cam')],
    hasAudio: true,
    hasVideo: true,
    subscriberMs: 5000,
  };
  const remoteScreen = {
    participantId: 'whip-peer-pid:screen',
    displayName: 'Peer (screen)',
    userId: 'peer-user',
    isLocal: false,
    streams: [fakeStream('peer-screen')],
    hasAudio: false,
    hasVideo: true,
    subscriberMs: 5000,
  };
  return {
    participants: [
      {
        participantId: 'me-pid-1',
        displayName: 'Me',
        userId: 'me',
        isLocal: true,
        streams: [],
        hasAudio: true,
        hasVideo: false,
      },
      remoteCamera,
      remoteScreen,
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

  it('lights the spotlight from the :screen pid alone (no participant-state envelope received)', () => {
    mockUseLVSHangout.mockReturnValue(lateBindingHookReturn());
    renderOverlay();

    // The peer's `call.participant-state` envelope NEVER arrived in this
    // test (sendMessage/onMessage are no-ops). Before hub#1240, the
    // spotlight would be empty because `remoteParticipantState` has no
    // entry with `screenSharing:true`. After the fix, the resolution
    // walks `screenOnlyParticipants` (the WHEP-derived :screen-suffixed
    // pid) and selects the screen track.
    expect(screen.getByTestId('hangout-spotlight')).toBeInTheDocument();
    const video = screen.getByTestId('spotlight-video');
    expect(video.getAttribute('data-stream-id')).toBe('peer-screen');
  });

  it('leaves the spotlight empty when there is no :screen producer', () => {
    const noScreen = lateBindingHookReturn();
    // Drop the screen producer — only camera remains.
    noScreen.participants = noScreen.participants.filter(
      p => !p.participantId.endsWith(':screen'),
    );
    mockUseLVSHangout.mockReturnValue(noScreen);
    renderOverlay();

    expect(screen.queryByTestId('hangout-spotlight')).not.toBeInTheDocument();
  });
});
