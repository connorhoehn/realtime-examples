// frontend/src/components/hangout/HangoutOverlay.shelf-dock.test.tsx
//
// The conversation shelf (CHAT-CALL-SHELF-PLAN): with a `layout: 'shelf'`
// dock target the overlay draws UI `CallDock` — the mockup-02 in-call dock —
// in the SAME permanent portal host as its 'panel' and 'row' chromes. These
// pin the mapping (title, people count, tiles, no Documents, extras), the
// Leave / pop-out paths, the page-hosted side panel, and what the portal
// host guarantees when the dock target changes under a live call.

import { describe, it, expect, vi, afterEach } from 'vitest';
import { cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import React from 'react';

vi.mock('../../hooks/useChat', () => ({
  useChat: () => ({ messages: [], send: () => {} }),
}));

// The real CallDock / EmbeddedCallPanel / CallSidePanel; only the pieces that
// need a real browser (autoplay, the floating widget's drag chrome, the stage
// layout) are stubbed. AutoplayGate stands in for a remote <video> and binds
// its stream the way the real one does, so srcObject identity is observable.
vi.mock('@connorhoehn/ui-components/video', async (importOriginal) => {
  const actual = await importOriginal<Record<string, unknown>>();
  return {
    ...actual,
    CallWidget: ({ dataAttrs }: { dataAttrs?: Record<string, string> }) =>
      React.createElement('div', { ...dataAttrs, 'data-chrome': 'floating' }),
    HangoutLayout: ({ participants, localParticipant }: { participants: Array<{ id: string; videoElement?: React.ReactNode }>; localParticipant: { id: string; videoElement?: React.ReactNode } | null }) =>
      React.createElement(
        'div',
        { 'data-testid': 'hangout-layout' },
        localParticipant?.videoElement,
        participants.map((p) => React.createElement(React.Fragment, { key: p.id }, p.videoElement)),
      ),
    AutoplayGate: ({ stream }: { stream: MediaStream }) =>
      React.createElement('video', {
        'data-testid': `remote-video-${stream.id}`,
        ref: (el: HTMLVideoElement | null) => { if (el) (el as unknown as { srcObject: MediaStream }).srcObject = stream; },
      }),
    useActiveSpeaker: () => ({ activeSpeakerId: null }),
    useMuteWhileTalking: () => false,
    TranscriptOverlay: () => null,
    DeviceSettingsPanel: () => null,
  };
});

vi.mock('@connorhoehn/ui-components/shared', async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()), useToastOptional: () => null,
}));

vi.mock('@connorhoehn/ui-components/social', async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()), ChatPanel: () => null,
}));

vi.mock('@connorhoehn/realtime-modules/client/video', async (importOriginal) => {
  const actual = await importOriginal<Record<string, unknown>>();
  return {
    ...actual,
    useMediaDevices: () => ({
      microphones: [{ deviceId: 'mic-1', label: 'Built-in mic' }],
      cameras: [{ deviceId: 'cam-1', label: 'FaceTime camera' }],
      speakers: [],
      permission: { microphone: 'granted', camera: 'granted' },
      speakerSelectionSupported: false,
      loading: false,
      refresh: async () => {},
      requestPermission: async () => {},
    }),
  };
});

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
  useIdentityContext: () => ({ idToken: 'tok', displayName: 'Me', userId: 'me-cognito-sub' }),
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
import type { VideoDockSidePanel } from '../../contexts/activeSession';

const localStream = { id: 'local-stream', getTracks: () => [] } as unknown as MediaStream;
const remoteStream = { id: 'alice-stream', getTracks: () => [] } as unknown as MediaStream;

function hookReturn(leave = vi.fn()) {
  return {
    members: [
      {
        memberId: 'me-pid-1', participantId: 'me-pid-1', displayName: 'Me', userId: 'me',
        sessionId: 'arn:test:channel/abc', isSelf: true, isOwner: true,
        streams: [localStream], tracks: [{ kind: 'audio' as const, muted: false }, { kind: 'video' as const, muted: false }],
        connectionQuality: 'excellent' as const,
      },
      {
        memberId: 'alice-pid-1', participantId: 'alice-pid-1', displayName: 'Alice Chen', userId: 'dev-alice',
        sessionId: 'arn:test:channel/abc', isSelf: false, isOwner: true,
        streams: [remoteStream], tracks: [{ kind: 'audio' as const, muted: false }, { kind: 'video' as const, muted: false, serverMuted: false }],
        connectionQuality: 'excellent' as const,
      },
    ],
    isJoined: true,
    isScreenSharing: false,
    isCameraEnabled: true,
    error: null,
    connectionState: 'connected' as const,
    toggleMute: vi.fn(),
    toggleCamera: vi.fn(),
    enableCamera: vi.fn(),
    disableCamera: vi.fn(),
    setCameraEnabled: vi.fn(),
    startScreenShare: vi.fn(),
    stopScreenShare: vi.fn(),
    leave,
  };
}

function setup(over: { layout?: 'shelf' | 'panel'; sidePanel?: VideoDockSidePanel; ringing?: boolean } = {}) {
  const dockElement = document.createElement('div');
  dockElement.setAttribute('data-testid', 'the-dock');
  document.body.appendChild(dockElement);
  const sideElement = document.createElement('div');
  document.body.appendChild(sideElement);
  const onDockTo = vi.fn();
  const sidePanel: VideoDockSidePanel = over.sidePanel ?? { element: sideElement, activeTab: null, onTabChange: vi.fn() };
  const props = {
    open: true,
    onClose: vi.fn(),
    sendMessage: vi.fn(),
    onMessage: () => () => {},
    lobbyName: 'dm:dev-alice:me',
    dockTargets: [{ id: 'chat-canvas', label: 'This conversation' }],
    activeDockId: 'chat-canvas',
    onDockTo,
    dockElement,
    ...(over.ringing ? { targetUserIds: ['dev-alice'], targetDisplayNames: ['Alice Chen'] } : {}),
  };
  const view = render(
    <HangoutOverlay {...props} dockLayout={over.layout ?? 'shelf'} dockTitle="Alice Chen" dockSidePanel={sidePanel} />,
  );
  const rerender = (next: { layout?: 'shelf' | 'panel'; sidePanel?: VideoDockSidePanel; docked?: boolean }) =>
    view.rerender(
      <HangoutOverlay
        {...props}
        dockElement={next.docked === false ? null : dockElement}
        activeDockId={next.docked === false ? null : 'chat-canvas'}
        dockLayout={next.layout ?? 'shelf'}
        dockTitle="Alice Chen"
        dockSidePanel={next.sidePanel ?? sidePanel}
      />,
    );
  return { dockElement, sideElement, sidePanel, onDockTo, rerender };
}

describe('HangoutOverlay — the conversation shelf', () => {
  afterEach(() => {
    cleanup();
    document.body.innerHTML = '';
    mockUseLVSHangout.mockReset();
  });

  it('draws CallDock in the dock host: the conversation title, N people, both tiles, extras, no Documents', () => {
    mockUseLVSHangout.mockReturnValue(hookReturn());
    const { dockElement } = setup();
    const chrome = dockElement.querySelector('[data-testid="hangout-overlay"]');
    expect(chrome?.getAttribute('data-chrome')).toBe('shelf');
    const dock = within(dockElement).getByTestId('call-dock');
    expect(within(dock).getByTestId('call-dock-title').textContent).toBe('Alice Chen');
    expect(within(dock).getByTestId('call-dock-meta').textContent).toMatch(/^2 people · \d\d:\d\d$/);
    expect(within(dock).getByTestId('call-tile-me-pid-1')).toBeTruthy();
    expect(within(dock).getByTestId('call-tile-alice-pid-1')).toBeTruthy();
    expect(within(dock).queryByTestId('call-dock-documents')).toBeNull();
    expect(within(dock).queryByTestId('call-dock-documents-chips')).toBeNull();
    const extras = within(dock).getByTestId('call-dock-extras');
    expect(within(extras).getByTestId('reaction-picker-open').getAttribute('data-tone')).toBe('surface');
    expect(within(extras).getByTestId('call-side-panel-toggles').getAttribute('data-tone')).toBe('surface');
    expect(within(extras).getByTestId('call-chat-open')).toBeTruthy();
    // People and Devices are the dock's own People button and gear; the
    // toggles do not repeat them (two gears side by side, 1280×720 overlap).
    expect(within(extras).queryByTestId('call-people-open')).toBeNull();
    expect(within(extras).queryByTestId('call-side-panel-open-devices')).toBeNull();
  });

  it('A11: a targeted ring before anyone answers is the calling state — no clock, no count, Cancel', () => {
    const ret = hookReturn();
    ret.members = [ret.members[0]];
    mockUseLVSHangout.mockReturnValue(ret);
    const { dockElement } = setup({ ringing: true });
    const dock = within(dockElement).getByTestId('call-dock');
    expect(dock.getAttribute('data-phase')).toBe('calling');
    expect(within(dock).getByTestId('call-dock-meta').textContent).toBe('Calling Alice Chen…');
    expect(within(dock).getByTestId('call-dock-leave').textContent).toMatch(/Cancel/);
  });

  it('A14: a transport failure keeps the shelf, showing Lost the call with Rejoin — the call is not ended', () => {
    const leave = vi.fn();
    const ret = { ...hookReturn(leave), connectionState: 'failed' as const };
    ret.members = [ret.members[0]];
    mockUseLVSHangout.mockReturnValue(ret);
    const { dockElement } = setup();
    expect(dockElement.querySelector('[data-testid="hangout-overlay"]')?.getAttribute('data-chrome')).toBe('shelf');
    const dock = within(dockElement).getByTestId('call-dock');
    expect(dock.getAttribute('data-phase')).toBe('error');
    expect(dock.textContent).toMatch(/Lost the call/);
    expect(within(dock).getByTestId('call-dock-rejoin')).toBeTruthy();
    expect(leave).not.toHaveBeenCalled();
  });

  it("draws a peer's screen share in the peer's tile and keeps their camera stream mounted as the audio sink", () => {
    const screenStream = { id: 'alice-screen', getTracks: () => [] } as unknown as MediaStream;
    const ret = hookReturn();
    ret.members[1] = { ...ret.members[1], screenStream } as typeof ret.members[1];
    mockUseLVSHangout.mockReturnValue(ret);
    const { dockElement } = setup();
    const tile = within(dockElement).getByTestId('call-tile-alice-pid-1');
    // The tile shows the screen …
    const shown = Array.from(tile.querySelectorAll('video')).filter((v) => !v.closest('[aria-hidden="true"]'));
    expect(shown.map((v) => (v as unknown as { srcObject: MediaStream }).srcObject.id)).toEqual(['alice-screen']);
    // … and her camera stream (her voice) stays mounted in the hidden sink.
    const sink = tile.querySelector('[aria-hidden="true"] video') as unknown as { srcObject: MediaStream } | null;
    expect(sink?.srcObject.id).toBe('alice-stream');
    // Share is hers until she stops.
    // Held by the reason: focusable (aria-disabled), not the native attribute.
    expect(within(dockElement).getByTestId('call-dock-share')).toHaveAttribute('aria-disabled', 'true');
  });

  it('Leave ends the call; pop-out undocks', () => {
    const leave = vi.fn();
    mockUseLVSHangout.mockReturnValue(hookReturn(leave));
    const { dockElement, onDockTo } = setup();
    fireEvent.click(within(dockElement).getByTestId('call-dock-popout'));
    expect(onDockTo).toHaveBeenCalledWith(null);
    fireEvent.click(within(dockElement).getByTestId('call-dock-leave'));
    expect(leave).toHaveBeenCalledTimes(1);
  });

  it('opens its side panel in the page-hosted pane, through the page', () => {
    mockUseLVSHangout.mockReturnValue(hookReturn());
    const onTabChange = vi.fn();
    const sideElement = document.createElement('div');
    document.body.appendChild(sideElement);
    const { dockElement, rerender } = setup({ sidePanel: { element: sideElement, activeTab: null, onTabChange } });
    fireEvent.click(within(dockElement).getByTestId('call-dock-people'));
    expect(onTabChange).toHaveBeenLastCalledWith('people');
    // The page records it (its URL) and hands it back: the panel opens in
    // the page's pane, not inside the shelf.
    rerender({ sidePanel: { element: sideElement, activeTab: 'people', onTabChange } });
    const panel = within(sideElement).getByTestId('call-side-panel');
    expect(panel.getAttribute('data-call-side-panel-tab')).toBe('people');
    expect(within(dockElement).queryByTestId('call-side-panel')).toBeNull();
    expect(within(dockElement).getByTestId('call-dock-people').getAttribute('aria-pressed')).toBe('true');
    // The page closing its pane closes the panel.
    rerender({ sidePanel: { element: sideElement, activeTab: null, onTabChange } });
    expect(within(sideElement).queryByTestId('call-side-panel')).toBeNull();
  });

  it('keeps the same <video> nodes when the target re-registers (side panel opening)', () => {
    mockUseLVSHangout.mockReturnValue(hookReturn());
    const { dockElement, sideElement, rerender } = setup();
    const remoteBefore = within(dockElement).getByTestId('remote-video-alice-stream');
    const localBefore = dockElement.querySelector('[data-testid="call-tile-me-pid-1"] video');
    expect(localBefore).not.toBeNull();
    rerender({ sidePanel: { element: sideElement, activeTab: 'chat', onTabChange: vi.fn() } });
    expect(within(dockElement).getByTestId('remote-video-alice-stream')).toBe(remoteBefore);
    expect(dockElement.querySelector('[data-testid="call-tile-me-pid-1"] video')).toBe(localBefore);
  });

  it('switching the target to a panel, or popping out, moves the same portal host and the same streams', () => {
    mockUseLVSHangout.mockReturnValue(hookReturn());
    const { dockElement, rerender } = setup();
    const host = dockElement.firstElementChild;
    expect(host).not.toBeNull();
    rerender({ layout: 'panel' });
    // Same host node, re-parented in place — the chrome inside it changed.
    expect(dockElement.firstElementChild).toBe(host);
    expect(dockElement.querySelector('[data-testid="hangout-overlay"]')?.getAttribute('data-chrome')).toBe('embedded');
    const remote = within(dockElement).getByTestId('remote-video-alice-stream') as unknown as { srcObject: MediaStream };
    expect(remote.srcObject).toBe(remoteStream);
    // Popping out: the host leaves the dock for the float anchor, whole.
    rerender({ docked: false });
    expect(dockElement.firstElementChild).toBeNull();
    expect(host?.isConnected).toBe(true);
    expect(host?.querySelector('[data-chrome="floating"]')).not.toBeNull();
  });
});
