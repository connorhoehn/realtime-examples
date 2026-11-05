// frontend/src/components/hangout/HangoutOverlay.reconnecting.test.tsx
//
// Coverage for the "Reconnecting…" banner-toast wired into HangoutOverlay
// alongside the realtime-modules auto-reconnect + visibilitychange
// recovery work. When the underlying useLVSHangout exposes
// `connectionState === 'reconnecting'`, the overlay must surface a
// transient banner so the user knows the call is recovering rather
// than dead.
//
// Strategy: mock useHangoutEmbed + useVideoCall + useIdentityContext so
// the test renders ONLY the overlay's banner-toggling render path, then
// flip the mocked connectionState between 'connected' and 'reconnecting'
// and assert the banner appears/disappears via its data-testid.

import { describe, it, expect, vi, afterEach } from 'vitest';
import { cleanup, render, screen } from '@testing-library/react';

// Mocks must come BEFORE the SUT import — vitest hoists vi.mock() to
// the top of the file, so the order in source isn't strictly material,
// but keeping it explicit avoids confusion.

// @connorhoehn/ui-components/video pulls in useWebSocket → cognito;
// stub the entire video subpath with bare presentational components so
// the import chain doesn't need to resolve cognito at all. The overlay
// renders our reconnecting banner OUTSIDE these components (it lives
// directly in HangoutOverlay's JSX), so the stubs can be trivial.
import React from 'react';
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
  HangoutLayout: () => React.createElement('div', { 'data-testid': 'hangout-layout' }),
  RosterPanel: () => null,
  useActiveSpeaker: () => ({ activeSpeakerId: null }),
  useMuteWhileTalking: () => false,
  StreamVideo: () => null,
  RemoteTileSlot: () => null,
  CallingStatusPill: ({ show }: { show: boolean }) =>
    show ? React.createElement('div', { 'data-testid': 'calling-pill' }) : null,
  ReconnectingBanner: ({ show, label = 'Reconnecting…' }: { show: boolean; label?: string }) =>
    show ? React.createElement('div', { 'data-testid': 'hangout-reconnecting-banner', role: 'status' }, label) : null,
  MuteWhileTalkingToast: ({ show }: { show: boolean }) =>
    show ? React.createElement('div', { 'data-testid': 'mute-while-talking-toast' }) : null,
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

// decodeArn lives in @connorhoehn/realtime-modules; HangoutOverlay only
// uses it for the debug panel. Return a stable value so the panel (if
// ever opened) renders deterministically. useLVSHangout is also imported
// from here post-shim-removal, so we route its calls through the mock fn.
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
    isJoined: connectionState === 'connected' || connectionState === 'reconnecting',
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
      onClose={vi.fn()}
      sendMessage={vi.fn()}
      onMessage={() => () => {}}
    />,
  );
}

describe('HangoutOverlay — reconnecting banner', () => {
  afterEach(() => {
    cleanup();
    mockUseLVSHangout.mockReset();
  });

  it('does NOT render the banner when connectionState is "connected"', () => {
    mockUseLVSHangout.mockReturnValue(baseHookReturn('connected'));
    renderOverlay();
    expect(screen.queryByTestId('hangout-reconnecting-banner')).not.toBeInTheDocument();
  });

  it('renders a "Reconnecting…" banner when connectionState is "reconnecting"', () => {
    mockUseLVSHangout.mockReturnValue(baseHookReturn('reconnecting'));
    renderOverlay();
    const banner = screen.getByTestId('hangout-reconnecting-banner');
    expect(banner).toBeInTheDocument();
    expect(banner.textContent).toMatch(/reconnecting/i);
    // role=status drives screen-readers without stealing focus.
    expect(banner.getAttribute('role')).toBe('status');
  });

  it('hides the banner again once connectionState flips back to "connected"', () => {
    mockUseLVSHangout.mockReturnValue(baseHookReturn('reconnecting'));
    const { rerender } = renderOverlay();
    expect(screen.getByTestId('hangout-reconnecting-banner')).toBeInTheDocument();

    mockUseLVSHangout.mockReturnValue(baseHookReturn('connected'));
    rerender(
      <HangoutOverlay
        open
        onClose={vi.fn()}
        sendMessage={vi.fn()}
        onMessage={() => () => {}}
      />,
    );
    expect(screen.queryByTestId('hangout-reconnecting-banner')).not.toBeInTheDocument();
  });
});
