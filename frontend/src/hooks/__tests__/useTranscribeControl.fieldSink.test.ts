// WS-J lane B: push-to-talk into a comment reply box. The same capture hook as
// the header's Transcribe, with the finished utterance going to the FIELD
// (`onText`) instead of becoming a comment. The capture itself is faked: a
// headless browser has no microphone, so the utterance is delivered the way
// `useVoiceCapture` delivers one — through its `onTranscript` option.

import { describe, it, expect, vi, beforeEach } from 'vitest';
import { renderHook, act } from '@testing-library/react';

const h = vi.hoisted(() => ({
  onTranscript: null as null | ((event: unknown) => Promise<void> | void),
  attach: vi.fn(),
  start: vi.fn(),
  toast: vi.fn(),
}));

vi.mock('react-router', () => ({ useLocation: () => ({ pathname: '/documents/doc-1' }) }));
vi.mock('@connorhoehn/ui-components/shared', () => ({ useToast: () => ({ toast: h.toast }) }));
vi.mock('../../contexts/WebSocketContext', () => ({
  useWebSocketContext: () => ({ sendMessage: vi.fn(), onMessage: () => () => {}, connectionState: 'connected' }),
}));
vi.mock('../../contexts/IdentityContext', () => ({ useOptionalIdentity: () => ({ idToken: 'token-1' }) }));
vi.mock('@connorhoehn/realtime-modules/client/voice', () => ({
  useVoiceCapture: (opts: { onTranscript: (event: unknown) => Promise<void> | void }) => {
    h.onTranscript = opts.onTranscript;
    return { supported: true, micActive: false, state: 'idle', liveText: '', error: null, start: h.start, stop: vi.fn() };
  },
  attachTranscriptAsComment: h.attach,
}));

import { useTranscribeControl } from '../useTranscribeControl';

const utterance = (text: string) => ({ outcome: 'final', text, captureId: 'cap-1', utteranceId: 'u-1' });

beforeEach(() => { h.attach.mockReset(); h.toast.mockReset(); h.onTranscript = null; });

describe('useTranscribeControl — a field as the sink', () => {
  it('hands the words to the field and never attaches a comment', async () => {
    const onText = vi.fn();
    renderHook(() => useTranscribeControl({ onText }));
    await act(async () => { await h.onTranscript!(utterance('  Carol owns the rollback  ')); });
    expect(onText).toHaveBeenCalledWith('Carol owns the rollback');
    expect(h.attach).not.toHaveBeenCalled();
  });

  it('silence and a lost window still say so, and put nothing in the field', async () => {
    const onText = vi.fn();
    renderHook(() => useTranscribeControl({ onText }));
    await act(async () => { await h.onTranscript!(utterance('   ')); });
    await act(async () => { await h.onTranscript!({ ...utterance('x'), outcome: 'lost' }); });
    expect(onText).not.toHaveBeenCalled();
    expect(h.toast).toHaveBeenCalledTimes(2);
  });

  it('without a sink it is still the header Transcribe: the words become a comment', async () => {
    h.attach.mockResolvedValue({ attached: true });
    renderHook(() => useTranscribeControl());
    await act(async () => { await h.onTranscript!(utterance('a remark')); });
    expect(h.attach).toHaveBeenCalledTimes(1);
  });
});
