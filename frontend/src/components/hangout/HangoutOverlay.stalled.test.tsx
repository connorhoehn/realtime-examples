// frontend/src/components/hangout/HangoutOverlay.stalled.test.tsx
//
// The visible end of the "your media stopped" chain.
//
// The failure being covered: a broadcaster's packets stop leaving the
// machine while the stage WS stays up, WHIP stays negotiated and `isJoined`
// stays true. Nothing above the media layer notices, so the overlay kept
// telling the user they were live — the single worst thing this surface can
// do, because they carry on talking to an audience receiving nothing.
//
// The chain: lvs-client's ConnectionQualityMonitor decides `stalled` from
// whether the outbound packet counters ADVANCE between polls (no rate can
// answer that — when packets stop, loss/jitter/rtt freeze at their last
// healthy values), LvsClient emits it for the local participant, lvs-react's
// useLVSHangout turns it into `mediaStalled`, and this component is where a
// person finally sees it.
//
// Both directions are asserted, plus the negative control: a healthy call
// must never show the banner, or the warning is worthless.

import { describe, it, expect, vi, afterEach } from 'vitest';
import { cleanup, render, screen } from '@testing-library/react';
import React from 'react';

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
  HangoutLayout: () => React.createElement('div', { 'data-testid': 'hangout-layout' }),
  RosterPanel: () => null,
  useActiveSpeaker: () => ({ activeSpeakerId: null }),
  useMuteWhileTalking: () => false,
  StreamVideo: () => null,
  RemoteTileSlot: () => null,
  CallingStatusPill: () => null,
  ReconnectingBanner: ({ show }: { show: boolean }) =>
    (show ? React.createElement('div', { 'data-testid': 'hangout-reconnecting-banner' }) : null),
  MuteWhileTalkingToast: () => null,
  // The REC chip (uic 2.234.0): HangoutOverlay renders it from this module in
  // both chromes. Stubbed to its contract — present iff armed or active — so
  // the pill-gating assertions below keep testing the overlay, not the chip.
  RecordingChip: ({ armed, active, 'data-testid': testId }: { armed: boolean; active: boolean; 'data-testid'?: string }) =>
    (armed || active ? <div data-testid={testId ?? 'recording-chip'} data-active={active ? 'true' : 'false'} /> : null),
  ReactionOverlay: () => null,
  ReactionPickerButton: () => null,
}));

// Banner/Button are NOT stubbed to null here — the banner's own text and its
// Rejoin affordance are the thing under test.
vi.mock('@connorhoehn/ui-components', () => ({
  InviteToCallDialog: () => null,
  InviteCandidateList: () => null,
}));

vi.mock('@connorhoehn/ui-components/shared', async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  useToastOptional: () => null,
  Avatar: () => null,
  FloatingPanel: () => null,
  EmptyState: ({ title }: { title?: string }) => React.createElement('div', null, title ?? null),
  IconButton: () => null,
  Banner: ({
    title, children, 'data-testid': testId,
  }: { title?: string; children?: React.ReactNode; 'data-testid'?: string }) =>
    React.createElement('div', { 'data-testid': testId, role: 'status' }, title, children),
  Button: ({
    children, onClick, 'data-testid': testId,
  }: { children?: React.ReactNode; onClick?: () => void; 'data-testid'?: string }) =>
    React.createElement('button', { 'data-testid': testId, onClick }, children),
}));

vi.mock('@connorhoehn/ui-components/social', async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  ChatPanel: () => null,
  QuoteBlock: () => null,
}));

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

function hookReturn({
  connectionQuality = 'excellent',
  connectionState = 'connected',
}: {
  connectionQuality?: string;
  connectionState?: 'connected' | 'reconnecting' | 'failed';
} = {}) {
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
    ],
    // The whole point: signalling is joined in EVERY case below, including
    // the stalled one. isJoined cannot tell these apart.
    isJoined: true,
    isScreenSharing: false,
    isCameraEnabled: false,
    error: null,
    connectionState,
    connectionQuality,
    mediaStalled: connectionQuality === 'stalled',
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
  return render(
    <HangoutOverlay
      open
      onClose={vi.fn()}
      sendMessage={vi.fn()}
      onMessage={() => () => {}}
    />,
  );
}

describe('HangoutOverlay — media-stalled banner', () => {
  afterEach(() => {
    cleanup();
    mockUseLVSHangout.mockReset();
  });

  it('tells the broadcaster when their own media has stopped', () => {
    mockUseLVSHangout.mockReturnValue(hookReturn({ connectionQuality: 'stalled' }));
    renderOverlay();
    const banner = screen.getByTestId('hangout-stalled-banner');
    expect(banner.textContent).toMatch(/see or hear you/i);
    // A warning with no way out is only half a warning.
    expect(screen.getByTestId('hangout-stalled-rejoin')).toBeInTheDocument();
  });

  it('says nothing on a healthy call', () => {
    // Negative control. Without it the "fix" could be an always-on banner,
    // which would pass the test above and be worse than no banner at all.
    mockUseLVSHangout.mockReturnValue(hookReturn({ connectionQuality: 'excellent' }));
    renderOverlay();
    expect(screen.queryByTestId('hangout-stalled-banner')).not.toBeInTheDocument();
  });

  it('clears as soon as media resumes', () => {
    mockUseLVSHangout.mockReturnValue(hookReturn({ connectionQuality: 'stalled' }));
    const { rerender } = renderOverlay();
    expect(screen.getByTestId('hangout-stalled-banner')).toBeInTheDocument();

    mockUseLVSHangout.mockReturnValue(hookReturn({ connectionQuality: 'good' }));
    rerender(
      <HangoutOverlay
        open
        onClose={vi.fn()}
        sendMessage={vi.fn()}
        onMessage={() => () => {}}
      />,
    );
    expect(screen.queryByTestId('hangout-stalled-banner')).not.toBeInTheDocument();
  });

  it('does not stack on the reconnecting banner', () => {
    // 'reconnecting' means the transport is being repaired and already owns a
    // banner; a stall is a live session whose media quietly stopped. Two
    // banners saying different things in the same corner is not a UX.
    mockUseLVSHangout.mockReturnValue(
      hookReturn({ connectionQuality: 'stalled', connectionState: 'reconnecting' }),
    );
    renderOverlay();
    expect(screen.getByTestId('hangout-reconnecting-banner')).toBeInTheDocument();
    expect(screen.queryByTestId('hangout-stalled-banner')).not.toBeInTheDocument();
  });

  it('an older lvs-react without the field is simply never stalled', () => {
    // The app pins lvs-react by path; a build predating `mediaStalled`
    // must degrade to the previous behaviour, not crash or warn falsely.
    const legacy = hookReturn({ connectionQuality: 'excellent' }) as Record<string, unknown>;
    delete legacy.mediaStalled;
    delete legacy.connectionQuality;
    mockUseLVSHangout.mockReturnValue(legacy);
    renderOverlay();
    expect(screen.queryByTestId('hangout-stalled-banner')).not.toBeInTheDocument();
  });
});
