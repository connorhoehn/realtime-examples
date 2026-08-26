// frontend/src/hooks/useAwareness.ts
//
// Observes a GatewayProvider's awareness instance and exposes:
//  - `participants`: deduplicated list of remote clients (excluding self),
//    each carrying that user's exact caret and live-call identity
//  - `awareness`: the typed AwarenessUpdaters (merged writer, single source
//    of truth for all local awareness writes)
//
// This hook composes the existing `useAwarenessState` internally so that
// writers remain centralised — independent consumers setting partial
// `user` state can't clobber each other's fields.
//
// AWARENESS FIELD LAYOUT
// ----------------------
// Three independent top-level fields live on each client's awareness state:
//
//   user   — identity + presence. Owned by `useAwarenessState`, which writes
//            it with a whole-object `setLocalStateField('user', snapshot)`.
//            Anything merged into `user` from outside is CLOBBERED on the
//            next flush, which is why the two fields below are siblings of
//            `user` rather than keys inside it.
//   cursor — {anchor, head, sectionId}. Written by the Tiptap adapter on
//            every selection change, gated by `useSectionCursorGate` so only
//            the focused section editor gets to publish.
//   call   — {participantId, sessionId}. Written here from the call-identity
//            registry (see `useCallIdentity`).
//
// The reader below was previously dropping `cursor` on the floor: it read
// only `state.user` and built a Participant from it, so the exact caret the
// editor had already computed and broadcast never reached a single consumer.

import { useState, useEffect, useRef } from 'react';
import type { GatewayProvider, AwarenessUpdaters } from '@connorhoehn/realtime-modules/client';
import { useAwarenessState } from '@connorhoehn/realtime-modules/client';
import { useCallIdentity } from './useCallIdentity';
import type { Participant, ViewMode, RemoteCaret, CallIdentity } from '../types/document';

export type { RemoteCaret, CallIdentity } from '../types/document';

/**
 * Caret-only awareness churn is coalesced by this much before it reaches
 * React state. A peer who is typing emits a caret update per keystroke; the
 * participants array feeds the page header, avatar rail and follow-mode bar,
 * and re-rendering all of that at keystroke rate is a real cost for data
 * nobody needs at that resolution. Structural changes (join, leave, section
 * change, mode change, idle flip) still flush immediately.
 */
const DEFAULT_CURSOR_COALESCE_MS = 100;

export interface UseAwarenessOptions {
  userId: string;
  displayName: string;
  color: string;
  mode: ViewMode;
  /**
   * Overrides the call-identity registry. Only tests should pass this;
   * production reads the registry so VideoCallPanel doesn't have to thread
   * the id down through four layers of props.
   */
  callIdentity?: CallIdentity | null;
  /** Trailing coalesce window for caret-only updates. 0 disables. */
  cursorCoalesceMs?: number;
}

export interface UseAwarenessReturn {
  awareness: AwarenessUpdaters;
  participants: Participant[];
}

/** Reads the `cursor` field off one client's raw awareness state. */
function readCaret(state: Record<string, unknown>): RemoteCaret | null {
  const cursor = state.cursor as Record<string, unknown> | null | undefined;
  if (!cursor || typeof cursor !== 'object') return null;
  if (cursor.anchor === undefined || cursor.head === undefined) return null;
  return {
    anchor: cursor.anchor,
    head: cursor.head,
    sectionId: (cursor.sectionId as string | undefined) ?? null,
  };
}

/** Reads the `call` field off one client's raw awareness state. */
function readCall(state: Record<string, unknown>): CallIdentity | null {
  const call = state.call as Record<string, unknown> | null | undefined;
  if (!call || typeof call !== 'object') return null;
  const participantId = (call.participantId as string | undefined) ?? null;
  const sessionId = (call.sessionId as string | undefined) ?? null;
  if (!participantId && !sessionId) return null;
  return { participantId, sessionId };
}

/** Cheap fingerprint of a caret, used to decide whether anything moved. */
function caretKey(caret: RemoteCaret | null): string {
  if (!caret) return '-';
  return `${caret.sectionId}:${JSON.stringify(caret.anchor)}:${JSON.stringify(caret.head)}`;
}

export function useAwareness(
  provider: GatewayProvider | null,
  opts: UseAwarenessOptions,
): UseAwarenessReturn {
  const [participants, setParticipants] = useState<Participant[]>([]);

  // Central writer for local awareness state.
  const awareness = useAwarenessState(provider, {
    userId: opts.userId,
    displayName: opts.displayName,
    color: opts.color,
    mode: opts.mode,
    currentSectionId: null,
  });

  // ---- Publish the local call identity -------------------------------------
  // Sibling field of `user` — see the field-layout note at the top of the file.
  const registryIdentity = useCallIdentity();
  const identity = opts.callIdentity !== undefined ? opts.callIdentity : registryIdentity;
  const participantId = identity?.participantId ?? null;
  const sessionId = identity?.sessionId ?? null;

  useEffect(() => {
    if (!provider?.awareness) return;
    if (!participantId && !sessionId) {
      // Only write the clear if something is actually there — an unconditional
      // write would broadcast an awareness update on every provider swap.
      if (provider.awareness.getLocalState()?.call) {
        provider.awareness.setLocalStateField('call', null);
      }
      return;
    }
    provider.awareness.setLocalStateField('call', { participantId, sessionId });
  }, [provider, participantId, sessionId]);

  // ---- Observe remote awareness → participants list ------------------------
  const coalesceMs = opts.cursorCoalesceMs ?? DEFAULT_CURSOR_COALESCE_MS;
  const coalesceMsRef = useRef(coalesceMs);
  coalesceMsRef.current = coalesceMs;

  useEffect(() => {
    if (!provider) {
      setParticipants([]);
      return;
    }

    let prevStructuralKey = '';
    let prevCaretKey = '';
    let pending: ReturnType<typeof setTimeout> | null = null;

    const commit = (next: Participant[]) => {
      queueMicrotask(() => setParticipants(next));
    };

    const handler = () => {
      const states = provider.awareness.getStates();
      const parts: Participant[] = [];
      states.forEach((state: Record<string, unknown>, clientId: number) => {
        if (clientId === provider.awareness.clientID) return;
        const user = state.user as Record<string, unknown> | undefined;
        if (!user) return;
        parts.push({
          clientId: String(clientId),
          userId: (user.userId as string) ?? '',
          displayName: (user.displayName as string) ?? 'Anonymous',
          color: (user.color as string) ?? '#3b82f6',
          mode:
            user.mode === 'ack'
              ? 'reviewer'
              : user.mode === 'reader'
                ? 'reader'
                : 'editor',
          currentSectionId: (user.currentSectionId as string | null) ?? null,
          lastSeen: (user.lastSeen as number) ?? Date.now(),
          idle: (user.idle as boolean) ?? false,
          cursor: readCaret(state),
          call: readCall(state),
        });
      });

      // Dedup by userId|displayName|clientId — keep most recent per user.
      const seen = new Map<string, Participant>();
      for (const p of parts) {
        const key = p.userId || p.displayName || p.clientId;
        const existing = seen.get(key);
        if (!existing || (p.lastSeen ?? 0) > (existing.lastSeen ?? 0)) {
          seen.set(key, p);
        }
      }

      const next = Array.from(seen.values());
      const structuralKey = next
        .map(
          (p) =>
            `${p.clientId}:${p.currentSectionId}:${p.mode}:${p.idle}:${p.call?.participantId ?? '-'}`,
        )
        .join('|');
      const nextCaretKey = next.map((p) => caretKey(p.cursor ?? null)).join('|');

      if (structuralKey === prevStructuralKey && nextCaretKey === prevCaretKey) return;

      // A caret moved but nothing structural did: coalesce, so a peer typing
      // doesn't re-render the page once per keystroke.
      const caretOnly = structuralKey === prevStructuralKey;
      prevStructuralKey = structuralKey;
      prevCaretKey = nextCaretKey;

      if (pending) {
        clearTimeout(pending);
        pending = null;
      }
      if (caretOnly && coalesceMsRef.current > 0) {
        pending = setTimeout(() => {
          pending = null;
          commit(next);
        }, coalesceMsRef.current);
        return;
      }
      commit(next);
    };

    provider.awareness.on('change', handler);
    // Initial read
    handler();

    return () => {
      if (pending) clearTimeout(pending);
      provider.awareness.off('change', handler);
    };
  }, [provider]);

  return { awareness, participants };
}
