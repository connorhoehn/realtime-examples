// Inbound-message validators for the call-signaling WS envelopes consumed
// by HangoutOverlay. Server emits these from CallService (typed there as
// ParticipantStateBroadcast in src/realtime-fanout/call/types.ts); the FE
// receives them as untyped `Record<string, unknown>` because the WS
// channel multiplexes many shapes. Centralizing the field guards here
// means a new field or a casing change shows up as a one-file diff
// instead of a scattered set of inline `typeof data.X === 'string'`
// checks across HangoutOverlay (which is what caused the late-join
// rebroadcast / cross-tab phantom-tile classes of bugs).

export interface ParticipantStateMessage {
  participantId: string;
  callId?: string;
  callerId?: string;
  lobbyName?: string;
  displayName?: string;
  screenSharing: boolean;
  cameraOn: boolean;
  audioOn: boolean;
}

export function parseParticipantState(data: unknown): ParticipantStateMessage | null {
  if (!data || typeof data !== 'object') return null;
  const d = data as Record<string, unknown>;
  const pid = typeof d.participantId === 'string' ? d.participantId : '';
  if (!pid) return null;
  return {
    participantId: pid,
    callId: typeof d.callId === 'string' ? d.callId : undefined,
    callerId: typeof d.callerId === 'string' ? d.callerId : undefined,
    lobbyName: typeof d.lobbyName === 'string' ? d.lobbyName : undefined,
    displayName: typeof d.displayName === 'string' ? d.displayName : undefined,
    screenSharing: d.screenSharing === true,
    // Back-compat: pre-9482589 clients didn't emit cameraOn/audioOn — default
    // to true (assume on) so they don't get incorrectly avatar-gated.
    cameraOn: d.cameraOn === undefined ? true : d.cameraOn === true,
    audioOn: d.audioOn === undefined ? true : d.audioOn === true,
  };
}

export interface UserStatusLeftMessage {
  callerId: string;
  callId: string;
}

export function parseUserStatusLeft(data: unknown): UserStatusLeftMessage | null {
  if (!data || typeof data !== 'object') return null;
  const d = data as Record<string, unknown>;
  if (d.inCall !== false) return null;
  const callerId = typeof d.callerId === 'string' ? d.callerId : '';
  const callId = typeof d.callId === 'string' ? d.callId : '';
  if (!callerId || !callId) return null;
  return { callerId, callId };
}
