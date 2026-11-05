import { useCallback, useEffect, useMemo, useState } from 'react';
import {
  Banner,
  Button,
  Card,
  CardHeader,
  Inline,
  SectionLabel,
  Stack,
} from '@connorhoehn/ui-components/shared';
import {
  WorkSharingControls,
  type WorkGraphEdgeData,
  type WorkGraphNodeData,
  type WorkSharingFormValue,
} from '@connorhoehn/ui-components/graph';
import type { CollaborationRequest } from './contracts';
import type { WorkGraphApiClient, WorkSharingGrant } from './api';

type OwnerControlsApi = Pick<WorkGraphApiClient,
  | 'createSharingGrant'
  | 'updateSharingGrant'
  | 'listSharingGrants'
  | 'listCollaborationRequests'
  | 'updateCollaborationRequest'
>;

function defaultSharingForm(): WorkSharingFormValue {
  return {
    audience: { kind: 'organization' },
    selectedNodeIds: [],
    selectedEdgeIds: [],
    disclosure: 'summary',
    expiresAt: new Date(Date.now() + 60 * 60 * 1_000).toISOString(),
  };
}

function formFromGrant(grant: WorkSharingGrant): WorkSharingFormValue {
  return {
    audience: grant.audience,
    selectedNodeIds: grant.selection.nodeIds,
    selectedEdgeIds: grant.selection.edgeIds,
    disclosure: grant.selection.disclosure,
    expiresAt: grant.expiresAt,
    ...(grant.dayFrom && grant.dayThrough
      ? { history: { dayFrom: grant.dayFrom, dayThrough: grant.dayThrough, expiresAt: grant.expiresAt } }
      : {}),
  };
}

function currentGrant(grants: WorkSharingGrant[]): WorkSharingGrant | null {
  return grants
    .filter((grant) => grant.state === 'active' || grant.state === 'paused')
    .sort((left, right) => right.updatedAt.localeCompare(left.updatedAt))[0] ?? null;
}

function SharingPersistenceControls({
  api,
  nodes,
  edges,
}: {
  api: OwnerControlsApi;
  nodes: WorkGraphNodeData[];
  edges: WorkGraphEdgeData[];
}) {
  const [form, setForm] = useState<WorkSharingFormValue>(defaultSharingForm);
  const [grant, setGrant] = useState<WorkSharingGrant | null>(null);
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string>();
  const [conflict, setConflict] = useState(false);

  const refresh = useCallback(async () => {
    setLoading(true);
    try {
      const next = currentGrant(await api.listSharingGrants());
      setGrant(next);
      if (next) setForm(formFromGrant(next));
      setError(undefined);
    } catch {
      setError('Sharing settings could not be loaded.');
    } finally {
      setLoading(false);
    }
  }, [api]);

  useEffect(() => { void refresh(); }, [refresh]);

  const start = useCallback(async () => {
    setSaving(true); setError(undefined); setConflict(false);
    try {
      await api.createSharingGrant({
        audience: form.audience,
        selection: {
          nodeIds: form.selectedNodeIds,
          edgeIds: form.selectedEdgeIds,
          disclosure: form.disclosure,
        },
        expiresAt: form.expiresAt,
        ...(form.history ? { history: form.history } : {}),
      });
      await refresh();
    } catch {
      setError('Sharing settings could not be updated.');
    } finally {
      setSaving(false);
    }
  }, [api, form, refresh]);

  const changeState = useCallback(async (action: 'pause' | 'resume' | 'stop') => {
    if (!grant) return;
    setSaving(true); setError(undefined); setConflict(false);
    try {
      await api.updateSharingGrant(grant.id, { expectedRevision: grant.revision, action });
      await refresh();
    } catch (cause) {
      setConflict(typeof cause === 'object' && cause !== null && 'status' in cause && cause.status === 409);
      setError('Sharing settings could not be updated.');
    } finally {
      setSaving(false);
    }
  }, [api, grant, refresh]);

  return (
    <WorkSharingControls
      state={grant?.state ?? 'off'}
      value={form}
      availableNodes={nodes}
      availableEdges={edges}
      saving={loading || saving}
      error={error}
      conflict={conflict}
      onChange={setForm}
      onStart={() => { void start(); }}
      onPause={() => { void changeState('pause'); }}
      onResume={() => { void changeState('resume'); }}
      onStop={() => { void changeState('stop'); }}
    />
  );
}

function IncomingCollaborationRequests({ api }: { api: OwnerControlsApi }) {
  const [requests, setRequests] = useState<CollaborationRequest[]>([]);
  const [busyId, setBusyId] = useState<string>();
  const [error, setError] = useState<string>();

  const refresh = useCallback(async () => {
    try {
      const incoming = await api.listCollaborationRequests();
      setRequests(incoming.filter((request) => request.state === 'requested' || request.state === 'accepted'));
      setError(undefined);
    } catch {
      setError('Collaboration requests could not be loaded.');
    }
  }, [api]);

  useEffect(() => { void refresh(); }, [refresh]);

  const update = useCallback(async (
    request: CollaborationRequest,
    action: 'accept' | 'decline' | 'revoke',
  ) => {
    setBusyId(request.id); setError(undefined);
    try {
      await api.updateCollaborationRequest(request.id, { expectedRevision: request.revision, action });
      await refresh();
    } catch {
      setError('Collaboration request could not be updated.');
    } finally {
      setBusyId(undefined);
    }
  }, [api, refresh]);

  const ordered = useMemo(
    () => [...requests].sort((left, right) => right.updatedAt.localeCompare(left.updatedAt)),
    [requests],
  );

  return (
    <Stack gap="sm" as="section" data-testid="incoming-collaboration-requests">
      <SectionLabel>Collaboration requests</SectionLabel>
      {error && <Banner variant="error" layout="stacked">{error}</Banner>}
      {ordered.length === 0 && !error && (
        <Banner variant="info">No active collaboration requests.</Banner>
      )}
      {ordered.map((request) => (
        <Card key={request.id} padding="sm" data-testid={`collaboration-request-${request.id}`}>
          <Stack gap="sm">
            <CardHeader
              title={`${request.capability} · ${request.state}`}
              subtitle={`Expires ${request.expiresAt}`}
            />
            <span>From {request.requesterId}</span>
            <Inline gap="sm">
              {request.state === 'requested' ? (
                <>
                  <Button size="sm" disabled={busyId === request.id} onClick={() => { void update(request, 'accept'); }}>
                    Accept
                  </Button>
                  <Button variant="secondary" size="sm" disabled={busyId === request.id} onClick={() => { void update(request, 'decline'); }}>
                    Decline
                  </Button>
                </>
              ) : (
                <Button variant="danger" size="sm" disabled={busyId === request.id} onClick={() => { void update(request, 'revoke'); }}>
                  Revoke
                </Button>
              )}
            </Inline>
          </Stack>
        </Card>
      ))}
    </Stack>
  );
}

export function OwnerWorkGraphControls({
  api,
  nodes,
  edges,
}: {
  api: OwnerControlsApi;
  nodes: WorkGraphNodeData[];
  edges: WorkGraphEdgeData[];
}) {
  return (
    <Stack gap="md" className="border-t border-border-subtle p-3" data-testid="work-graph-owner-controls">
      <SharingPersistenceControls api={api} nodes={nodes} edges={edges} />
      <IncomingCollaborationRequests api={api} />
    </Stack>
  );
}
