// frontend/src/components/doc-editor/call/__tests__/documentCallPublishControl.test.tsx
//
// Who may publish in a document call, through the real controller, dock and
// side panel, with realtime-modules' `useDocumentCall` stood in by a fake that
// reports what the hook would (`canPublish`, `publishRevoked`, `startPublishing`,
// `revokePublish` / `grantPublish`, participants' `publishRevoked`).
//
//   - Made view-only: told once, mic / camera / share disabled with the reason,
//     your tile and row read View only.
//   - Granted back: "Turn on camera and mic" in the dock; nothing starts until
//     it (or the mic button) is pressed.
//   - The host: a view-only person's row reads View only; the row's ⋯ offers
//     "Make view only" / "Allow to publish", confirmed, through the hook. A 403
//     takes the action away.

import { describe, it, expect, vi, afterEach } from 'vitest';
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import React from 'react';

const toast = vi.fn();
vi.mock('@connorhoehn/ui-components/shared', async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  useToastOptional: () => ({ toast }),
}));

const mockUseDocumentCall = vi.fn();
vi.mock('@connorhoehn/realtime-modules/client/video', async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  useDocumentCall: () => mockUseDocumentCall(),
  useIncomingDocumentCalls: () => ({ current: null, accept: vi.fn(), decline: vi.fn(), dismiss: vi.fn() }),
  useAudioVideoSettings: () => ({ settings: { volume: 1 }, update: vi.fn(), micLevel: 0 }),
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
}));

vi.mock('../../../../contexts/IdentityContext', () => ({
  useIdentityContext: () => ({ idToken: 'id-tok', displayName: 'Connor', userId: 'connor' }),
}));
vi.mock('../../../../contexts/WebSocketContext', () => ({
  useWebSocketContext: () => ({ sendMessage: vi.fn(), onMessage: () => () => {}, connectionState: 'connected' }),
}));
vi.mock('../../../../hooks/usePeopleDirectory', () => ({ usePeopleDirectory: () => [] }));
vi.mock('../../../../providers/HangoutDomainProvider', () => ({ useHangoutDomainOptional: () => null }));
vi.mock('../../../call/IncomingDocumentCallPopover', () => ({ default: () => null }));

import DocumentCallController from '../DocumentCallController';
import CallDockBinding from '../CallDockBinding';
import DocumentCallAside from '../DocumentCallAside';

const REASON = 'The host made you view-only';

function person(userId: string, over: Record<string, unknown> = {}) {
  return {
    userId, clientId: `${userId}-c`, displayName: userId[0].toUpperCase() + userId.slice(1),
    state: 'in-call', audioOn: true, cameraOn: true, screenSharing: false, presenting: false,
    isHost: false, mutedForMe: false, publishRevoked: false, ...over,
  };
}

function fakeCall(over: { isHost?: boolean; selfRevoked?: boolean; bobRevoked?: boolean; refuse?: boolean } = {}) {
  const selfRevoked = over.selfRevoked ?? false;
  const refusal = Object.assign(new Error('Only the host can change who may publish'), { status: 403 });
  return {
    call: {
      callId: 'call-1', documentId: 'doc-1', lobbyName: 'doc-1', title: 'Design review', documentIds: ['doc-1'],
      hostUserId: over.isHost ? 'connor' : 'alice', media: 'video', startedAt: 0, presenting: null,
    },
    phase: 'active',
    joined: true,
    isHost: over.isHost ?? false,
    participants: [
      person('alice', { isHost: !over.isHost }),
      person('connor', { isSelf: true, isHost: !!over.isHost, publishRevoked: selfRevoked, audioOn: !selfRevoked, cameraOn: !selfRevoked }),
      person('bob', { publishRevoked: over.bobRevoked ?? false }),
    ],
    inCallCount: 3,
    elapsedMs: 60_000,
    self: { audioOn: !selfRevoked, cameraOn: !selfRevoked, screenSharing: false },
    activeSpeakerId: null,
    following: null,
    ended: null,
    error: null,
    moderation: null,
    inviteLink: 'https://example.test/documents/doc-1?call=call-1',
    lvs: { stageToken: null, participantId: null, sessionId: null },
    canPublish: !selfRevoked,
    publishRevoked: selfRevoked,
    publishRevokedReason: null,
    startPublishing: vi.fn().mockResolvedValue(true),
    revokePublish: over.refuse ? vi.fn().mockRejectedValue(refusal) : vi.fn().mockResolvedValue({ changed: true }),
    grantPublish: vi.fn().mockResolvedValue({ changed: true }),
    toggleMic: vi.fn(),
    toggleCamera: vi.fn(),
    startScreenShare: vi.fn(),
    stopScreenShare: vi.fn(),
    leave: vi.fn(),
    endForEveryone: vi.fn(),
    follow: vi.fn(),
    refresh: vi.fn(),
    join: vi.fn().mockResolvedValue(undefined),
    invite: vi.fn(),
    ringAgain: vi.fn(),
    setMutedForMe: vi.fn(),
    muteParticipant: vi.fn(),
    removeParticipant: vi.fn(),
    transferHost: vi.fn(),
    setDocuments: vi.fn(),
    present: vi.fn(),
  };
}

const tree = () => (
  <DocumentCallController inOtherCall={false}>
    <CallDockBinding />
    <DocumentCallAside documents={[]} onManageAccess={vi.fn()} onClose={vi.fn()} />
  </DocumentCallController>
);

/** Every control whose accessible description is the reason, and whether it is disabled. */
function reasoned(root: HTMLElement) {
  return within(root).queryAllByRole('button', { description: REASON }).map((el) => el.hasAttribute('disabled') || el.getAttribute('aria-disabled') === 'true');
}

afterEach(() => {
  cleanup();
  mockUseDocumentCall.mockReset();
  toast.mockReset();
  window.sessionStorage.clear();
});

describe('document call — while you are view-only', () => {
  it('disables mic, camera and share with the reason and marks your tile and row', () => {
    const call = fakeCall({ selfRevoked: true });
    mockUseDocumentCall.mockReturnValue(call);
    render(tree());
    const dock = screen.getByTestId('call-dock');
    expect(reasoned(dock)).toEqual([true, true, true]);
    const ownTile = within(dock).getByTestId('call-tile-connor');
    expect(within(ownTile).getByRole('img', { name: 'View only' })).toBeInTheDocument();
    // Labelled "You" by the dock, but its camera-off avatar is drawn from the
    // person's own name — "You" there showed "YO".
    expect(ownTile.getAttribute('data-dock-name')).toBe('Connor');
    expect(within(ownTile).getByText('You')).toBeInTheDocument();
    expect(within(screen.getByTestId('call-person-status-connor')).getByText('View only')).toBeInTheDocument();
    fireEvent.click(within(dock).getByTestId('call-dock-mic'));
    expect(call.toggleMic).not.toHaveBeenCalled();
    expect(toast).toHaveBeenCalledWith(expect.stringMatching(/You can still watch and listen/), { type: 'warning' });
  });

  it('after a grant offers Turn on camera and mic, and starts nothing until asked', async () => {
    mockUseDocumentCall.mockReturnValue(fakeCall({ selfRevoked: true }));
    const { rerender } = render(tree());
    const granted = fakeCall();
    mockUseDocumentCall.mockReturnValue(granted);
    rerender(tree());
    const dock = screen.getByTestId('call-dock');
    expect(reasoned(dock)).toEqual([]);
    const startButton = within(dock).getByRole('button', { name: 'Turn on camera and mic' });
    expect(granted.startPublishing).not.toHaveBeenCalled();
    // The mic button starts publishing rather than toggling a mic that is not there.
    await act(async () => { fireEvent.click(within(dock).getByTestId('call-dock-mic')); });
    expect(granted.startPublishing).toHaveBeenCalledTimes(1);
    expect(granted.toggleMic).not.toHaveBeenCalled();
    await waitFor(() => expect(within(dock).queryByRole('button', { name: 'Turn on camera and mic' })).not.toBeInTheDocument());
    expect(startButton).not.toBeInTheDocument();
  });

  it('a healthy call names no reason and offers nothing', () => {
    mockUseDocumentCall.mockReturnValue(fakeCall());
    render(tree());
    const dock = screen.getByTestId('call-dock');
    expect(reasoned(dock)).toEqual([]);
    expect(within(dock).queryByRole('button', { name: 'Turn on camera and mic' })).not.toBeInTheDocument();
    expect(toast).not.toHaveBeenCalled();
  });
});

describe('document call — the host’s publish control', () => {
  it('a view-only person reads View only; the host allows them to publish again, after confirming', async () => {
    const call = fakeCall({ isHost: true, bobRevoked: true });
    mockUseDocumentCall.mockReturnValue(call);
    render(tree());
    expect(within(screen.getByTestId('call-person-status-bob')).getByText('View only')).toBeInTheDocument();
    expect(within(screen.getByTestId('call-dock')).getByLabelText(/Bob, view only/)).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'More for Bob' }));
    fireEvent.click(await screen.findByRole('menuitem', { name: /Allow to publish/ }));
    const dialog = await screen.findByRole('dialog', { name: 'Let Bob publish again?' });
    fireEvent.click(within(dialog).getByRole('button', { name: 'Allow to publish' }));
    await waitFor(() => expect(call.grantPublish).toHaveBeenCalledWith('bob'));
    await waitFor(() => expect(toast).toHaveBeenCalledWith('Bob can turn their camera and mic back on', { type: 'success' }));
  });

  it('the host makes someone view only; a 403 is shown and the action goes away', async () => {
    const call = fakeCall({ isHost: true, refuse: true });
    mockUseDocumentCall.mockReturnValue(call);
    render(tree());
    fireEvent.click(screen.getByRole('button', { name: 'More for Bob' }));
    fireEvent.click(await screen.findByRole('menuitem', { name: /Make view only/ }));
    fireEvent.click(within(await screen.findByRole('dialog', { name: 'Make Bob view only?' })).getByRole('button', { name: 'Make view only' }));
    await waitFor(() => expect(call.revokePublish).toHaveBeenCalledWith('bob'));
    await waitFor(() => expect(toast).toHaveBeenCalledWith('Only the host can change who may publish', { type: 'error' }));
    fireEvent.click(screen.getByRole('button', { name: 'More for Bob' }));
    await screen.findByRole('menu');
    expect(screen.queryByRole('menuitem', { name: /Make view only/ })).not.toBeInTheDocument();
  });

  it('no publish action on your own row, nor for anyone when you are not the host', async () => {
    mockUseDocumentCall.mockReturnValue(fakeCall({ isHost: true }));
    const { unmount } = render(tree());
    fireEvent.click(screen.getByRole('button', { name: 'More for Connor' }));
    await screen.findByRole('menu');
    expect(screen.queryByRole('menuitem', { name: /Make view only/ })).not.toBeInTheDocument();
    unmount();
    // The first call left a resume record; this tab is not rejoining it.
    window.sessionStorage.clear();

    mockUseDocumentCall.mockReturnValue(fakeCall());
    render(tree());
    // Bob's ⋯ still has its own items (mute for me, follow); none is a publish change.
    fireEvent.click(screen.getByRole('button', { name: 'More for Bob' }));
    await screen.findByRole('menu');
    expect(screen.queryByRole('menuitem', { name: /Make view only|Allow to publish/ })).not.toBeInTheDocument();
  });
});
