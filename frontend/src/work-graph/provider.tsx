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
  const transport = useMemo(() => createWorkGraphTransport(api, gateway), [api, gateway]);
  const result = useWorkGraphHook({ scope, transport, enabled });
  return <WorkGraphContext.Provider value={result}>{children}</WorkGraphContext.Provider>;
}
