// frontend/src/hooks/useStageTokenProvider.ts
//
// React binding for lib/stageTokenProvider: a stable `getAuthToken` for
// useLVSHangout / LVSHangoutSessionProvider that refreshes the stage token
// through platform-api (POST /api/video/sessions/:id/refresh-token) before
// it expires and after a publish grant, plus the refusal (if any) to show
// the user. The ids and the id token are read at call time, so the function's
// identity never changes for the life of the call (hub#1287).

import { useCallback, useEffect, useRef, useState } from 'react';
import { refreshToken } from '../components/hangout/lvs-port/gatewayApi';
import {
  createStageTokenProvider,
  type StageTokenProvider,
  type StageTokenRefusal,
  type StageTokenRequest,
} from '../lib/stageTokenProvider';

export interface UseStageTokenProviderOptions {
  /** The token join returned. A new value (a re-join) replaces the current one. */
  stageToken: string | null;
  /** platform-api's session id. */
  sessionId: string | null;
  /** The lobby the session belongs to (platform-api's `lobbyName`). */
  lobbyName: string | null;
  /** The participantId join returned. */
  participantId: string | null;
  /** The signed-in user's id token for platform-api. */
  idToken: string | null;
}

export interface UseStageTokenProviderResult {
  getAuthToken: (request?: StageTokenRequest) => Promise<string>;
  /** Set while platform-api refuses to renew this participant's token. */
  refusal: StageTokenRefusal | null;
}

export function useStageTokenProvider(opts: UseStageTokenProviderOptions): UseStageTokenProviderResult {
  const latest = useRef(opts);
  useEffect(() => { latest.current = opts; });
  const [refusal, setRefusal] = useState<StageTokenRefusal | null>(null);
  const [provider] = useState<StageTokenProvider>(() => createStageTokenProvider({
    initialToken: opts.stageToken ?? '',
    canRefresh: () => {
      const o = latest.current;
      return !!(o.sessionId && o.lobbyName && o.participantId);
    },
    refresh: async () => {
      const o = latest.current;
      const out = await refreshToken(
        o.sessionId as string,
        { lobbyName: o.lobbyName as string, participantId: o.participantId as string },
        o.idToken,
      );
      return out.token;
    },
    onRefusal: setRefusal,
  }));
  useEffect(() => {
    if (opts.stageToken) provider.setToken(opts.stageToken);
  }, [provider, opts.stageToken]);
  const getAuthToken = useCallback((request?: StageTokenRequest) => provider.getAuthToken(request), [provider]);
  return { getAuthToken, refusal };
}
