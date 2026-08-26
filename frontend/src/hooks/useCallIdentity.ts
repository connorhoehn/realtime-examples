// frontend/src/hooks/useCallIdentity.ts
//
// One-tab registry for "who am I in the live video call".
//
// WHY A MODULE STORE AND NOT A CONTEXT
// ------------------------------------
// The call's `participantId` is minted by platform-api at join time and lands
// in `useVideoCall` state, which is called *inside* VideoCallPanel. The panel
// is rendered through a React portal into a detached, deliberately stable
// container so the IVS stage survives docking/undocking, and awareness is
// written from `useAwareness`, several levels away in a different subtree.
// Threading the id between those two points as props would mean adding a prop
// to every hook and component in between (VideoCallPanel → DocumentEditorPage
// → useCollaborativeDoc → useAwareness) purely as a pass-through.
//
// A tab can only be in one document call at a time, so a module-level store
// read via `useSyncExternalStore` is both sufficient and decoupled: the
// producer calls one hook, the consumer calls another, and nothing in between
// has to know.
//
// PRODUCER ADOPTION (one line, currently unwired)
// -----------------------------------------------
// VideoCallPanel is owned by another workstream and is not edited here. To
// light this up, add inside `VideoCallPanel` (after the `useVideoCall` call):
//
//     usePublishCallIdentity(
//       callState === 'active' ? { participantId, sessionId } : null,
//     );
//
// Until that line exists the identity stays null and `useAwareness` simply
// publishes no `call` field — the presence entry is exactly what it is today.

import { useEffect, useSyncExternalStore } from 'react';
import type { CallIdentity } from '../types/document';

let current: CallIdentity | null = null;
const listeners = new Set<() => void>();

function emit() {
  for (const l of listeners) l();
}

function sameIdentity(a: CallIdentity | null, b: CallIdentity | null): boolean {
  if (a === b) return true;
  if (!a || !b) return false;
  return a.participantId === b.participantId && a.sessionId === b.sessionId;
}

/** Imperative setter — pass null when the local user is not in a call. */
export function setCallIdentity(next: CallIdentity | null): void {
  // Identity-stable: `useSyncExternalStore` compares snapshots with Object.is,
  // so re-publishing an equal object on every render would loop forever.
  if (sameIdentity(current, next)) return;
  current = next;
  emit();
}

export function getCallIdentity(): CallIdentity | null {
  return current;
}

export function subscribeCallIdentity(listener: () => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

/** Read the local user's call identity. Re-renders when it changes. */
export function useCallIdentity(): CallIdentity | null {
  return useSyncExternalStore(subscribeCallIdentity, getCallIdentity, getCallIdentity);
}

/**
 * Publish the local user's call identity for as long as the caller is
 * mounted; clears it on unmount. Safe to call with null.
 */
export function usePublishCallIdentity(identity: CallIdentity | null): void {
  const participantId = identity?.participantId ?? null;
  const sessionId = identity?.sessionId ?? null;
  useEffect(() => {
    setCallIdentity(
      participantId || sessionId ? { participantId, sessionId } : null,
    );
    return () => setCallIdentity(null);
  }, [participantId, sessionId]);
}

/** Test seam — drops all state and subscribers. */
export function __resetCallIdentityForTests(): void {
  current = null;
  listeners.clear();
}
