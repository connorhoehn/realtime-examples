import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useParams } from 'react-router';
import { useNavigateWithIdentity } from '../utils/devIdentityLink';
import {
  Banner,
  Button,
  Card,
  CardHeader,
  Chip,
  Inline,
  SectionLabel,
  Stack,
  StatusPill,
} from '@connorhoehn/ui-components/shared';
import { ChatSidePanelFrame } from '@connorhoehn/ui-components/social';
import { useIdentityContext } from '../contexts/IdentityContext';
import { PLATFORM_API_URL } from '../utils/platformApi';
import {
  createWorkGraphApiClient,
  type ComputeCapabilitySession,
  type ComputeSessionRef,
  type ComputeSessionStatus,
  type WorkGraphApiClient,
} from './api';

type ComputeSessionApi = Pick<WorkGraphApiClient,
  'getComputeSession' | 'useComputeSession' | 'closeComputeSession'
>;

type SessionState =
  | { kind: 'loading' }
  | { kind: 'unavailable' }
  | { kind: 'active'; session: ComputeCapabilitySession };

function unexpired(session: ComputeCapabilitySession, now: () => number): boolean {
  return Date.parse(session.expiresAt) > now();
}

export function ComputeCapabilitySessionView({
  api,
  target,
  onClose,
  pollIntervalMs = 5_000,
  now = Date.now,
}: {
  api: ComputeSessionApi;
  target: ComputeSessionRef;
  onClose(): void;
  pollIntervalMs?: number;
  now?: () => number;
}) {
  const [state, setState] = useState<SessionState>({ kind: 'loading' });
  const [status, setStatus] = useState<ComputeSessionStatus>();
  const [using, setUsing] = useState(false);
  const [confirmControl, setConfirmControl] = useState(false);
  const [actionError, setActionError] = useState(false);
  const generation = useRef(0);
  const latestRefresh = useRef(0);
  const closed = useRef(false);

  const release = useCallback(async () => {
    if (closed.current) return;
    closed.current = true;
    try {
      await api.closeComputeSession(target);
    } catch {
      // Closing is best-effort from the browser; server-side expiry remains authoritative.
    }
  }, [api, target]);

  useEffect(() => {
    closed.current = false;
    const currentGeneration = ++generation.current;
    const refresh = async () => {
      const refreshId = ++latestRefresh.current;
      try {
        const session = await api.getComputeSession(target);
        if (generation.current !== currentGeneration || latestRefresh.current !== refreshId) return;
        setState(unexpired(session, now) ? { kind: 'active', session } : { kind: 'unavailable' });
      } catch {
        if (generation.current === currentGeneration && latestRefresh.current === refreshId) {
          setState({ kind: 'unavailable' });
        }
      }
    };
    void refresh();
    const timer = window.setInterval(() => { void refresh(); }, pollIntervalMs);
    return () => {
      generation.current += 1;
      window.clearInterval(timer);
      void release();
    };
  }, [api, now, pollIntervalMs, release, target]);

  const invokeCapability = useCallback(async (capability: 'observe-terminal' | 'control-terminal') => {
    setUsing(true);
    setActionError(false);
    try {
      const result = await api.useComputeSession(target, capability);
      setStatus(result.result.status);
      setConfirmControl(false);
    } catch {
      setActionError(true);
    } finally {
      setUsing(false);
    }
  }, [api, target]);

  const close = useCallback(async () => {
    await release();
    onClose();
  }, [onClose, release]);

  const session = state.kind === 'active' ? state.session : null;

  return (
    <ChatSidePanelFrame
      title="Compute session"
      onClose={() => { void close(); }}
      className="h-full min-h-0"
      data-testid="compute-capability-session"
    >
      <Stack gap="md" className="p-4">
        {state.kind === 'loading' && <Banner variant="info">Checking session access…</Banner>}
        {state.kind === 'unavailable' && (
          <Banner variant="warning" title="Session unavailable">
            This session expired, was revoked, or is no longer available.
          </Banner>
        )}
        {session && (
          <Card padding="md">
            <Stack gap="md">
              <CardHeader title="Approved compute capability" subtitle={`Expires ${session.expiresAt}`} />
              <Stack gap="xs">
                <SectionLabel>Capability</SectionLabel>
                <Chip tone="info" size="sm" data-testid="compute-session-capability">{session.capability}</Chip>
              </Stack>
              <Stack gap="xs" aria-live="polite">
                <SectionLabel>Status</SectionLabel>
                <StatusPill
                  state={status ? 'pending' : 'success'}
                  label={status ?? 'Ready'}
                  size="sm"
                  data-testid="compute-session-status"
                />
              </Stack>
              {actionError && (
                <Banner variant="error">The compute action could not be completed.</Banner>
              )}
              {session.capability === 'observe-terminal' && (
                <Button disabled={using} onClick={() => { void invokeCapability('observe-terminal'); }}>
                  {using ? 'Refreshing…' : 'Observe refresh'}
                </Button>
              )}
              {session.capability === 'control-terminal' && !confirmControl && (
                <Button variant="danger" disabled={using} onClick={() => setConfirmControl(true)}>
                  Control / cancel compute
                </Button>
              )}
              {session.capability === 'control-terminal' && confirmControl && (
                <Banner variant="warning" title="Cancel this compute request?" layout="stacked">
                  <Stack gap="sm">
                    <span>This destructive action cannot be undone.</span>
                    <Inline gap="sm">
                      <Button variant="danger" disabled={using} onClick={() => { void invokeCapability('control-terminal'); }}>
                        {using ? 'Cancelling…' : 'Confirm cancel'}
                      </Button>
                      <Button variant="secondary" disabled={using} onClick={() => setConfirmControl(false)}>
                        Keep running
                      </Button>
                    </Inline>
                  </Stack>
                </Banner>
              )}
            </Stack>
          </Card>
        )}
      </Stack>
    </ChatSidePanelFrame>
  );
}

export function ComputeCapabilitySessionPage() {
  const { personId = '', requestKey = '', sessionId = '' } = useParams();
  const identity = useIdentityContext();
  const navigate = useNavigateWithIdentity();
  const api = useMemo(() => createWorkGraphApiClient({
    baseUrl: PLATFORM_API_URL,
    getAccessToken: () => identity.idToken,
  }), [identity.idToken]);
  const target = useMemo(() => ({ personId, requestKey, sessionId }), [personId, requestKey, sessionId]);

  return (
    <ComputeCapabilitySessionView
      api={api}
      target={target}
      onClose={() => navigate('/social/chat')}
    />
  );
}

export default ComputeCapabilitySessionPage;
