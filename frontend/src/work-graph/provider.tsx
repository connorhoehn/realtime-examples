import { useMemo, type ReactNode } from 'react';
import type {
  UseWorkGraphHook,
  WorkGraphClientScope,
} from './contracts';
import { createWorkGraphTransport, type WorkGraphGatewayConnection } from './transport';
import type { WorkGraphApiClient } from './api';
import { WorkGraphContext } from './useActiveWorkGraph';

export interface WorkGraphProviderProps {
  scope: WorkGraphClientScope;
  enabled?: boolean;
  api: WorkGraphApiClient;
  gateway: WorkGraphGatewayConnection;
  /** Pass `useWorkGraph` from @connorhoehn/realtime-modules/client. */
  useWorkGraphHook: UseWorkGraphHook;
  children: ReactNode;
}

export function WorkGraphProvider({
  scope,
  enabled = true,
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
  const result = useWorkGraphHook({ scope, transport, enabled });
  return <WorkGraphContext.Provider value={result}>{children}</WorkGraphContext.Provider>;
}
