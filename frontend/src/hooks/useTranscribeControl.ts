// frontend/src/hooks/useTranscribeControl.ts
//
// The toolbar's Transcribe button talks to voice capture through THIS seam
// and nothing else. It owns the toggle semantics the toolbar needs (one
// click starts, the next stops) on top of the press/release API the real
// capture hook exposes.
//
// ───────────────────────────────────────────────────────────────────────
// TODO(voice-capture): swap the stand-in for the real hook.
//
// `useVoiceCapture` is being built in the sibling repo
// (realtime-modules/src/client/voice/useVoiceCapture.ts) by another agent
// and is not in our pin yet. When it publishes, this file becomes:
//
//   import { useVoiceCapture } from '@connorhoehn/realtime-modules/client/voice';
//   ...
//   const capture = useVoiceCapture({
//     authToken: idToken,
//     sampleContext,          // what is on screen at press — latched, never re-decided
//     onUtterance,            // where a finished remark gets attached
//     subscribe: onMessage,
//     sendMessage,
//   });
//
// and everything below `// ── facade ──` stays as-is. The state names,
// `micActive`, and start/stop here are deliberately the SAME shape the real
// hook returns, so the swap is an import change and not a rewrite.
//
// Deliberately NOT done here: the audio pipeline itself (getUserMedia,
// AudioWorklet, PCM framing, the sidecar POST). That is the other agent's
// work and duplicating it would give us two capture paths to reconcile.
// ───────────────────────────────────────────────────────────────────────

import { useCallback, useMemo, useState } from 'react';
import { useToast } from '../components/shared/ToastProvider';

/** Mirrors realtime-modules' VoiceCaptureState verbatim. */
export type VoiceCaptureState =
  | 'unsupported'
  | 'idle'
  | 'starting'
  | 'listening'
  | 'transcribing'
  | 'error';

export interface TranscribeControl {
  /**
   * False while the capture pipeline is not wired up. The button stays
   * visible and keeps its shortcut — it just says so instead of pretending
   * to record. Never render a "listening" affordance when this is false.
   */
  connected: boolean;
  /** Secure context + getUserMedia + AudioWorklet present in this browser. */
  supported: boolean;
  state: VoiceCaptureState;
  /**
   * True ONLY while a microphone track is genuinely live. The listening
   * indicator binds to this, never to `state`, so our dot can never claim
   * to be off while the OS mic indicator is on.
   */
  micActive: boolean;
  /** Partial transcript of the utterance in flight, for a live hint. */
  liveText: string;
  error: Error | null;
  start: () => void;
  stop: () => void;
  /** What the button and the keyboard shortcut both call. */
  toggle: () => void;
}

/**
 * Browser capability probe. This part is honest today — it is the same
 * check `isVoiceCaptureSupported()` makes — so an unsupported browser
 * disables the button for a real reason rather than a placeholder one.
 */
function probeSupport(): boolean {
  if (typeof window === 'undefined') return false;
  if (!window.isSecureContext) return false;
  if (!navigator.mediaDevices?.getUserMedia) return false;
  if (typeof AudioContext === 'undefined') return false;
  return true;
}

export function useTranscribeControl(): TranscribeControl {
  const { toast } = useToast();
  const supported = useMemo(probeSupport, []);

  // ── stand-in state ────────────────────────────────────────────────────
  // Replaced wholesale by the real hook's return value. Kept minimal on
  // purpose: there is nothing to hold here that the pipeline won't own.
  const [state] = useState<VoiceCaptureState>(supported ? 'idle' : 'unsupported');
  const connected = false; // TODO(voice-capture): drops out with the import swap.

  const notConnected = useCallback(() => {
    toast(
      'Voice capture isn’t connected in this build yet — the Transcribe button and its shortcut are wired and will start working the moment the capture hook ships.',
      { type: 'info', durationMs: 6000 },
    );
  }, [toast]);

  // ── facade ────────────────────────────────────────────────────────────
  const start = useCallback(() => {
    if (!supported) {
      toast('This browser can’t capture audio (needs a secure context and AudioWorklet).', {
        type: 'error',
      });
      return;
    }
    notConnected();
  }, [supported, toast, notConnected]);

  const stop = useCallback(() => {
    if (!connected) return;
    /* real: capture.stop() */
  }, [connected]);

  const micActive = connected && (state === 'listening' || state === 'starting');

  const toggle = useCallback(() => {
    if (micActive) stop();
    else start();
  }, [micActive, start, stop]);

  return useMemo(
    () => ({
      connected,
      supported,
      state,
      micActive,
      liveText: '',
      error: null,
      start,
      stop,
      toggle,
    }),
    [connected, supported, state, micActive, start, stop, toggle],
  );
}
