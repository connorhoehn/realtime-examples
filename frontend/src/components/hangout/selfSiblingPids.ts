// frontend/src/components/hangout/selfSiblingPids.ts
//
// Pure reducers for the `selfSiblingPids` map used by HangoutSession. Lives
// in its own file so unit tests can import them without dragging in the
// ui-components / realtime-modules graph (which transitively requires
// amazon-cognito-identity-js + a real WebRTC stack — neither of which
// runs in jsdom).
//
// The map keys are participantIds belonging to other tabs of OUR identity
// in the same lobby; the values are those tabs' callIds (used as the
// removal key when a sibling tab emits `user-status: inCall=false`).
//
// Why this exists: the original implementation stored pids in a Set with no
// removal path. Each sibling-tab rejoin minted a fresh pid (the platform-api
// /join endpoint mints a new SFU participantId per request), and the set
// grew without bound. Switching to a Map keyed by pid → siblingCallId
// gives us two removal paths:
//   (1) The reset effect in HangoutSession clears the whole map when the
//       local `callId` prop changes (new session = clean slate).
//   (2) When an inbound `call.user-status` with inCall=false arrives from
//       our own identity, we drop every entry whose value matches that
//       sibling's callId. This handles the mid-session sibling-tab-close
//       case, where the (1) reset wouldn't fire for a long time.

export function addSiblingPid(
  prev: Map<string, string>,
  pid: string,
  senderCallId: string,
): Map<string, string> {
  if (prev.get(pid) === senderCallId) return prev;
  const next = new Map(prev);
  next.set(pid, senderCallId);
  return next;
}

export function removeSiblingPidsForCall(
  prev: Map<string, string>,
  leavingCallId: string,
): Map<string, string> {
  let changed = false;
  const next = new Map(prev);
  for (const [pid, cid] of prev.entries()) {
    if (cid === leavingCallId) {
      next.delete(pid);
      changed = true;
    }
  }
  return changed ? next : prev;
}
