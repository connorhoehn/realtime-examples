import { useCallback, useEffect, useMemo } from 'react';
import { useNavigate, useSearchParams } from 'react-router';
import { WorkGraph, WorkNodePane } from '@connorhoehn/ui-components/graph';
import { useGateway, useWorkGraph } from '@connorhoehn/realtime-modules/client';
import type { ChatSidePanelApi, ChatSidePanelRef } from '@connorhoehn/ui-components/social';
import { useIdentityContext } from '../contexts/IdentityContext';
import { PLATFORM_API_URL } from '../utils/platformApi';
import {
  parseWorkGraphPanel,
  workGraphFullPageSelectionSearch,
  workGraphPanelRef,
} from '../chat/workGraphPanel';
import { createWorkGraphApiClient } from './api';
import type { WorkGraphCapability, WorkGraphSelection } from './contracts';
import { authorizedOpenCapability, workGraphDrilldownDestination } from './drilldowns';
import { WorkGraphProvider } from './provider';
import { workActivityData, workActivityDayBounds, workGraphQueryWindow } from './activity';
import { createWorkReference, workReferenceLabels } from './references';
import { useActiveWorkGraph } from './useActiveWorkGraph';
import { useWorkGraphWorkspace } from './workspace';
import { WorkGraphView } from './WorkGraphView';
import { OwnerWorkGraphControls } from './OwnerWorkGraphControls';
import { workGraphCacheIdentity } from './cacheIdentity';

function scopeKey(personId: string, day: string, timezone: string): string {
  return `${personId}\u0000${day}\u0000${timezone}`;
}

/** One key for the whole viewer/organization/person/day/timezone scope. */
function viewKey(identity: { userId: string; idToken: string | null }, parsed: { personId: string; day: string; timezone: string }): string {
  return `${workGraphCacheIdentity(identity.userId, identity.idToken)}\u0000${scopeKey(parsed.personId, parsed.day, parsed.timezone)}`;
}

function WorkGraphPanelBody({
  panel,
  panelApi,
  graphApi,
  fullPage,
  referenceChannel,
}: {
  panel: ChatSidePanelRef;
  panelApi: ChatSidePanelApi;
  graphApi: ReturnType<typeof createWorkGraphApiClient>;
  fullPage: boolean;
  /** Conversation a "Reference in chat" belongs to; null uses the open one. */
  referenceChannel: string | null;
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

  const key = viewKey(identity, parsed);
  const stored = workspace.view(key, parsed.selection ?? null);
  const nodes = useMemo(() => Object.values(graph.graph.nodes), [graph.graph.nodes]);
  const edges = useMemo(() => Object.values(graph.graph.edges), [graph.graph.edges]);
  // The same pure adapter the view renders from, so a reference chip names the
  // revision and slide the viewer is actually looking at. Cheap, and it keeps
  // the labels out of the view's callback signature.
  const activityDetails = useMemo(
    () => workActivityData({
      nodes,
      edges,
      // The same authorized layer the canvas draws from, so the pane and a
      // reference chip say what the node card says.
      v2: graph.graph.activity ?? null,
      now: Date.now(),
      timezone: parsed.timezone,
    }).details,
    [nodes, edges, graph.graph.activity, parsed.timezone],
  );

  useEffect(() => {
    panelApi.setTitle(parsedValue
      ? (parsed.personId === identity.userId ? 'Your active work' : 'Active work')
      : 'Invalid work graph');
  }, [panelApi, parsed.personId, parsedValue, identity.userId]);

  const select = useCallback((selection: WorkGraphSelection) => {
    workspace.updateSelection(key, selection);
    setSearchParams((current) => {
      // The standalone route's parser reads UNPREFIXED day/timezone/selection
      // fields. Writing `panel.*` there wrote state nothing reads back and
      // left a `panel=` key on a page that has no side panel.
      if (fullPage) {
        return workGraphFullPageSelectionSearch(
          selection ? { kind: selection.kind, id: selection.id } : null,
          current,
        );
      }
      const nextPanel = workGraphPanelRef({ ...parsed, ...(selection ? { selection } : {}) });
      if (!selection) delete nextPanel.params?.selectionKind;
      if (!selection) delete nextPanel.params?.selectionId;
      const next = new URLSearchParams(current);
      next.set('panel', `${nextPanel.kind}:${nextPanel.id}`);
      for (const name of [...next.keys()]) if (name.startsWith('panel.')) next.delete(name);
      for (const [name, value] of Object.entries(nextPanel.params ?? {})) next.set(`panel.${name}`, value);
      return next;
    });
  }, [fullPage, key, parsed, setSearchParams, workspace]);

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

  // Never sends. The chip lands in the ORIGINATING conversation's draft — the
  // one the graph was opened beside, which on the standalone route is the
  // `?from=` conversation rather than whatever was last selected.
  const reference = useCallback((selection: Exclude<WorkGraphSelection, null>) => {
    workspace.addReference(
      createWorkReference(parsed, selection, new Date().toISOString()),
      referenceChannel ?? undefined,
      workReferenceLabels(selection, graph.graph.nodes[selection.id], activityDetails[selection.id]),
    );
  }, [activityDetails, graph.graph.nodes, parsed, referenceChannel, workspace]);

  if (!parsedValue) return <p className="p-4 text-sm text-text-secondary">This work graph link is invalid.</p>;

  // The fourth column of the Social grid — rail | chat | graph | pane. The
  // renderer would place it for us, but the host owns this page's layout, so
  // it asks for `none` and puts the pane in its own grid where the activity
  // header spans both columns. A node with no authorized detail still opens a
  // pane: the node's own title and status are the honest minimum.
  const selectedNode = stored.selection?.kind === 'node'
    ? graph.graph.nodes[stored.selection.id]
    : undefined;
  const nodePane = selectedNode && stored.selection?.kind === 'node' ? (
    <WorkNodePane
      node={selectedNode}
      detail={activityDetails[selectedNode.id]}
      selection={stored.selection}
      onSelectionChange={select}
      onClose={() => select(null)}
      onOpen={(selection) => { void open(selection); }}
      onReference={reference}
      className="w-[340px] shrink-0 border-l border-border"
      data-testid="work-node-pane"
    />
  ) : null;

  return (
    <div className={fullPage ? 'work-graph-page-content' : 'flex min-h-0 h-full flex-col'} data-testid="active-work-graph-panel">
      <div className="flex min-h-0 flex-1">
      <WorkGraphView
        component={WorkGraph}
        day={parsed.day}
        timezone={parsed.timezone}
        mode={fullPage ? 'full' : 'split'}
        detailsPlacement="none"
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
        onReference={reference}
        onRequestCollaboration={(selection, capability) => { void requestCollaboration(selection, capability); }}
      />
      {nodePane}
      </div>
      {parsed.personId === identity.userId && (
        <OwnerWorkGraphControls api={graphApi} nodes={nodes} edges={edges} />
      )}
    </div>
  );
}

export function ActiveWorkGraphPanel({
  panel,
  api: panelApi,
  fullPage = false,
  referenceChannel = null,
}: {
  panel: ChatSidePanelRef;
  api: ChatSidePanelApi;
  fullPage?: boolean;
  referenceChannel?: string | null;
}) {
  const parsed = parseWorkGraphPanel(panel);
  const identity = useIdentityContext();
  const gateway = useGateway();
  const workspace = useWorkGraphWorkspace();
  const graphApi = useMemo(() => createWorkGraphApiClient({
    baseUrl: PLATFORM_API_URL,
    getAccessToken: () => identity.idToken,
  }), [identity.idToken]);
  const fallbackScope = { personId: identity.userId, day: '1970-01-01', timezone: 'UTC' };
  const queryScope = parsed ?? fallbackScope;
  const scope = useMemo(() => ({
    viewerId: identity.userId,
    personId: queryScope.personId,
    day: queryScope.day,
    timezone: queryScope.timezone,
  }), [identity.userId, queryScope.personId, queryScope.day, queryScope.timezone]);

  // The interval the SERVER is asked for. Memoized on the chosen range alone:
  // the hook re-handshakes whenever this object's contents change, and while
  // the viewer is following now that range is the whole local day, not the
  // fifteen minutes on screen. Nothing else here may restart the handshake.
  // Same initial selection the body passes, so this read cannot be the one
  // that seeds the scope with "nothing selected" and drops a link's node.
  const chosenWindow = workspace.view(viewKey(identity, queryScope), parsed?.selection ?? null).window;
  const stableWindow = chosenWindow?.following === false
    ? `${chosenWindow.start}\u0000${chosenWindow.end}`
    : 'following';
  const queryWindow = useMemo(
    () => workGraphQueryWindow(chosenWindow, workActivityDayBounds(queryScope.day, queryScope.timezone)),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [stableWindow, queryScope.day, queryScope.timezone],
  );

  return (
    <WorkGraphProvider
      scope={scope}
      enabled={!!parsed}
      schemaVersion={2}
      window={queryWindow}
      api={graphApi}
      gateway={gateway}
      useWorkGraphHook={useWorkGraph}
    >
      <WorkGraphPanelBody
        panel={panel}
        panelApi={panelApi}
        graphApi={graphApi}
        fullPage={fullPage}
        referenceChannel={referenceChannel}
      />
    </WorkGraphProvider>
  );
}
