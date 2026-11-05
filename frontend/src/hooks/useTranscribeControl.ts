// frontend/src/hooks/useTranscribeControl.ts
//
// The toolbar's Transcribe button talks to voice capture through THIS seam
// and nothing else. It owns the toggle semantics the toolbar needs (one
// click starts, the next stops) on top of the press/release API the real
// capture hook exposes, and it owns where a finished remark goes.
//
// The hook self-serves its dependencies from context rather than having them
// threaded down as props: the auth token from IdentityContext, the socket bus
// from WebSocketContext, the route from the router. That keeps the seam
// exactly one hook wide — `CallToolbarControls` still calls
// `useTranscribeControl()` with no arguments, and nothing about the toolbar
// knows that a microphone exists.
//
// Data path, all of which is real:
//
//   press -> getUserMedia -> AudioWorklet -> 16 kHz s16le
//         -> POST /api/voice-capture/pcm (vite proxies to platform-api)
//         -> live-captions sidecar -> Redis -> gateway caption-relay
//         -> `caption` frames on our WS channel -> re-aggregated transcript
//         -> attached to the section the context ladder latched at the press
//
// The honesty property, which predates this file and survives it: never
// render a "listening" affordance that is not backed by a live microphone
// track. `micActive` comes straight from the capture hook, where it reads the
// track's own readyState.

import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useLocation } from 'react-router';
import {
  useVoiceCapture,
  attachTranscriptAsComment,
  type TranscriptReadyEvent,
} from '@connorhoehn/realtime-modules/client/voice';
import { useToast } from '@connorhoehn/ui-components/shared';
import { useWebSocketContext } from '../contexts/WebSocketContext';
import { useOptionalIdentity } from '../contexts/IdentityContext';
import { buildCaptureSample } from '../lib/captureContext';
import { buildDictationSample } from '../voice/canvasContextSource';
import { PLATFORM_API_URL } from '../utils/platformApi';

/** Mirrors realtime-modules' VoiceCaptureState verbatim. */
/**
 * Where platform-api looks for the transcriber, and how to bring one up.
 *
 * Mirrors `sidecarUrl()` in platform-api's routes/voiceCapture.ts and the
 * host-mode "Run it" section of live-video-streaming/services/live-captions/
 * README.md. Exported so the toast copy is asserted against the same strings
 * the toast shows, not a paraphrase of them.
 */
export const LIVE_CAPTIONS_ENV_VAR = 'LIVE_CAPTIONS_URL';
export const LIVE_CAPTIONS_DEFAULT_URL = 'http://host.docker.internal:3915';
export const LIVE_CAPTIONS_START_COMMAND =
  'cd live-video-streaming/services/live-captions && .venv/bin/python -m src.server';
export const LIVE_CAPTIONS_UNAVAILABLE_MESSAGE =
  'Live transcription needs the Whisper captions service — the live-captions sidecar '
  + `(platform-api’s ${LIVE_CAPTIONS_ENV_VAR}, default ${LIVE_CAPTIONS_DEFAULT_URL}) isn’t reachable. `
  + `Start it, or point ${LIVE_CAPTIONS_ENV_VAR} at a running one, then try again.`;

async function copyStartCommand(): Promise<boolean> {
  try {
    if (typeof navigator === 'undefined' || !navigator.clipboard?.writeText) return false;
    await navigator.clipboard.writeText(LIVE_CAPTIONS_START_COMMAND);
    return true;
  } catch {
    return false;
  }
}

export type VoiceCaptureState =
  | 'unsupported'
  | 'idle'
  | 'starting'
  | 'listening'
  | 'transcribing'
  | 'error';

export interface TranscribeControl {
  /**
   * False when capture cannot run end to end — no auth token, or the socket
   * is down so transcripts would have nowhere to arrive. The button stays
   * visible and keeps its shortcut; it says why instead of pretending to
   * record. Never render a "listening" affordance when this is false.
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

export interface TranscribeControlOptions {
  /**
   * Where a finished utterance goes INSTEAD of becoming a comment — a text
   * field's push-to-talk (the comment reply box, WS-J lane B). Same capture,
   * health check and error reporting as the header's Transcribe; only the sink
   * differs. Absent: the header's behaviour (attach as a comment).
   */
  onText?: (text: string) => void;
}

export function useTranscribeControl(options: TranscribeControlOptions = {}): TranscribeControl {
  const onTextRef = useRef(options.onText);
  onTextRef.current = options.onText;
  const { toast } = useToast();
  const { sendMessage, onMessage, connectionState } = useWebSocketContext();
  const identity = useOptionalIdentity();
  const { pathname } = useLocation();

  const idToken = identity?.idToken ?? null;

  // `useVoiceCapture` re-latches its subscription when these identities
  // change, so both must be stable across renders.
  // ── which sampler answers "what was on screen" ────────────────────────
  //
  // There are two document shapes and they report focus by opposite means.
  //
  //   CANVAS   One continuous body, no section nodes. Nothing can call
  //            `reportFocusedSection` because there are no sections to name,
  //            so `buildCaptureSample` could only ever return the ROUTE —
  //            tier 'route' -> confidence 'low' -> attachState 'inbox'. Every
  //            spoken remark on a canvas document landed in the inbox,
  //            attached to nothing. `buildDictationSample` reads the live
  //            selection off the registered editor instead and reaches tier
  //            'selection' / confidence 'exact', the only rung that attaches.
  //
  //   SECTION  A list of section editors, each of which DOES report itself
  //            through `reportFocusedSection`. The canvas sampler knows
  //            nothing about them and would degrade those pages to route
  //            grain — trading one bug for the other.
  //
  // So: ask the canvas sampler first and take its answer when it has one,
  // otherwise fall back. This is a strict superset of the old behaviour —
  // `buildDictationSample` only returns better-than-route when a canvas
  // editor is registered AND its documentId matches the route, and on every
  // other page both samplers agree.
  const sampleContext = useCallback(() => {
    const canvas = buildDictationSample(pathname);
    if (canvas.selection || canvas.focusedSection) return canvas;
    return buildCaptureSample(pathname);
  }, [pathname]);
  const subscribe = useCallback(
    (handler: (msg: unknown) => void) => onMessage(handler as never),
    [onMessage],
  );

  // ── where a finished remark goes ──────────────────────────────────────
  // One sink, deliberately: attach it as a comment on the section the ladder
  // latched at the press. The capture hook also publishes every utterance to
  // `subscribeTranscripts`, so other lanes can consume the same event without
  // going through here.
  const onTranscript = useCallback(
    async (event: TranscriptReadyEvent) => {
      if (event.outcome === 'cancelled') return;
      if (!idToken) return;

      // Report the two "we heard you but produced nothing" cases distinctly.
      // 'lost' means audio our own gate scored as speech went in and no
      // transcript came back — a dropped ASR window, not silence.
      if (event.outcome === 'lost') {
        toast('Didn’t get that back from the transcriber — try again.', { type: 'error' });
        return;
      }
      if (!event.text.trim()) {
        toast('Didn’t hear anything.', { type: 'info' });
        return;
      }
      if (onTextRef.current) {
        onTextRef.current(event.text.trim());
        return;
      }

      const result = await attachTranscriptAsComment(event, {
        apiBaseUrl: PLATFORM_API_URL,
        authToken: idToken,
      });

      if (result.attached) {
        toast(`Added as a comment: “${event.text.trim()}”`, { type: 'success', durationMs: 6000 });
        return;
      }

      // A refusal is a real outcome, not an error to swallow — the transcript
      // is still shown so the words are not simply lost.
      const why =
        result.reason === 'context-split'
          ? 'the page moved while you were talking'
          : result.reason === 'no-target' || result.reason === 'not-a-document'
            ? 'there’s nothing on this page to attach it to'
            : result.detail;
      toast(`Transcribed but not attached — ${why}: “${event.text.trim()}”`, {
        type: 'info',
        durationMs: 9000,
      });
    },
    [idToken, toast],
  );

  const capture = useVoiceCapture({
    authToken: idToken,
    sampleContext,
    onTranscript,
    subscribe,
    sendMessage,
  });

  // ── facade ────────────────────────────────────────────────────────────
  const socketReady = connectionState === 'connected';
  const connected = capture.supported && !!idToken && socketReady;

  const start = useCallback(() => {
    if (!capture.supported) {
      toast('This browser can’t capture audio (needs a secure context and AudioWorklet).', {
        type: 'error',
      });
      return;
    }
    if (!idToken) {
      toast('Sign in to use voice capture.', { type: 'error' });
      return;
    }
    if (!socketReady) {
      // Without the socket the audio would still upload and transcribe, and
      // the transcript would arrive nowhere. Refuse up front rather than
      // recording into a void.
      toast('Not connected — transcripts can’t come back right now.', { type: 'error' });
      return;
    }

    // The fourth way this can be a void: the microphone works, the socket is
    // up, and the TRANSCRIBER is not running. platform-api has published
    // `/api/voice-capture/health` for exactly this distinction — "you have no
    // microphone" and "the transcriber is down" need different words in front
    // of someone who just spoke a sentence — and nothing ever called it. So a
    // user held the mic open, talked, and got a 503 per audio chunk.
    //
    // Checked at the press rather than on mount: a sidecar that starts later
    // then works without a reload, and there is no stale "unavailable" state
    // to get wrong.
    void (async () => {
      let available = false;
      try {
        const res = await fetch(`${PLATFORM_API_URL}/api/voice-capture/health`, {
          signal: AbortSignal.timeout(3000),
        });
        available = res.ok && ((await res.json()) as { available?: boolean }).available === true;
      } catch {
        available = false;
      }
      if (!available) {
        // Named after the thing that is missing, with the fix in the same
        // sentence. "The service isn't running" told a person nothing about
        // WHICH service, where platform-api looks for it, or how to start it —
        // and the start command is long enough that it belongs on the action,
        // not in the body.
        toast(LIVE_CAPTIONS_UNAVAILABLE_MESSAGE, {
          type: 'error',
          durationMs: 12_000,
          actionLabel: 'Copy start command',
          onAction: () => {
            void copyStartCommand().then((copied) => {
              if (copied) toast('Start command copied.', { type: 'success' });
              // No clipboard (insecure context, permissions): the command
              // itself is the message, for as long as it takes to read.
              else toast(LIVE_CAPTIONS_START_COMMAND, { type: 'info', durationMs: 20_000 });
            });
          },
        });
        return;
      }
      capture.start();
    })();
  }, [capture, idToken, socketReady, toast]);

  const stop = useCallback(() => {
    capture.stop();
  }, [capture]);

  const toggle = useCallback(() => {
    // Bound to the TRACK, not to `state`: if the track is live, the only
    // honest thing a second press can do is release it.
    if (capture.micActive) stop();
    else start();
  }, [capture.micActive, start, stop]);

  // Surface capture errors once each rather than silently.
  //
  // Keyed on the MESSAGE, not the Error object. Capture fails per audio chunk
  // and mints a fresh Error each time, so identity never matched and a
  // sidecar that was simply down produced one toast per chunk — a column of
  // thirteen identical "capture proxy 503" cards down the side of the screen,
  // arriving faster than they could be dismissed.
  const [reported, setReported] = useState<string | null>(null);
  useEffect(() => {
    const message = capture.error?.message ?? null;
    if (!message || message === reported) return;
    setReported(message);
    const denied = /permission|not allowed|NotAllowed/i.test(message);
    toast(
      denied ? 'Microphone permission was denied.' : `Voice capture error: ${message}`,
      { type: 'error' },
    );
    // Holding a live microphone that transcribes nothing is the worst of the
    // available states: the recording light is on, the user keeps talking, and
    // every chunk fails on arrival. Release it and let them press again once
    // whatever broke is back.
    capture.stop();
  }, [capture, capture.error, reported, toast]);

  // A fresh attempt is allowed to report a fresh failure.
  useEffect(() => {
    if (capture.micActive) setReported(null);
  }, [capture.micActive]);

  return useMemo(
    () => ({
      connected,
      supported: capture.supported,
      state: capture.state,
      micActive: capture.micActive,
      liveText: capture.liveText,
      error: capture.error,
      start,
      stop,
      toggle,
    }),
    [
      connected,
      capture.supported,
      capture.state,
      capture.micActive,
      capture.liveText,
      capture.error,
      start,
      stop,
      toggle,
    ],
  );
}
