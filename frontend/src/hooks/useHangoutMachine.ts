// frontend/src/hooks/useHangoutMachine.ts
//
// Single-source-of-truth derivation for the hangout overlay's visible
// phase. Two orthogonal hooks drive a call's lifecycle:
//   - useVideoCall.callState     — REST lifecycle ('creating' → 'joining' → 'active')
//   - useLVSHangout.connectionState — WebRTC lifecycle ('connecting' → 'connected' → ...)
//   - useLVSHangout.isJoined       — WHIP/WHEP negotiation completed
//   - useLVSHangout.error          — fatal session error from the SFU
//
// Before this hook, the overlay derived 4 separate booleans (widgetState
// ternary in two places, `failedRef`, `sessionErrorReportedRef`,
// `loggedErrorRef`) at render-time, causing race conditions like the
// recording pill rendering before WHIP completed (sessionId lands before
// media). The hook collapses all of that into one enum.

import { useMemo } from 'react';
import type { CallState } from './useVideoCall';

// Mirror useLVSHangout's connection-state union without taking a runtime
// dependency on realtime-modules' types in hot test paths.
export type HangoutConnectionState =
  | 'idle'
  | 'connecting'
  | 'connected'
  | 'reconnecting'
  | 'failed';

export type HangoutPhase =
  | 'idle'         // overlay closed or no session in flight
  | 'creating'     // platform-api is minting a session
  | 'joining'      // joining the session, fetching stage token
  | 'connecting'   // have token, WHIP/WHEP negotiating
  | 'live'         // joined; media is flowing (solo or with peers)
  | 'reconnecting' // transport hiccup, retry budget intact
  | 'failed';      // terminal: REST error OR connectionState='failed' OR session error

export interface UseHangoutMachineInput {
  /** From useVideoCall — REST lifecycle of the session. */
  callState: CallState;
  /** From useLVSHangout — transport state. Only meaningful when callState === 'active'. */
  connectionState?: HangoutConnectionState;
  /** From useLVSHangout — WHIP/WHEP completed and media is negotiated. */
  isJoined?: boolean;
  /** From useLVSHangout — fatal session error (camera/mic denied, WHIP fail). */
  sessionError?: string | null;
}

/**
 * Derive the overlay's canonical phase from the orthogonal hook outputs.
 *
 * Pure: no side effects, no state. Memoized on input identity so consumers
 * can compare prev/next phase to drive single-fire effects (e.g.
 * onSessionError must fire exactly once per failure transition).
 */
export function useHangoutMachine(input: UseHangoutMachineInput): HangoutPhase {
  const { callState, connectionState, isJoined, sessionError } = input;
  return useMemo<HangoutPhase>(() => {
    if (callState === 'idle') return 'idle';
    if (callState === 'creating') return 'creating';
    if (callState === 'joining') return 'joining';
    if (callState === 'error') return 'failed';

    // callState === 'active' — connectionState + isJoined drive the phase.
    if (sessionError) return 'failed';
    if (connectionState === 'failed') return 'failed';
    if (connectionState === 'reconnecting') return 'reconnecting';
    if (isJoined) return 'live';
    return 'connecting';
  }, [callState, connectionState, isJoined, sessionError]);
}

/**
 * Map a HangoutPhase to the `state` prop accepted by ui-components
 * `<CallWidget>`. Used by HangoutOverlay so the chrome stays in sync
 * with the machine without composing booleans at the call site.
 */
export function callWidgetStateForPhase(phase: HangoutPhase): 'idle' | 'connecting' | 'active' | 'ended' {
  switch (phase) {
    case 'idle':
      return 'idle';
    case 'creating':
    case 'joining':
    case 'connecting':
      return 'connecting';
    case 'live':
    case 'reconnecting':
      return 'active';
    case 'failed':
      return 'ended';
  }
}
