import { useCallback, useEffect, useMemo } from 'react';
import { useNavigate, useSearchParams } from 'react-router';
import { WorkGraph } from '@connorhoehn/ui-components/graph';
import { useGateway, useWorkGraph } from '@connorhoehn/realtime-modules/client';
import type { ChatSidePanelApi, ChatSidePanelRef } from '@connorhoehn/ui-components/social';
import { useIdentityContext } from '../contexts/IdentityContext';
import { PLATFORM_API_URL } from '../utils/platformApi';
import { workGraphPanelRef, parseWorkGraphPanel } from '../chat/workGraphPanel';
import { createWorkGraphApiClient } from './api';
import type { WorkGraphCapability, WorkGraphSelection } from './contracts';
import { authorizedOpenCapability, workGraphDrilldownDestination } from './drilldowns';
import { WorkGraphProvider } from './provider';
import { createWorkReference } from './references';
import { useActiveWorkGraph } from './useActiveWorkGraph';
import { useWorkGraphWorkspace } from './workspace';
import { WorkGraphView } from './WorkGraphView';
import { OwnerWorkGraphControls } from './OwnerWorkGraphControls';
import { workGraphCacheIdentity } from './cacheIdentity';

function scopeKey(personId: string, day: string, timezone: string): string {
  return `${personId}\u0000${day}\u0000${timezone}`;
}

function WorkGraphPanelBody({
  panel,
  panelApi,
  graphApi,
  fullPage,
}: {
  panel: ChatSidePanelRef;
  panelApi: ChatSidePanelApi;
  graphApi: ReturnType<typeof createWorkGraphApiClient>;
  fullPage: boolean;
}) {
  const parsedValue = useMemo(() => parseWorkGraphPanel(panel), [panel]);
  const identity = useIdentityContext();
  const navigate = useNavigate();
  const [, setSearchParams] = useSearchParams();
  const graph = useActiveWorkGraph();
  const workspace = useWorkGraphWorkspace();
  const parsed = useMemo(() => parsedValue ?? {
    personId: identity.userId,
    day: '1970-01-01',
    timezone: 'UTC',
  }, [identity.userId, parsedValue]);

  const key = `${workGraphCacheIdentity(identity.userId, identity.idToken)}\u0000${scopeKey(parsed.personId, parsed.day, parsed.timezone)}`;
  const stored = workspace.view(key, parsed.selection ?? null);
  const nodes = Object.values(graph.graph.nodes);
  const edges = Object.values(graph.graph.edges);

  useEffect(() => {
    panelApi.setTitle(parsedValue
      ? (parsed.personId === identity.userId ? 'Your active work' : 'Active work')
      : 'Invalid work graph');
  }, [panelApi, parsed.personId, parsedValue, identity.userId]);

  const select = useCallback((selection: WorkGraphSelection) => {
    workspace.updateSelection(key, selection);
    setSearchParams((current) => {
      const nextPanel = workGraphPanelRef({ ...parsed, ...(selection ? { selection } : {}) });
      if (!selection) delete nextPanel.params?.selectionKind;
      if (!selection) delete nextPanel.params?.selectionId;
      const next = new URLSearchParams(current);
      next.set('panel', `${nextPanel.kind}:${nextPanel.id}`);
      for (const name of [...next.keys()]) if (name.startsWith('panel.')) next.delete(name);
      for (const [name, value] of Object.entries(nextPanel.params ?? {})) next.set(`panel.${name}`, value);
      return next;
    });
  }, [key, parsed, setSearchParams, workspace]);

  const open = useCallback(async (selection: Exclude<WorkGraphSelection, null>) => {
    const capability = authorizedOpenCapability(selection, nodes, edges);
    if (!capability) return;
    const destination = workGraphDrilldownDestination(await graphApi.exchangeAction({ target: selection, capability }));
    if (destination) navigate(destination.path);
  }, [edges, graphApi, navigate, nodes]);

  const requestCollaboration = useCallback(async (
    selection: Exclude<WorkGraphSelection, null>,
    capability: WorkGraphCapability,
  ) => {
    await graphApi.createCollaborationRequest({
      target: selection,
      capability,
      expiresAt: new Date(Date.now() + 60 * 60 * 1_000).toISOString(),
    });
  }, [graphApi]);

  if (!parsedValue) return <p className="p-4 text-sm text-text-secondary">This work graph link is invalid.</p>;

  return (
    <div className={fullPage ? 'work-graph-page-content' : 'flex min-h-0 h-full flex-col'} data-testid="active-work-graph-panel">
      <WorkGraphView
        component={WorkGraph}
        day={parsed.day}
        timezone={parsed.timezone}
        mode={fullPage ? 'full' : 'split'}
        selection={stored.selection}
        viewport={stored.viewport}
        // Time range, follow-now and effort focus survive leaving and coming
        // back, keyed by viewer/organization/person/day/timezone like the
        // selection and viewport already were.
        activityWindow={stored.window}
        activityView={stored.activityView}
        onActivityWindowChange={(next) => workspace.updateWindow(key, next)}
        onActivityViewChange={(next) => workspace.updateActivityView(key, next)}
        className={fullPage ? 'work-graph-page-view' : 'min-h-0 flex-1'}
        onSelectionChange={select}
        onViewportChange={(viewport) => workspace.updateViewport(key, viewport)}
        onOpen={(selection) => { void open(selection); }}
        onReference={(selection) => workspace.addReference(createWorkReference(parsed, selection, new Date().toISOString()))}
        onRequestCollaboration={(selection, capability) => { void requestCollaboration(selection, capability); }}
      />
      {parsed.personId === identity.userId && (
        <OwnerWorkGraphControls api={graphApi} nodes={nodes} edges={edges} />
      )}
    </div>
  );
}

export function ActiveWorkGraphPanel({ panel, api: panelApi, fullPage = false }: { panel: ChatSidePanelRef; api: ChatSidePanelApi; fullPage?: boolean }) {
  const parsed = parseWorkGraphPanel(panel);
  const identity = useIdentityContext();
  const gateway = useGateway();
  const graphApi = useMemo(() => createWorkGraphApiClient({
    baseUrl: PLATFORM_API_URL,
    getAccessToken: () => identity.idToken,
  }), [identity.idToken]);
  const scope = parsed ? {
    viewerId: identity.userId,
    personId: parsed.personId,
    day: parsed.day,
    timezone: parsed.timezone,
  } : { viewerId: identity.userId, personId: identity.userId, day: '1970-01-01', timezone: 'UTC' };

  return (
    <WorkGraphProvider
      scope={scope}
      enabled={!!parsed}
      api={graphApi}
      gateway={gateway}
      useWorkGraphHook={useWorkGraph}
    >
      <WorkGraphPanelBody panel={panel} panelApi={panelApi} graphApi={graphApi} fullPage={fullPage} />
    </WorkGraphProvider>
  );
}
