// frontend/src/components/hangout/HangoutOverlay.view-only.test.tsx
//
// A view-only participant on every hangout surface, drawn by the real library
// chrome: the floating CallWidget, the docked panel (MediaControlsBar), the
// row (CallTileRow) and the conversation shelf (CallDock).
//
//   - Your own mic, camera and share are disabled with the reason ("The host
//     made you view-only") as their tooltip, never silent no-ops.
//   - A participant the host made view-only carries "View only" on their tile.
//   - Granted back, the controls are live again and pressing the mic starts
//     publishing rather than toggling a mic that is not there.
//
// Only what needs a real browser (autoplay, the stage layout) is stubbed, as
// in the shelf suite.

import { describe, it, expect, vi, afterEach } from 'vitest';
import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import React from 'react';

vi.mock('../../hooks/useChat', () => ({
  useChat: () => ({ messages: [], send: () => {} }),
}));

vi.mock('@connorhoehn/ui-components/video', async (importOriginal) => {
  const actual = await importOriginal<Record<string, unknown>>();
  return {
    ...actual,
    HangoutLayout: ({ participants, localParticipant }: {
      participants: Array<{ id: string; displayName: string; access?: string }>;
      localParticipant: { id: string; displayName: string; access?: string } | null;
    }) => React.createElement(
      'ul',
      { 'aria-label': 'Stage tiles' },
      [localParticipant, ...participants].filter(Boolean).map((p) => React.createElement(
        'li',
        { key: p!.id },
        `${p!.displayName}${p!.access === 'view-only' ? ' (View only)' : ''}`,
      )),
    ),
    AutoplayGate: () => null,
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

// The REC state hook would open a stage socket for the session id.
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

const REASON = 'The host made you view-only';

function hookReturn(over: { selfRevoked?: boolean; bobRevoked?: boolean } = {}) {
  const selfRevoked = over.selfRevoked ?? false;
  return {
    members: [
      {
        memberId: 'me-pid-1', participantId: 'me-pid-1', displayName: 'Me', userId: 'me',
        sessionId: 'arn:test:channel/abc', isSelf: true, isOwner: true, streams: [],
        tracks: [], attributes: {}, publishRevoked: selfRevoked, connectionQuality: 'excellent' as const,
      },
      {
        memberId: 'bob-m', participantId: 'bob-pid', displayName: 'Bob', userId: 'bob',
        sessionId: 'arn:test:channel/abc', isSelf: false, isOwner: true, streams: [],
        tracks: [{ kind: 'audio' as const, muted: false }], attributes: {},
        publishRevoked: over.bobRevoked ?? false, connectionQuality: 'excellent' as const,
      },
    ],
    isJoined: true,
    isScreenSharing: false,
    isCameraEnabled: !selfRevoked,
    error: null,
    connectionState: 'connected' as const,
    canPublish: !selfRevoked,
    publishRevoked: selfRevoked,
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
  };
}

function docked(layout: 'shelf' | 'panel' | 'row') {
  const dockElement = document.createElement('div');
  document.body.appendChild(dockElement);
  const sideElement = document.createElement('div');
  document.body.appendChild(sideElement);
  const props = {
    open: true,
    onClose: vi.fn(),
    sendMessage: vi.fn(),
    onMessage: () => () => {},
    lobbyName: 'dm:bob:me',
    dockTargets: [{ id: 'chat-canvas', label: 'This conversation' }],
    activeDockId: 'chat-canvas',
    onDockTo: vi.fn(),
    dockElement,
    dockLayout: layout,
    dockTitle: 'Bob',
    dockSidePanel: { element: sideElement, activeTab: null, onTabChange: vi.fn() },
  };
  const view = render(<HangoutOverlay {...props} />);
  return { dockElement, rerender: () => view.rerender(<HangoutOverlay {...props} />) };
}

/** Every control whose accessible description is the reason, and whether each is disabled (natively or aria-disabled). */
function reasonedControls(root: HTMLElement) {
  return within(root).queryAllByRole('button', { description: REASON }).map((el) => ({
    el,
    disabled: el.hasAttribute('disabled') || el.getAttribute('aria-disabled') === 'true',
  }));
}

afterEach(() => {
  cleanup();
  document.body.innerHTML = '';
  mockUseLVSHangout.mockReset();
});

describe('HangoutOverlay — your controls while view-only', () => {
  it('the floating widget disables mic and camera with the reason', () => {
    const hook = hookReturn({ selfRevoked: true });
    mockUseLVSHangout.mockReturnValue(hook);
    render(<HangoutOverlay open onClose={vi.fn()} sendMessage={vi.fn()} onMessage={() => () => {}} />);
    const widget = screen.getByTestId('hangout-overlay');
    const controls = reasonedControls(widget);
    expect(controls.length).toBeGreaterThanOrEqual(2);
    expect(controls.every((c) => c.disabled)).toBe(true);
    for (const c of controls) fireEvent.click(c.el);
    expect(hook.toggleMute).not.toHaveBeenCalled();
    expect(hook.setCameraEnabled).not.toHaveBeenCalled();
    expect(hook.leave).not.toHaveBeenCalled();
  });

  it('the docked panel’s MediaControlsBar disables mic, camera and share with the reason', () => {
    const hook = hookReturn({ selfRevoked: true });
    mockUseLVSHangout.mockReturnValue(hook);
    const { dockElement } = docked('panel');
    const controls = reasonedControls(dockElement);
    expect(controls).toHaveLength(3);
    expect(controls.every((c) => c.disabled)).toBe(true);
    for (const c of controls) fireEvent.click(c.el);
    expect(hook.toggleMute).not.toHaveBeenCalled();
    expect(hook.startScreenShare).not.toHaveBeenCalled();
  });

  it('the shelf’s CallDock disables mic, camera and share with the reason, and marks your tile', () => {
    mockUseLVSHangout.mockReturnValue(hookReturn({ selfRevoked: true }));
    const { dockElement } = docked('shelf');
    const dock = within(dockElement).getByTestId('call-dock');
    const controls = reasonedControls(dock);
    expect(controls).toHaveLength(3);
    expect(controls.every((c) => c.disabled)).toBe(true);
    expect(within(within(dock).getByTestId('call-tile-me-pid-1')).getByRole('img', { name: 'View only' })).toBeInTheDocument();
  });

  it('a healthy call names no reason anywhere', () => {
    mockUseLVSHangout.mockReturnValue(hookReturn());
    const { dockElement } = docked('panel');
    expect(reasonedControls(dockElement)).toHaveLength(0);
  });

  it('granted back, the controls are live and the mic starts publishing', async () => {
    const revoked = hookReturn({ selfRevoked: true });
    mockUseLVSHangout.mockReturnValue(revoked);
    const { dockElement, rerender } = docked('panel');
    const granted = hookReturn();
    mockUseLVSHangout.mockReturnValue(granted);
    rerender();
    expect(reasonedControls(dockElement)).toHaveLength(0);
    expect(within(dockElement).getByRole('button', { name: 'Turn on camera and mic' })).toBeInTheDocument();
    await act(async () => { fireEvent.click(within(dockElement).getByRole('button', { name: 'Unmute microphone' })); });
    expect(granted.startPublishing).toHaveBeenCalledTimes(1);
    expect(granted.toggleMute).not.toHaveBeenCalled();
  });
});

describe('HangoutOverlay — a participant the host made view-only', () => {
  it('is marked on the stage tiles', () => {
    mockUseLVSHangout.mockReturnValue(hookReturn({ bobRevoked: true }));
    const { dockElement } = docked('panel');
    const tiles = within(dockElement).getByRole('list', { name: 'Stage tiles' });
    expect(within(tiles).getByText('Bob (View only)')).toBeInTheDocument();
    expect(within(tiles).getByText('Me')).toBeInTheDocument();
  });

  it('is marked on the row’s tile', () => {
    mockUseLVSHangout.mockReturnValue(hookReturn({ bobRevoked: true }));
    const { dockElement } = docked('row');
    expect(within(dockElement).getByRole('img', { name: 'View only' })).toBeInTheDocument();
    expect(within(dockElement).getByLabelText(/Bob, view only/)).toBeInTheDocument();
  });

  it('is marked on the shelf’s tile, and nobody else is', () => {
    mockUseLVSHangout.mockReturnValue(hookReturn({ bobRevoked: true }));
    const { dockElement } = docked('shelf');
    const dock = within(dockElement).getByTestId('call-dock');
    expect(within(within(dock).getByTestId('call-tile-bob-pid')).getByRole('img', { name: 'View only' })).toBeInTheDocument();
    expect(within(within(dock).getByTestId('call-tile-me-pid-1')).queryByRole('img', { name: 'View only' })).toBeNull();
  });
});
