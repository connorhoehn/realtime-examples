// frontend/src/components/hangout/HangoutOverlay.failed.test.tsx
//
// Coverage for hub#1239: when useLVSHangout reports
// `connectionState === 'failed'` (publisher retry budget exhausted),
// HangoutOverlay must render a persistent "Call disconnected" Banner
// with Rejoin + Leave actions. Before this, the call sat silently
// (ReconnectingBanner unmounts on 'failed', no replacement) and the
// user had no way to recover.

import { describe, it, expect, vi, afterEach } from 'vitest';
import { cleanup, render, screen, fireEvent } from '@testing-library/react';
import React from 'react';

const onEndOuter = vi.fn();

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

  // The card-scale notice (uic 2.294.0) that replaced the pill for the
  // terminal 'failed' state. Stubbed to its contract — shown iff `show`, with
  // the title, the cause line and the actions under the testid — so the copy
  // assertions below test what HangoutOverlay passes, not what the stub
  // hardcodes. A partial mock that omitted it would render <undefined/>.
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
    show ? React.createElement('div', { 'data-testid': 'hangout-reconnecting-banner' }) : null,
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

// Lightweight ui-components stubs — match the same pattern as the
// sibling tests in this directory. Real package isn't importable in
// jsdom because pipelineAudit chunk pulls a @schemas/* asset that
// vite can't resolve at test-time. The Banner/Button stubs preserve
// the test-relevant surface: variant + title for Banner, onClick +
// children + data-testid passthrough for Button.
vi.mock('@connorhoehn/ui-components', () => ({
  // Mid-call invite surface (2026-08-23). Stubbed: these tests assert
  // overlay phase/banner behaviour, not the picker.
  InviteToCallDialog: () => null,
  InviteCandidateList: () => null,
}));

vi.mock('@connorhoehn/ui-components/shared', async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  useToastOptional: () => null,
  Avatar: () => null,
  FloatingPanel: () => null,
  IconButton: () => null,
  EmptyState: ({ title }: { title?: string }) => React.createElement('div', null, title ?? null),
  Banner: ({
    variant,
    title,
    children,
    'data-testid': testId,
  }: {
    variant?: string;
    title?: string;
    children?: React.ReactNode;
    'data-testid'?: string;
  }) =>
    React.createElement(
      'div',
      { 'data-testid': testId, 'data-variant': variant, role: 'alert' },
      title ? React.createElement('strong', null, title) : null,
      children,
    ),
  Button: ({
    children,
    onClick,
    variant,
    size,
    'data-testid': testId,
  }: {
    children?: React.ReactNode;
    onClick?: () => void;
    variant?: string;
    size?: string;
    'data-testid'?: string;
  }) =>
    React.createElement(
      'button',
      { onClick, 'data-testid': testId, 'data-variant': variant, 'data-size': size },
      children,
    ),
}));

vi.mock('@connorhoehn/ui-components/social', async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  ChatPanel: () => null,
  QuoteBlock: () => null,
}));

const mockUseLVSHangout = vi.fn();
const endCallMock = vi.fn();

vi.mock('../../hooks/useVideoCall', () => ({
  useVideoCall: () => ({
    callState: 'active',
    stageToken: 'tok',
    participantId: 'me-pid-1',
    userId: 'me',
    error: null,
    startCall: vi.fn(),
    endCall: endCallMock,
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
    // Mock the session-sharing surface directly: the provider is a passthrough
    // and useLVSHangoutShared returns the mock session. (Mocking only the
    // underlying useLVSHangout doesn't work — the real provider imports it
    // from its own module path, bypassing the barrel-level override.)
    LVSHangoutSessionProvider: ({ children }: { children?: React.ReactNode }) => children,
    useLVSHangoutShared: () => mockUseLVSHangout(),
  };
});

import { HangoutOverlay } from './HangoutOverlay';

function baseHookReturn(connectionState: 'connected' | 'reconnecting' | 'failed' | 'connecting' | 'idle') {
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
    isJoined: connectionState === 'connected' || connectionState === 'reconnecting' || connectionState === 'failed',
    isScreenSharing: false,
    isCameraEnabled: false,
    error: null,
    connectionState,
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
      onClose={onEndOuter}
      sendMessage={vi.fn()}
      onMessage={() => () => {}}
    />,
  );
}

describe('HangoutOverlay — failed-state Rejoin banner (hub#1239)', () => {
  afterEach(() => {
    cleanup();
    mockUseLVSHangout.mockReset();
    endCallMock.mockReset();
    onEndOuter.mockReset();
  });

  it('does NOT render the failed banner during normal connectionState', () => {
    mockUseLVSHangout.mockReturnValue(baseHookReturn('connected'));
    renderOverlay();
    expect(screen.queryByTestId('hangout-failed-banner')).not.toBeInTheDocument();
  });

  it('does NOT render the failed banner during reconnecting', () => {
    mockUseLVSHangout.mockReturnValue(baseHookReturn('reconnecting'));
    renderOverlay();
    expect(screen.getByTestId('hangout-reconnecting-banner')).toBeInTheDocument();
    expect(screen.queryByTestId('hangout-failed-banner')).not.toBeInTheDocument();
  });

  it('renders a persistent "Call disconnected" Banner with Rejoin + Leave when connectionState is "failed"', () => {
    mockUseLVSHangout.mockReturnValue(baseHookReturn('failed'));
    renderOverlay();

    const banner = screen.getByTestId('hangout-failed-banner');
    expect(banner).toBeInTheDocument();
    expect(banner.textContent).toMatch(/call disconnected/i);
    expect(banner.textContent).toMatch(/connection lost/i);

    // Both action buttons rendered.
    expect(screen.getByTestId('hangout-failed-rejoin')).toBeInTheDocument();
    expect(screen.getByTestId('hangout-failed-leave')).toBeInTheDocument();

    // Reconnecting banner suppressed — these states are mutually exclusive.
    expect(screen.queryByTestId('hangout-reconnecting-banner')).not.toBeInTheDocument();
  });

  it('Rejoin click invokes endCall on the outer useVideoCall (tear-down step of the rejoin flow)', () => {
    mockUseLVSHangout.mockReturnValue(baseHookReturn('failed'));
    renderOverlay();

    fireEvent.click(screen.getByTestId('hangout-failed-rejoin'));
    expect(endCallMock).toHaveBeenCalledTimes(1);
    // onClose (overlay close) MUST NOT fire — rejoin must keep the
    // overlay open so the auto-effect can restart the session.
    expect(onEndOuter).not.toHaveBeenCalled();
  });

  it('Leave click closes the overlay (treats it as a normal hang-up)', () => {
    mockUseLVSHangout.mockReturnValue(baseHookReturn('failed'));
    renderOverlay();

    fireEvent.click(screen.getByTestId('hangout-failed-leave'));
    // handleEnd flows through to endCall + onClose. We assert onClose
    // fired (overlay closed) which proves it took the leave path.
    expect(onEndOuter).toHaveBeenCalledTimes(1);
  });
});
