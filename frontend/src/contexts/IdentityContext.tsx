// frontend/src/contexts/IdentityContext.tsx
//
// Provides authenticated user identity info to the tree.

import { createContext, useContext } from 'react';
import type { ReactNode } from 'react';
import { setPlatformIdToken } from '../api/platformAuth';

// ---------------------------------------------------------------------------
// Types
// ---------------------------------------------------------------------------

export interface IdentityContextValue {
  userId: string;
  displayName: string;
  userEmail: string | null;
  idToken: string | null;
  onSignOut: () => void;
}

// ---------------------------------------------------------------------------
// Context
// ---------------------------------------------------------------------------

const IdentityContext = createContext<IdentityContextValue | null>(null);

// ---------------------------------------------------------------------------
// Provider
// ---------------------------------------------------------------------------

export function IdentityProvider({
  value,
  children,
}: {
  value: IdentityContextValue;
  children: ReactNode;
}) {
  // Published during render (not in an effect) so a child's first mount
  // effect — the pipeline editor's definition load — already sees the token.
  // Children's effects run before this provider's, so an effect would race.
  setPlatformIdToken(value.idToken);
  return (
    <IdentityContext.Provider value={value}>
      {children}
    </IdentityContext.Provider>
  );
}

// ---------------------------------------------------------------------------
// Consumer hook
// ---------------------------------------------------------------------------

export function useIdentityContext(): IdentityContextValue {
  const ctx = useContext(IdentityContext);
  if (!ctx) {
    throw new Error('useIdentityContext must be used within an <IdentityProvider>');
  }
  return ctx;
}

/**
 * Non-throwing variant for components that also render outside the provider
 * (unit tests, storybook-style harnesses). Returns null when no provider is
 * mounted.
 */
export function useOptionalIdentity(): IdentityContextValue | null {
  return useContext(IdentityContext);
}
