// frontend/src/components/hangout/HangoutOverlay.rec-pill-phase.test.tsx
//
// hub#1262 — the RECording pill is gated on phase === 'live', not on
// the raw isJoined boolean. This locks in the user-visible promise of
// the state-machine refactor: while the call is reconnecting or has
// permanently failed, the REC pill must NOT render — even if the LVS
// channel still reports an active recording — because the user's media
// isn't flowing and showing "REC" alongside a broken call is misleading.

import { describe, it, expect, vi, afterEach } from 'vitest';
import { cleanup, render, screen } from '@testing-library/react';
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

vi.mock('@connorhoehn/ui-components', () => ({
    // Mid-call invite surface (2026-08-23) — stubbed; these tests assert
    // REC-pill phase gating, not the picker.
    InviteToCallDialog: () => null,
  InviteCandidateList: () => null,
}));

vi.mock('@connorhoehn/ui-components/shared', async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
    useToastOptional: () => null,
    Avatar: () => null,
  FloatingPanel: () => null,
    EmptyState: () => null,
    IconButton: () => null,
    Banner: ({ children, 'data-testid': testId }: { children?: React.ReactNode; 'data-testid'?: string }) =>
        React.createElement('div', { 'data-testid': testId }, children),
    Button: ({ children, onClick, 'data-testid': testId }: { children?: React.ReactNode; onClick?: () => void; 'data-testid'?: string }) =>
        React.createElement('button', { onClick, 'data-testid': testId }, children),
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

// Always claim recording is active — the test varies only the call's phase.
vi.mock('../../hooks/useRecordingState', () => ({
    useRecordingState: () => ({ isRecording: true, recordingId: 'rec-1', startedAt: null }),
}));

const mockUseLVSHangout = vi.fn();
vi.mock('@connorhoehn/lvs-react', async () => {
    const actual = await vi.importActual<Record<string, unknown>>('@connorhoehn/lvs-react');
    return {
        ...actual,
        decodeArn: () => 'arn:test:channel/abc',
        // Mock the session-sharing surface directly: provider passthrough +
        // useLVSHangoutShared returns the mock session (the real provider
        // imports useLVSHangout from its own module path, bypassing a
        // barrel override).
        LVSHangoutSessionProvider: ({ children }: { children?: React.ReactNode }) => children,
        useLVSHangoutShared: () => mockUseLVSHangout(),
    };
});

import { HangoutOverlay } from './HangoutOverlay';

function hookReturn(
    connectionState: 'connected' | 'reconnecting' | 'failed' | 'connecting',
    isJoined: boolean,
    // Somebody else in the call. The pill also requires a second leg (a solo
    // recording never composes), so the phase cases below supply one and
    // vary only the phase.
    withRemote = true,
) {
    const remote = {
        memberId: 'them-pid-1',
        participantId: 'them-pid-1',
        displayName: 'Dave Williams',
        userId: 'dev-dave',
        sessionId: 'arn:test:channel/abc',
        isSelf: false,
        isOwner: true,
        streams: [],
        tracks: [{ kind: 'audio' as const, muted: false }],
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
            ...(withRemote ? [remote] : []),
        ],
        isJoined,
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
        <HangoutOverlay open onClose={vi.fn()} sendMessage={vi.fn()} onMessage={() => () => {}} />,
    );
}

describe('HangoutOverlay — REC pill gated on phase==="live" (hub#1262)', () => {
    afterEach(() => {
        cleanup();
        mockUseLVSHangout.mockReset();
    });

    it('renders the REC pill when phase is "live" (isJoined + connected)', () => {
        mockUseLVSHangout.mockReturnValue(hookReturn('connected', true));
        renderOverlay();
        expect(screen.getByTestId('hangout-recording-pill')).toBeInTheDocument();
    });

    it('does NOT render the REC pill when phase is "connecting" (isJoined=false)', () => {
        mockUseLVSHangout.mockReturnValue(hookReturn('connecting', false));
        renderOverlay();
        expect(screen.queryByTestId('hangout-recording-pill')).not.toBeInTheDocument();
    });

    it('does NOT render the REC pill when phase is "reconnecting" (even if isJoined=true)', () => {
        // The pre-#1262 gate was `isJoined && recordingState.isRecording`, which
        // would render the pill even mid-reconnect. The machine collapses this
        // case into phase==='reconnecting' and the pill stays hidden.
        mockUseLVSHangout.mockReturnValue(hookReturn('reconnecting', true));
        renderOverlay();
        expect(screen.queryByTestId('hangout-recording-pill')).not.toBeInTheDocument();
    });

    it('does NOT render the REC pill when phase is "failed" (transport dead)', () => {
        mockUseLVSHangout.mockReturnValue(hookReturn('failed', true));
        renderOverlay();
        expect(screen.queryByTestId('hangout-recording-pill')).not.toBeInTheDocument();
    });

    // The caller is live and recording the instant they join, so this fires
    // while the callee's phone is still ringing. A one-leg recording never
    // composes, which makes the badge a promise of a file that will not exist.
    it('does NOT render the REC pill while the caller is alone, ringing', () => {
        mockUseLVSHangout.mockReturnValue(hookReturn('connected', true, false));
        renderOverlay();
        expect(screen.queryByTestId('hangout-recording-pill')).not.toBeInTheDocument();
    });
});
