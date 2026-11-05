// frontend/src/components/hangout/IncomingCallToast.tsx
//
// App-shell-mounted listener that surfaces incoming hangout invitations as a
// Slack-Huddles-style banner in the top-right. Clicking Join opens the
// HangoutOverlay via the parent (parent passes onJoin), passing through the
// invite's `lobbyName` and `callerId` so the joiner lands in the same room
// the caller initiated (broadcast OR direct DM).

import { useCallback, useEffect, useRef } from 'react';
import { Button } from '@connorhoehn/ui-components/shared';
import { CallStartedBanner } from '@connorhoehn/ui-components/video';
import { useIncomingCalls } from '../../hooks/useIncomingCalls';
import type { GatewayMessage } from '../../types/gateway';
import type { CallForwarding } from '../../hooks/useCallForwarding';
import { isDocumentCallInvite } from '../doc-editor/call/documentCallModel';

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
  /** `callId` is the invite's: joining under it keeps one call id for the
   *  whole call, so the gateway sees a callee's leave (and a group call can
   *  end — its card with it). */
  onJoin: (lobbyName: string, callId?: string) => void;
  /** True while the user is already in a call. Turns a targeted invite
   *  into the BUSY variant: no ringtone, distinct chrome, and Switch /
   *  Decline instead of Join. Before this the second invite rendered as
   *  an ordinary toast whose Join button did nothing at all — the user
   *  stayed in the old call and the new caller was never told. */
  inCall?: boolean;
  /** This person's forwarding rule. `dnd` and `forward` decline a targeted
   *  invite at once, silently, telling the caller why — the gateway relays
   *  invites verbatim, so the callee's own client is the only place the
   *  rule can be applied. */
  forwarding?: CallForwarding;
  /** "Drop the call I'm in and take this one." Parent leaves the current
   *  call properly (so the people in it are told) and then opens the new
   *  lobby. Required for the busy variant's Switch button to be honest. */
  onSwitch?: (lobbyName: string) => void;
  /** Someone admitted a knock we sent — join their lobby immediately. */
  onAdmitted?: (lobbyName: string) => void;
  /** Lets the knocker into a private call before the admit goes out: a
   *  `dm:` lobby admits the people it names, so a third person is recorded
   *  as a guest of the live call first (utils/callAdmission.ts). Resolve
   *  false and the admit is not sent (the knocker could not get in); the
   *  knock stays on screen so Admit can be tried again. Absent = no grant. */
  admitGuest?: (lobbyName: string, userId: string) => Promise<boolean>;
  /** A ring aged out unanswered — parent leaves a missed-call trace. */
  onMissed?: (callerName: string) => void;
  /** Our own display name — stamped on the admit-invite so the knocker's
   *  "you were let in by X" copy isn't a raw user id. */
  localDisplayName?: string;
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

// Module-level singleton AudioContext. Safari (and to a lesser extent
// Chrome) enforces a HARD per-page cap of 6 simultaneous AudioContexts;
// once exceeded, `new AudioContext()` throws — silently breaking every
// future ring. Previously each `startRingtone()` call minted a fresh
// context and best-effort `ctx.close().catch(() => {})` on stop. Close
// is async and we void'd the promise, so on rapid invite churn (caller
// cancels + re-rings, or two callers within ~100ms) the previous
// context wasn't closed yet when the next one was constructed —
// accumulating against Safari's cap until subsequent rings rejected.
//
// Fix: reuse one context per page. Construct lazily (so SSR / non-WebAudio
// envs don't crash at module-load) and only re-construct if the previous
// one entered the `'closed'` state (which we never trigger ourselves now,
// but the browser may close it under tab-discard / memory pressure).
// Oscillators have short lifetimes so stopping the loop without closing
// the context leaves nothing audible — the graph naturally goes silent.
let sharedAudioContext: AudioContext | null = null;
function getSharedAudioContext(): AudioContext | null {
  const Ctx = (window.AudioContext || (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext);
  if (!Ctx) return null;
  if (sharedAudioContext && sharedAudioContext.state !== 'closed') {
    return sharedAudioContext;
  }
  try {
    sharedAudioContext = new Ctx();
  } catch {
    sharedAudioContext = null;
    return null;
  }
  return sharedAudioContext;
}

/** TEST-ONLY: reset the module-level AudioContext singleton between tests
 * so each `describe` block starts from a clean slate. Not part of any
 * public API — vitest imports it via relative path. */
export function __resetSharedAudioContextForTests(): void {
  sharedAudioContext = null;
}

/**
 * Plays a two-tone ringtone via WebAudio that loops while the returned
 * `stop` is uncalled. Pure JS — no asset / base64 blob. We use oscillators
 * because a 2s WAV at 44.1kHz is ~350KB even base64-encoded and bloats the
 * bundle for a feature most users never trigger.
 *
 * Returns a stop fn that tears down the graph idempotently. The
 * AudioContext is NOT closed — it's a module-level singleton shared
 * across rings (see getSharedAudioContext comment).
 */
function startRingtone(): () => void {
  const ctx = getSharedAudioContext();
  if (!ctx) return () => {};
  // Some browsers suspend until user gesture — best effort resume.
  if (ctx.state === 'suspended') {
    void ctx.resume().catch(() => {});
  }

  let stopped = false;
  let loopTimer: ReturnType<typeof setTimeout> | null = null;
  // Track live oscillators so stop() can cut them off immediately
  // instead of waiting for their scheduled stop time. Without this,
  // calling stop() mid-tone leaves the in-flight oscillator audible
  // until its osc.stop(start+dur+0.02) fires — up to ~300ms of trailing
  // tone after the user dismissed.
  const liveOscillators: OscillatorNode[] = [];

  const playOneCycle = () => {
    if (stopped) return;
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
      // Remove from the live list when the browser actually stops it.
      osc.onended = () => {
        const idx = liveOscillators.indexOf(osc);
        if (idx !== -1) liveOscillators.splice(idx, 1);
      };
      liveOscillators.push(osc);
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
    // Cut any in-flight oscillators immediately. We DON'T close the
    // shared context — see getSharedAudioContext comment.
    for (const osc of liveOscillators.splice(0)) {
      try { osc.stop(); } catch { /* already stopped */ }
      try { osc.disconnect(); } catch { /* */ }
    }
  };
}

export function IncomingCallToast({
  onMessage,
  sendMessage,
  localUserId,
  forwarding,
  onJoin,
  inCall = false,
  onSwitch,
  onAdmitted,
  admitGuest,
  onMissed,
  localDisplayName,
}: IncomingCallToastProps) {
  const handleAdmitted = useCallback(
    (info: { lobbyName: string }) => { if (info.lobbyName) onAdmitted?.(info.lobbyName); },
    [onAdmitted],
  );
  const handleExpired = useCallback(
    (call: { callerName: string; targeted: boolean; kind: string }) => {
      if (call.targeted && call.kind === 'invite') onMissed?.(call.callerName);
    },
    [onMissed],
  );
  // A document review rings through its own popover under the toolbar's Call
  // button (SPEC §2.5, `IncomingDocumentCallPopover`); the banner keeps DM and
  // room invites. Filtered at the bus so the queue never holds one.
  const onMessageWithoutDocumentCalls = useCallback(
    (handler: (msg: GatewayMessage) => void) => onMessage((msg) => { if (!isDocumentCallInvite(msg)) handler(msg); }),
    [onMessage],
  );
  const { current, dismiss, accept } = useIncomingCalls({
    onMessage: onMessageWithoutDocumentCalls,
    localUserId,
    onAdmitted: handleAdmitted,
    onExpired: handleExpired,
  });

  // A knock is a request to be let in, not a phone call — and a second
  // call arriving while you're mid-conversation must not blast a
  // ringtone over it. Both render as quiet, visually distinct toasts.
  const isKnock = current?.kind === 'knock';
  const isBusyInvite = !!current && current.kind === 'invite' && current.targeted && inCall;
  const forwardRule =
    forwarding && forwarding.mode !== 'off' && !(forwarding.mode === 'forward' && !forwarding.toUserId)
      ? forwarding
      : null;
  const isAutoDeclined = !!current && current.kind === 'invite' && current.targeted && !!forwardRule;

  // Do-not-disturb / forwarding: decline before the toast is ever seen.
  // The caller gets the reason (and where to try instead) in the frame.
  const autoDeclinedRef = useRef<string | null>(null);
  // The DM call button reuses callIds across attempts, so the guard is per
  // RING, not per id: once the invite is gone, the next one is new.
  useEffect(() => {
    if (!current) autoDeclinedRef.current = null;
  }, [current]);
  useEffect(() => {
    if (!isAutoDeclined || !current || !forwardRule) return;
    if (autoDeclinedRef.current === current.callId) return;
    autoDeclinedRef.current = current.callId;
    try {
      sendMessage({
        service: 'call',
        action: 'declined',
        callId: current.callId,
        targetUserIds: [current.callerId],
        callerId: localUserId,
        lobbyName: current.lobbyName,
        reason: forwardRule.mode,
        ...(forwardRule.mode === 'forward' ? { forwardTo: forwardRule.toUserId } : {}),
      });
    } catch { /* fire-and-forget */ }
    dismiss();
  }, [isAutoDeclined, current, forwardRule, sendMessage, localUserId, dismiss]);

  // BUSY signal (2026-08-25). The caller had no way to know their callee
  // was mid-call: the "Calling…" pill just counted. Answer the moment
  // the toast renders so the caller's pill can say so — this is
  // deliberately NOT a decline; the callee may still Switch.
  const busySignalledRef = useRef<string | null>(null);
  useEffect(() => {
    if (!isBusyInvite || !current) return;
    if (busySignalledRef.current === current.callId) return;
    busySignalledRef.current = current.callId;
    try {
      sendMessage({
        service: 'call',
        action: 'user-status',
        callId: current.callId,
        callerId: localUserId,
        userId: localUserId,
        lobbyName: current.lobbyName,
        status: 'busy',
        targetUserIds: [current.callerId],
      });
    } catch { /* fire-and-forget */ }
  }, [isBusyInvite, current, sendMessage, localUserId]);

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
    // Knocks and busy-variant invites are silent by design (see above).
    if (isKnock || isBusyInvite || isAutoDeclined) return;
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
  }, [current?.callId, current?.targeted, isKnock, isBusyInvite, isAutoDeclined]); // eslint-disable-line react-hooks/exhaustive-deps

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

  if (!current || isAutoDeclined) return null;

  // ── Knock: "<name> wants to join this call" ─────────────────────────
  // Deliberately NOT the CallStartedBanner. A knock must not look like
  // an incoming call: you are not being called, you are being asked for
  // permission, and the answer verbs are Admit / Decline. Same reason
  // the button colours differ — the UX audit's core complaint was two
  // different actions wearing identical chrome.
  if (isKnock) {
    return (
      <div
        data-testid="incoming-call-toast"
        data-call-id={current.callId}
        data-caller-id={current.callerId}
        data-targeted="true"
        data-kind="knock"
        className="fixed right-4 top-4 z-[10000] max-w-[360px]"
      >
        <div
          data-testid="knock-request-toast"
          className="bg-white border border-border border-l-[3px] border-l-warning rounded-lg px-4 py-3 shadow-md min-w-[260px] flex flex-col gap-2"
        >
          <span className="text-sm text-text-primary leading-[1.35]">
            <strong className="font-semibold">{current.callerName}</strong> wants to join this call
          </span>
          <div className="flex items-center gap-2">
            <Button
              type="button"
              data-testid="knock-admit"
              variant="link"
              size="sm"
              onClick={async () => {
                const knock = current;
                if (admitGuest && !(await admitGuest(knock.lobbyName, knock.callerId))) return;
                try {
                  // Admission IS an invite — same verb, `admit: true` so
                  // the knocker's client joins straight through instead
                  // of rendering a phantom "X is calling you".
                  sendMessage({
                    service: 'call',
                    action: 'invite',
                    callId: `admit-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`,
                    callerId: localUserId,
                    callerName: localDisplayName || 'Someone',
                    lobbyName: knock.lobbyName,
                    targetUserIds: [knock.callerId],
                    admit: true,
                  });
                } catch { /* fire-and-forget */ }
                accept();
              }}
              className="text-info"
            >
              Admit
            </Button>
            <Button
              type="button"
              data-testid="knock-decline"
              variant="link"
              size="sm"
              onClick={handleDismiss}
              className="text-text-tertiary"
            >
              Decline
            </Button>
          </div>
        </div>
      </div>
    );
  }

  // ── Busy: a second call arriving while you're already in one ────────
  // The old behaviour was an ordinary "X is calling" toast whose Join
  // button silently did nothing. Either the button works or it isn't
  // there; Switch works (the parent leaves the current call first), and
  // Decline tells the caller why.
  if (isBusyInvite) {
    return (
      <div
        data-testid="incoming-call-toast"
        data-call-id={current.callId}
        data-caller-id={current.callerId}
        data-targeted="true"
        data-kind="busy"
        className="fixed right-4 top-4 z-[10000] max-w-[360px]"
      >
        <div
          data-testid="busy-invite-toast"
          className="bg-white border border-border border-l-[3px] border-l-warning rounded-lg px-4 py-3 shadow-md min-w-[260px] flex flex-col gap-2"
        >
          <span className="text-sm text-text-primary leading-[1.35]">
            <strong className="font-semibold">{current.callerName}</strong> is calling
          </span>
          <span className="text-xs text-text-secondary leading-[1.35]">
            You're already in a call. Switching will leave it.
          </span>
          <div className="flex items-center gap-2">
            <Button
              type="button"
              data-testid="busy-invite-switch"
              variant="link"
              size="sm"
              onClick={() => {
                try {
                  sendMessage({
                    service: 'call',
                    action: 'accepted',
                    callId: current.callId,
                    callerId: localUserId,
                    targetUserIds: [current.callerId],
                    lobbyName: current.lobbyName,
                  });
                } catch { /* fire-and-forget */ }
                const lobby = current.lobbyName;
                accept();
                onSwitch?.(lobby);
              }}
              className="text-info"
            >
              Switch to this call
            </Button>
            <Button
              type="button"
              data-testid="busy-invite-decline"
              variant="link"
              size="sm"
              onClick={handleDismiss}
              className="text-text-tertiary"
            >
              Decline
            </Button>
          </div>
        </div>
      </div>
    );
  }

  return (
    <div
      // Shared testid kept for spec compat; the inner wrapper carries a
      // DISTINCT id per toast kind (UX audit finding 5: the targeted
      // "X is calling" invite and the broadcast "X started a hangout"
      // notification were indistinguishable to tests + tooling).
      data-testid="incoming-call-toast"
      data-call-id={current.callId}
      data-caller-id={current.callerId}
      data-targeted={current.targeted ? 'true' : 'false'}
      data-kind="invite"
      className="fixed right-4 top-4 z-[10000] max-w-[360px]"
    >
      <div
        data-testid={current.targeted ? 'incoming-call-invite-toast' : 'hangout-started-toast'}
      >
      <CallStartedBanner
        // Key by callId: the banner keeps internal visible=false state
        // after a dismiss, so WITHOUT a remount the next queued invite
        // renders an empty toast shell (wrapper attrs but no buttons) —
        // the FIFO queue looked broken to users and e2e alike.
        key={current.callId}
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
          onJoin(current.lobbyName, current.callId);
        }}
        onDismiss={handleDismiss}
      />
      </div>
    </div>
  );
}
