// What the transcribe control says when the transcriber is not there.
//
// The health preflight is the one place the app finds out that the Whisper
// sidecar is down rather than the microphone or the socket. The old copy —
// "the live-captions service isn't running" — named nothing a person could
// act on. These pin the copy to the dependency (Whisper), the place
// platform-api looks (LIVE_CAPTIONS_URL, :3915), and the remedy on the action.

import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { renderHook, act, waitFor } from '@testing-library/react';

const toast = vi.fn();
const captureStart = vi.fn();

vi.mock('react-router', () => ({ useLocation: () => ({ pathname: '/documents/doc-1' }) }));
vi.mock('../../components/shared/ToastProvider', () => ({ useToast: () => ({ toast }) }));
vi.mock('../../contexts/WebSocketContext', () => ({
  useWebSocketContext: () => ({
    sendMessage: vi.fn(),
    onMessage: () => () => {},
    connectionState: 'connected',
  }),
}));
vi.mock('../../contexts/IdentityContext', () => ({
  useOptionalIdentity: () => ({ idToken: 'token-1' }),
}));
vi.mock('@connorhoehn/realtime-modules/client/voice', () => ({
  useVoiceCapture: () => ({
    supported: true,
    micActive: false,
    state: 'idle',
    liveText: '',
    error: null,
    start: captureStart,
    stop: vi.fn(),
  }),
  attachTranscriptAsComment: vi.fn(),
}));

import {
  useTranscribeControl,
  LIVE_CAPTIONS_UNAVAILABLE_MESSAGE,
  LIVE_CAPTIONS_START_COMMAND,
} from '../useTranscribeControl';

const health = (available: boolean) =>
  vi.fn().mockResolvedValue({ ok: true, json: async () => ({ available }) });

beforeEach(() => {
  toast.mockReset();
  captureStart.mockReset();
});
afterEach(() => {
  vi.unstubAllGlobals();
});

describe('useTranscribeControl — transcriber preflight', () => {
  it('names Whisper, the env var, the default port and the remedy when the sidecar is down', async () => {
    vi.stubGlobal('fetch', health(false));
    const { result } = renderHook(() => useTranscribeControl());

    act(() => result.current.start());

    await waitFor(() => expect(toast).toHaveBeenCalled());
    const [message, opts] = toast.mock.calls[0] as [string, { type: string; actionLabel?: string; onAction?: () => void }];
    expect(message).toBe(LIVE_CAPTIONS_UNAVAILABLE_MESSAGE);
    expect(message).toMatch(/Whisper/);
    expect(message).toMatch(/LIVE_CAPTIONS_URL/);
    expect(message).toMatch(/3915/);
    expect(message).toMatch(/Start it/);
    expect(opts.type).toBe('error');
    // The start command rides the action, not the body.
    expect(opts.actionLabel).toMatch(/start command/i);
    expect(typeof opts.onAction).toBe('function');
    expect(captureStart).not.toHaveBeenCalled();
  });

  it('puts the README start command on the clipboard from the action', async () => {
    vi.stubGlobal('fetch', health(false));
    const writeText = vi.fn().mockResolvedValue(undefined);
    vi.stubGlobal('navigator', { ...navigator, clipboard: { writeText } });
    const { result } = renderHook(() => useTranscribeControl());

    act(() => result.current.start());
    await waitFor(() => expect(toast).toHaveBeenCalled());
    const [, opts] = toast.mock.calls[0] as [string, { onAction: () => void }];

    await act(async () => { opts.onAction(); });
    expect(writeText).toHaveBeenCalledWith(LIVE_CAPTIONS_START_COMMAND);
    expect(LIVE_CAPTIONS_START_COMMAND).toMatch(/live-captions/);
    expect(LIVE_CAPTIONS_START_COMMAND).toMatch(/python -m src\.server/);
    await waitFor(() => expect(toast).toHaveBeenCalledTimes(2));
    expect(toast.mock.calls[1][0]).toMatch(/copied/i);
  });

  it('starts capture and says nothing when the sidecar answers', async () => {
    vi.stubGlobal('fetch', health(true));
    const { result } = renderHook(() => useTranscribeControl());

    act(() => result.current.start());

    await waitFor(() => expect(captureStart).toHaveBeenCalledTimes(1));
    expect(toast).not.toHaveBeenCalled();
  });
});
