// frontend/src/pages/__tests__/HangoutDemoPage.publish-control.test.tsx
//
// The hangout demo on realtime-modules' useLVSHangout: a participant the host
// made view-only keeps the call, their controls are disabled with the reason
// and they are told; after a grant "Turn on camera and mic" (or the mic
// button) calls startPublishing, never on its own; other view-only people are
// marked on their tiles (WrappedLVSHangoutLayout's accessFor); a final stage
// close replaces the stage with why.
//
// The real MediaControlsBar, CallNoticePill and EmptyState; the tile grid
// (which opens its own subscription) is stubbed to show what it is given.

import { describe, it, expect, vi, afterEach } from 'vitest';
import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import React from 'react';

const toast = vi.fn();
vi.mock('@connorhoehn/ui-components/shared', async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  useToastOptional: () => ({ toast }),
}));

vi.mock('@connorhoehn/ui-components/integrations/realtime-modules', () => ({
  WrappedLVSHangoutLayout: ({ accessFor, overlay }: {
    accessFor?: (key: string) => string | undefined;
    overlay?: (state: { connectionState: string; error: string | null; remoteCount: number; participantCount: number }) => React.ReactNode;
  }) => (
    <section aria-label="Tiles">
      <p>{`Bob: ${accessFor?.('bob') ?? 'full access'}`}</p>
      <p>{`Alice: ${accessFor?.('alice') ?? 'full access'}`}</p>
      {overlay?.({ connectionState: 'connected', error: null, remoteCount: 2, participantCount: 3 })}
    </section>
  ),
}));

const mockUseLVSHangout = vi.fn();
/** The LVS config the hook found in context (the real `useLVSContext`, which throws outside an LVSProvider). */
let lvsConfigSeen: { baseUrl: string; getAuthToken: () => unknown } | null = null;
vi.mock('@connorhoehn/realtime-modules/client/video', async (importOriginal) => {
  const actual = await importOriginal<Record<string, unknown> & { useLVSContext: () => { baseUrl: string; getAuthToken: () => unknown } }>();
  return {
    ...actual,
    useLVSHangout: () => {
      lvsConfigSeen = actual.useLVSContext();
      return mockUseLVSHangout();
    },
  };
});

const endCall = vi.fn();
vi.mock('../../hooks/useVideoCall', () => ({
  useVideoCall: () => ({
    callState: 'active', sessionId: 'sess-1', stageToken: 'tok', participantId: 'me-pid', userId: 'me',
    error: null, startCall: vi.fn(), endCall,
  }),
}));
vi.mock('../../hooks/useStageTokenProvider', () => ({
  useStageTokenProvider: () => ({ getAuthToken: () => 'tok', refusal: null }),
}));
vi.mock('../../contexts/IdentityContext', () => ({
  useIdentityContext: () => ({ idToken: 'id-tok', displayName: 'Me', userId: 'me' }),
}));
vi.mock('../../contexts/WebSocketContext', () => ({
  useWebSocketContext: () => ({ sendMessage: vi.fn() }),
}));

import { HangoutDemoPage } from '../HangoutDemoPage';

const REASON = 'The host made you view-only';

function hook(over: { selfRevoked?: boolean; bobRevoked?: boolean; terminated?: unknown } = {}) {
  const selfRevoked = over.selfRevoked ?? false;
  const p = (userId: string, isLocal: boolean, publishRevoked: boolean) => ({
    participantId: `${userId}-pid`, displayName: userId, userId, isLocal, streams: [],
    hasAudio: true, hasVideo: true, publishRevoked,
  });
  return {
    participants: [p('me', true, selfRevoked), p('bob', false, over.bobRevoked ?? false), p('alice', false, false)],
    isJoined: true,
    isScreenSharing: false,
    connectionState: 'connected',
    error: null,
    canPublish: !selfRevoked,
    publishRevoked: selfRevoked,
    publishRevokedReason: selfRevoked ? 'quiet please' : null,
    startPublishing: vi.fn().mockResolvedValue(true),
    terminated: over.terminated ?? null,
    toggleMute: vi.fn(),
    toggleCamera: vi.fn(),
    startScreenShare: vi.fn(),
    stopScreenShare: vi.fn(),
    leave: vi.fn(),
  };
}

afterEach(() => {
  cleanup();
  mockUseLVSHangout.mockReset();
  lvsConfigSeen = null;
  toast.mockReset();
  endCall.mockReset();
});

describe('HangoutDemoPage — LVS configuration', () => {
  // realtime-modules' hooks read realtime-modules' LVSProvider; the app root
  // mounts lvs-react's. Without the page's own provider the publisher threw
  // "useLVSPublisher requires <LVSProvider>" and nothing connected.
  it('gives the hangout hooks the SFU base URL and the stage-token provider', () => {
    mockUseLVSHangout.mockReturnValue(hook());
    render(<HangoutDemoPage />);
    expect(lvsConfigSeen?.baseUrl).toMatch(/^https?:\/\//);
    expect(lvsConfigSeen?.getAuthToken()).toBe('tok');
  });
});

describe('HangoutDemoPage — publish control', () => {
  it('view-only: the call stays up, the controls say why, and the user is told', () => {
    const h = hook({ selfRevoked: true });
    mockUseLVSHangout.mockReturnValue(h);
    render(<HangoutDemoPage />);
    const controls = screen.getAllByRole('button', { description: REASON });
    expect(controls).toHaveLength(3);
    for (const c of controls) {
      expect(c).toHaveAttribute('aria-disabled', 'true');
      fireEvent.click(c);
    }
    expect(h.toggleMute).not.toHaveBeenCalled();
    expect(h.startScreenShare).not.toHaveBeenCalled();
    expect(screen.getByText('The host made you view-only: quiet please. You can still watch and listen.')).toBeInTheDocument();
    expect(toast).toHaveBeenCalledWith(expect.stringMatching(/You can still watch and listen/), { type: 'warning' });
    expect(h.leave).not.toHaveBeenCalled();
  });

  it('after a grant offers Turn on camera and mic; the mic button starts publishing, nothing starts on its own', async () => {
    mockUseLVSHangout.mockReturnValue(hook({ selfRevoked: true }));
    const { rerender } = render(<HangoutDemoPage />);
    const granted = hook();
    mockUseLVSHangout.mockReturnValue(granted);
    rerender(<HangoutDemoPage />);
    expect(screen.queryAllByRole('button', { description: REASON })).toHaveLength(0);
    expect(screen.getByRole('button', { name: 'Turn on camera and mic' })).toBeInTheDocument();
    expect(granted.startPublishing).not.toHaveBeenCalled();
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Unmute microphone' })); });
    expect(granted.startPublishing).toHaveBeenCalledTimes(1);
    expect(granted.toggleMute).not.toHaveBeenCalled();
  });

  it('marks the participants LVS reports view-only on the tiles', () => {
    mockUseLVSHangout.mockReturnValue(hook({ bobRevoked: true }));
    render(<HangoutDemoPage />);
    const tiles = screen.getByRole('region', { name: 'Tiles' });
    expect(within(tiles).getByText('Bob: view-only')).toBeInTheDocument();
    expect(within(tiles).getByText('Alice: full access')).toBeInTheDocument();
  });

  it('a final stage close replaces the stage with why, and Back leaves', () => {
    const h = hook({ terminated: { outcome: 'kicked', code: 4410, reason: null } });
    mockUseLVSHangout.mockReturnValue(h);
    render(<HangoutDemoPage />);
    expect(screen.getByText('You were removed from the call')).toBeInTheDocument();
    expect(screen.getByText('You were removed from this call.')).toBeInTheDocument();
    expect(screen.queryByRole('region', { name: 'Tiles' })).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Back to the demo' }));
    expect(h.leave).toHaveBeenCalledTimes(1);
    expect(endCall).toHaveBeenCalledTimes(1);
  });
});
