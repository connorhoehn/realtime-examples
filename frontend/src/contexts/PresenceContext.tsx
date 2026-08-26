// frontend/src/contexts/PresenceContext.tsx
//
// Provides presence user list and typing state to the tree.

import { createContext, useContext } from 'react';
import type { ReactNode } from 'react';
import { usePresence } from '../hooks/usePresence';
import type { PresenceUser, UsePresenceOptions } from '../hooks/usePresence';

// ---------------------------------------------------------------------------
// Types
// ---------------------------------------------------------------------------

export interface PresenceContextValue {
  /** ONE row per human (collapsed by userId). Render people from this. */
  presenceUsers: PresenceUser[];
  /** Raw per-connection rows, for anything that genuinely needs sessions. */
  presenceSessions: PresenceUser[];
  currentClientId: string | null;
  /** Local user's stable id — the correct way to answer "is this row me?"
   *  now that rows are per-human, not per-connection. */
  currentUserId: string | null;
  setTyping: (isTyping: boolean) => void;
}

// ---------------------------------------------------------------------------
// Context
// ---------------------------------------------------------------------------

const PresenceContext = createContext<PresenceContextValue | null>(null);

// ---------------------------------------------------------------------------
// Provider
// ---------------------------------------------------------------------------

export function PresenceProvider({
  value,
  children,
}: {
  value: PresenceContextValue;
  children: ReactNode;
}) {
  return (
    <PresenceContext.Provider value={value}>
      {children}
    </PresenceContext.Provider>
  );
}

// ---------------------------------------------------------------------------
// Bridge — runs the presence adapter (which rides the library usePresence via
// GatewayContext) and provides its { users, setTyping } down the tree. Mount
// inside a <GatewayBridgeProvider> so the adapter's library hook has context.
// ---------------------------------------------------------------------------

export function PresenceBridge({
  options,
  children,
}: {
  options: UsePresenceOptions;
  children: ReactNode;
}) {
  const { users, sessions, setTyping } = usePresence(options);
  return (
    <PresenceContext.Provider
      value={{
        presenceUsers: users,
        presenceSessions: sessions,
        currentClientId: options.clientId ?? null,
        currentUserId: options.userId ?? null,
        setTyping,
      }}
    >
      {children}
    </PresenceContext.Provider>
  );
}

// ---------------------------------------------------------------------------
// Consumer hook
// ---------------------------------------------------------------------------

/**
 * Non-throwing variant. The hangout overlay is mounted by consumers that
 * do NOT sit under a PresenceProvider (the doc-editor's VideoCallPanel,
 * and every component test that renders the overlay in isolation), but
 * it still wants the roster when one happens to be available — for the
 * mid-call invite picker. Returns null instead of throwing so presence
 * stays a progressive enhancement rather than a mount requirement.
 */
export function usePresenceContextOptional(): PresenceContextValue | null {
  return useContext(PresenceContext);
}

export function usePresenceContext(): PresenceContextValue {
  const ctx = useContext(PresenceContext);
  if (!ctx) {
    throw new Error('usePresenceContext must be used within a <PresenceProvider>');
  }
  return ctx;
}
