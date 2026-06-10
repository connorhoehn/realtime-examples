// frontend/src/providers/ObservabilityDomainProvider.tsx
//
// Observability domain provider — extracted from AppLayout (Wave C3).
//
// Mounts <ObservabilityProvider> (cluster-health polling/store consumed by
// the /observability pages) and the alert→toast bridge. Mounted globally
// because cluster-health alerts must surface as toasts on every route, not
// just while the dashboard is open.

import type { ReactNode } from 'react';
import { ObservabilityProvider } from '../components/observability/context/ObservabilityContext';
import { useAlertToasts } from '../components/observability/hooks/useAlertToasts';

export function ObservabilityDomainProvider({ children }: { children: ReactNode }) {
  return (
    <ObservabilityProvider>
      <AlertToastBridge />
      {children}
    </ObservabilityProvider>
  );
}

/**
 * Surface cluster-health alerts from the observability dashboard as toasts.
 * Requires <ObservabilityProvider> (mounted just above) and <ToastProvider>
 * (mounted in App.tsx). Renders nothing — pure side-effect bridge.
 */
function AlertToastBridge() {
  useAlertToasts();
  return null;
}
