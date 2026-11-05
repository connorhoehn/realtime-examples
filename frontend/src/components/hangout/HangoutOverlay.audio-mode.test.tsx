// frontend/src/components/hangout/HangoutOverlay.audio-mode.test.tsx
//
// An audio-only call must not render a video stage. `audioOnly` reached the
// media constraints (no camera track) but never reached the widget, which
// was hardcoded to mode="video" — so the caller sat in front of a black
// rectangle with their own name on it while the callee's phone rang.
//
// The rule these pin: audio-only starts on the avatar strip and UPGRADES to
// the tile layout the moment a camera actually comes on, because the in-call
// camera button is how an audio call becomes a video one.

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
    CallWidget: ({ layoutComponent, dataAttrs, sidePanelTabs }: { layoutComponent?: React.ReactNode; dataAttrs?: Record<string, string>; sidePanelTabs?: Array<{ id: string; label?: string }> }) =>
        React.createElement(
            'div',
            dataAttrs,
            layoutComponent,
            (sidePanelTabs ?? []).map((t) =>
                React.createElement('span', { key: t.id, 'data-testid': `tab-${t.id}` }, t.label)),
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
    remoteCameraOn = false,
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
        tracks: remoteCameraOn
            ? [{ kind: 'audio' as const, muted: false }, { kind: 'video' as const, muted: false, serverMuted: false }]
            : [{ kind: 'audio' as const, muted: false }],
        ...(remoteCameraOn ? { streams: [{ id: 's1', getTracks: () => [] } as unknown as MediaStream] } : {}),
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

function renderOverlay(props: { audioOnly?: boolean } = {}) {
    return render(
        <HangoutOverlay open onClose={vi.fn()} sendMessage={vi.fn()} onMessage={() => () => {}} {...props} />,
    );
}

describe('HangoutOverlay — audio-only renders the strip, not a video stage', () => {
    afterEach(() => {
        cleanup();
        mockUseLVSHangout.mockReset();
    });

    it('renders the avatar strip instead of the tile layout', () => {
        mockUseLVSHangout.mockReturnValue(hookReturn('connected', true));
        renderOverlay({ audioOnly: true });
        expect(screen.getByTestId('call-participant-strip')).toBeInTheDocument();
        expect(screen.queryByTestId('hangout-layout')).not.toBeInTheDocument();
    });

    it('still renders the tile layout for a video call', () => {
        mockUseLVSHangout.mockReturnValue(hookReturn('connected', true));
        renderOverlay();
        expect(screen.getByTestId('hangout-layout')).toBeInTheDocument();
        expect(screen.queryByTestId('call-participant-strip')).not.toBeInTheDocument();
    });

    // An audio call is only audio until somebody turns a camera on. When the
    // far end does, the strip has to give way — otherwise their video arrives
    // and lands nowhere.
    it('upgrades to the tile layout when the far end turns a camera on', () => {
        mockUseLVSHangout.mockReturnValue(hookReturn('connected', true, true, true));
        renderOverlay({ audioOnly: true });
        expect(screen.getByTestId('hangout-layout')).toBeInTheDocument();
        expect(screen.queryByTestId('call-participant-strip')).not.toBeInTheDocument();
    });

    // Filters, background blur and face FX all attach to a camera track.
    // With no camera the panel opens on an empty preview, so the tab is
    // absent rather than dead.
    it('offers no camera-effects tab while the camera is off', () => {
        mockUseLVSHangout.mockReturnValue(hookReturn('connected', true));
        renderOverlay({ audioOnly: true });
        expect(screen.queryByTestId('tab-effects')).not.toBeInTheDocument();
        expect(screen.getByTestId('tab-people')).toBeInTheDocument();
    });
});
