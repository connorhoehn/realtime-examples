// frontend/src/components/hangout/IncomingCallToast.tsx
//
// App-shell-mounted listener that surfaces incoming hangout invitations as a
// Slack-Huddles-style banner in the top-right. Clicking Join opens the
// HangoutOverlay via the parent (parent passes onJoin), passing through the
// invite's `lobbyName` and `callerId` so the joiner lands in the same room
// the caller initiated (broadcast OR direct DM).

import { useCallback, useEffect, useRef } from 'react';
import { CallStartedBanner } from '@connorhoehn/ui-components/video';
import { useIncomingCalls } from '../../hooks/useIncomingCalls';
import type { GatewayMessage } from '../../types/gateway';

export interface IncomingCallToastProps {
  /** Gateway message-bus registrar. */
  onMessage: (handler: (msg: GatewayMessage) => void) => () => void;
  /** Gateway send fn — used to emit `action:'declined'` back to the caller
   * when the user dismisses a targeted invite. Without this the caller has
   * no way to know the callee said no (they'd wait for the ring timeout). */
  sendMessage: (msg: Record<string, unknown>) => void;
  /** Local user's id — filters out self-invites + determines "targeted" framing. */
  localUserId: string | null;
  /** Called when the user clicks Join. Parent should open HangoutOverlay
   * with this lobbyName (so findOrCreate puts the joiner in the SAME SFU
   * channel as the caller, regardless of whether it's a broadcast hangout
   * or a direct DM). */
  onJoin: (lobbyName: string) => void;
}

/**
 * Returns true when the user has asked the OS / browser to minimize motion.
 * We piggy-back on that signal to also suppress the audible ringtone — users
 * who opt out of motion typically also want quieter UI. This is conservative
 * (no separate "prefers-reduced-sound" media query exists yet in 2026).
 */
function prefersReducedMotion(): boolean {
  if (typeof window === 'undefined' || !window.matchMedia) return false;
  try {
    return window.matchMedia('(prefers-reduced-motion: reduce)').matches;
  } catch {
    return false;
  }
}

/**
 * Plays a two-tone ringtone via WebAudio that loops while the returned
 * `stop` is uncalled. Pure JS — no asset / base64 blob. We use oscillators
 * because a 2s WAV at 44.1kHz is ~350KB even base64-encoded and bloats the
 * bundle for a feature most users never trigger.
 *
 * Returns a stop fn that tears down the graph idempotently.
 */
function startRingtone(): () => void {
  const Ctx = (window.AudioContext || (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext);
  if (!Ctx) return () => {};
  let ctx: AudioContext | null;
  try {
    ctx = new Ctx();
  } catch {
    return () => {};
  }
  // Some browsers suspend until user gesture — best effort resume.
  if (ctx.state === 'suspended') {
    void ctx.resume().catch(() => {});
  }

  let stopped = false;
  let loopTimer: ReturnType<typeof setTimeout> | null = null;

  const playOneCycle = () => {
    if (stopped || !ctx) return;
    const now = ctx.currentTime;
    // Two-tone "calling" cue — A4 then E5, 250ms each with a brief gap,
    // then ~1s silence before the next cycle (~1.6s loop period).
    const tones: Array<{ freq: number; start: number; dur: number }> = [
      { freq: 440, start: now, dur: 0.28 },
      { freq: 660, start: now + 0.32, dur: 0.28 },
    ];
    for (const { freq, start, dur } of tones) {
      const osc = ctx.createOscillator();
      const gain = ctx.createGain();
      osc.type = 'sine';
      osc.frequency.value = freq;
      // Soft attack/release so it sounds polite, not a beep.
      gain.gain.setValueAtTime(0, start);
      gain.gain.linearRampToValueAtTime(0.18, start + 0.02);
      gain.gain.linearRampToValueAtTime(0, start + dur);
      osc.connect(gain).connect(ctx.destination);
      osc.start(start);
      osc.stop(start + dur + 0.02);
    }
    // Schedule next cycle ~1.6s out so we don't overlap.
    loopTimer = setTimeout(playOneCycle, 1600);
  };
  playOneCycle();

  return () => {
    stopped = true;
    if (loopTimer) {
      clearTimeout(loopTimer);
      loopTimer = null;
    }
    if (ctx) {
      // close() is async; we don't await — graph is silent already because
      // every oscillator has its own short lifetime.
      void ctx.close().catch(() => {});
      ctx = null;
    }
  };
}

export function IncomingCallToast({ onMessage, sendMessage, localUserId, onJoin }: IncomingCallToastProps) {
  const { current, dismiss, accept } = useIncomingCalls({ onMessage, localUserId });

  // Audible ring: only for targeted invites (broadcast/ambient is silent —
  // would be a notification nightmare in a busy channel). Loops while
  // `current` exists, cleans up on accept / dismiss / TTL expiry / unmount.
  const stopRingRef = useRef<(() => void) | null>(null);
  useEffect(() => {
    // Stop any previous tone first — covers the case where `current` swaps
    // to a different invite without going through null.
    if (stopRingRef.current) {
      stopRingRef.current();
      stopRingRef.current = null;
    }
    if (!current || !current.targeted) return;
    // Accessibility: skip the audible cue if the user has reduced-motion on.
    if (prefersReducedMotion()) return;
    stopRingRef.current = startRingtone();
    return () => {
      if (stopRingRef.current) {
        stopRingRef.current();
        stopRingRef.current = null;
      }
    };
    // We key on callId (not the whole object) so re-render-induced object
    // identity changes don't restart the ringtone.
  }, [current?.callId, current?.targeted]); // eslint-disable-line react-hooks/exhaustive-deps

  const handleDismiss = useCallback(() => {
    // Notify the caller — but only for targeted invites where someone is
    // actually waiting for an answer. Broadcast/ambient invites have no
    // single counterparty to inform.
    if (current?.targeted) {
      try {
        sendMessage({
          service: 'call',
          action: 'declined',
          callId: current.callId,
          // Route back to the original caller's tabs (1-element list —
          // even in group calls the decline goes only to the caller).
          targetUserIds: [current.callerId],
          callerId: localUserId,
          lobbyName: current.lobbyName,
        });
      } catch (_) { /* fire-and-forget */ }
    }
    dismiss();
  }, [current, sendMessage, localUserId, dismiss]);

  if (!current) return null;

  return (
    <div
      data-testid="incoming-call-toast"
      data-call-id={current.callId}
      data-caller-id={current.callerId}
      data-targeted={current.targeted ? 'true' : 'false'}
      style={{
        position: 'fixed',
        top: 16,
        right: 16,
        zIndex: 10000,
        maxWidth: 360,
      }}
    >
      <CallStartedBanner
        callerName={current.callerName}
        // 'calling' for targeted 1:1 invites; 'started' for ambient
        // broadcast hangouts. Same banner component, different copy.
        mode={current.targeted ? 'calling' : 'started'}
        context={current.targeted ? undefined : 'hangout'}
        // CRITICAL: disable the banner's own auto-expire. It fires
        // onDismiss on expiry, which would be misinterpreted by the caller
        // as an explicit decline. The hook's ttlMs is the single source of
        // truth — when it elapses, `current` flips to null and the toast
        // unmounts silently.
        autoExpireSec={0}
        onJoin={() => {
          // Tell the caller we accepted — without this, the caller's
          // HangoutOverlay stays on the "Calling ..." overlay forever
          // because nothing tells it the callee joined until LVS
          // produces the first remote track, which can take 5-15s
          // (or never, if WHEP retries blow out). The gateway's
          // CallService fans this out to all the caller's tabs.
          try {
            sendMessage({
              service: 'call',
              action: 'accepted',
              callId: current.callId,
              callerId: localUserId,
              targetUserIds: [current.callerId],
              lobbyName: current.lobbyName,
            });
          } catch (_) { /* fire-and-forget — caller's overlay will still clear when LVS media arrives */ }
          accept();
          onJoin(current.lobbyName);
        }}
        onDismiss={handleDismiss}
      />
    </div>
  );
}
