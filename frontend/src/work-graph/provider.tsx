import { useMemo, type ReactNode } from 'react';
import type {
  UseWorkGraphHook,
  WorkGraphClientScope,
  WorkGraphQueryWindow,
} from './contracts';
import { createWorkGraphTransport, type WorkGraphGatewayConnection } from './transport';
import type { WorkGraphApiClient } from './api';
import { WorkGraphContext } from './useActiveWorkGraph';

export interface WorkGraphProviderProps {
  scope: WorkGraphClientScope;
  enabled?: boolean;
  /** Omitted or 1 keeps the exact v1 handshake; 2 asks for the activity layer. */
  schemaVersion?: 1 | 2;
  /**
   * Required with schemaVersion 2. The hook re-handshakes whenever this
   * changes, so callers pass a memoized value that moves only when the viewer
   * actually chooses a different interval — never once per follow-now tick.
   */
  window?: WorkGraphQueryWindow;
  api: WorkGraphApiClient;
  gateway: WorkGraphGatewayConnection;
  /** Pass `useWorkGraph` from @connorhoehn/realtime-modules/client. */
  useWorkGraphHook: UseWorkGraphHook;
  children: ReactNode;
}

export function WorkGraphProvider({
  scope,
  enabled = true,
  schemaVersion,
  window,
  api,
  gateway,
  useWorkGraphHook,
  children,
}: WorkGraphProviderProps) {
  // GatewayContext also carries connection status and session metadata, so its
  // wrapper object changes on ordinary socket traffic. A graph handshake must
  // not restart for those unrelated changes: only the two methods used by the
  // transport are dependencies.
  const { send, onMessage } = gateway;
  const transport = useMemo(
    () => createWorkGraphTransport(api, { send, onMessage }),
    [api, send, onMessage],
  );
  const result = useWorkGraphHook({
    scope,
    transport,
    enabled,
    ...(schemaVersion ? { schemaVersion } : {}),
    ...(window ? { window } : {}),
  });
  return <WorkGraphContext.Provider value={result}>{children}</WorkGraphContext.Provider>;
}
