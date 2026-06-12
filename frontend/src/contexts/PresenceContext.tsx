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
  presenceUsers: PresenceUser[];
  currentClientId: string | null;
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
  const { users, setTyping } = usePresence(options);
  return (
    <PresenceContext.Provider
      value={{
        presenceUsers: users,
        currentClientId: options.clientId ?? null,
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

export function usePresenceContext(): PresenceContextValue {
  const ctx = useContext(PresenceContext);
  if (!ctx) {
    throw new Error('usePresenceContext must be used within a <PresenceProvider>');
  }
  return ctx;
}
