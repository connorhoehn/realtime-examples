import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useLocation, useNavigate, useSearchParams } from 'react-router';
import {
  WorkActivityHeader,
  WorkGraph,
  WorkNodePane,
  WORK_ACTIVITY_DEFAULT_MAX_EFFORTS,
} from '@connorhoehn/ui-components/graph';
import { CanvasPaneLayout } from '@connorhoehn/ui-components/shared';
import {
  CollapsibleSection,
  ImageLightbox,
  InlineAlert,
  useToastOptional,
} from '@connorhoehn/ui-components/shared';
import type { WorkActivityPanelView } from '@connorhoehn/ui-components/graph';
import { useGateway, useWorkGraph } from '@connorhoehn/realtime-modules/client';
import type { ChatSidePanelApi, ChatSidePanelRef } from '@connorhoehn/ui-components/social';
import { useIdentityContext } from '../contexts/IdentityContext';
import { usePeopleDirectory } from '../hooks/usePeopleDirectory';
import { PLATFORM_API_URL } from '../utils/platformApi';
import {
  isSocialReturnPath,
  parseWorkGraphPanel,
  workGraphAskInRecordingsPath,
  workGraphFullPageReturnPath,
  workGraphFullPageSelectionSearch,
  workGraphPanelRef,
} from '../chat/workGraphPanel';
import { createWorkGraphApiClient } from './api';
import type { WorkGraphCapability, WorkGraphSelection } from './contracts';
import {
  authorizedOpenCapability,
  requireDocumentRoute,
  workGraphActionTarget,
  workGraphDrilldownDestination,
  workGraphDrilldownPath,
  workGraphRunIdOfRoute,
} from './drilldowns';
import { WorkGraphProvider } from './provider';
import { defaultWorkActivityWindow, revisionSelectionOf, workActivityData, workActivityDayBounds, workGraphQueryWindow } from './activity';
import { ASK_NO_ANSWER_TEXT } from './panes';
import { useArtifactPreviews } from './previews';
import { lightboxImages } from './previewLightbox';
import { ComputerLabView } from './ComputerLabView';
import { labViewNote } from './agentLoopFleet';
import { useAgentLoopFleet, useNudgeFleetOnNewProcesses } from './agentLoopFleet';
import { useNodeCompute } from './useNodeCompute';
import { useSourceDocuments } from './useSourceDocuments';
import type { WorkActivityAskAnswer } from './panes';
import { createWorkReference, formatWorkReferenceLabel, workReferenceLabels } from './references';
import { useActiveWorkGraph } from './useActiveWorkGraph';
import { useWorkGraphWorkspace } from './workspace';
import { WorkGraphView } from './WorkGraphView';
import { OwnerWorkGraphControls } from './OwnerWorkGraphControls';
import { workGraphCacheIdentity } from './cacheIdentity';
import { devIdentityParam } from '../utils/devIdentityLink';
import { WorkNodeViewers, useWorkNodePresenceChannel } from './WorkNodeViewers';
import { useDeckPane } from './useDeckPane';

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
  expanded,
  onExpand,
  onPopOut,
}: {
  panel: ChatSidePanelRef;
  panelApi: ChatSidePanelApi;
  graphApi: ReturnType<typeof createWorkGraphApiClient>;
  fullPage: boolean;
  /** Occupying the conversation area, whether in place or on its own route. */
  expanded: boolean;
  /** Conversation a "Reference in chat" belongs to; null uses the open one. */
  referenceChannel: string | null;
  onExpand?: () => void;
  onPopOut?: () => void;
}) {
  const parsedValue = useMemo(() => parseWorkGraphPanel(panel), [panel]);
  const identity = useIdentityContext();
  const navigate = useNavigate();
  const [searchParams, setSearchParams] = useSearchParams();
  const location = useLocation();
  const graph = useActiveWorkGraph();
  const workspace = useWorkGraphWorkspace();
  const toastApi = useToastOptional();
  // What "Open larger preview" opened — the images derive from it each render
  // so pages that land in a later preview batch join the pager as they arrive.
  const [lightbox, setLightbox] = useState<{ nodeId: string; revisionId: string; anchorId?: string } | null>(null);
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
  /**
   * A grounded question put to one authorized transcript. The platform answers
   * only from what this viewer may read; a null answer is a real result — the
   * transcript does not say — and is shown as that rather than as a failure or,
   * worse, as an answer from somewhere else.
   */
  // Declared before the details it feeds: a pane action that opens a run needs
  // the same authorized exchange the canvas uses.
  const openRef = useRef<((selection: Exclude<WorkGraphSelection, null>) => void) | null>(null);
  const openNode = useCallback((nodeId: string) => {
    openRef.current?.({ kind: 'node', id: nodeId });
  }, []);
  // "Stop run" from a pane: the handler is installed below, once the graph api exists.
  const stopRunRef = useRef<(nodeId: string) => void>(() => {});
  const stopRunAction = useCallback((nodeId: string) => { stopRunRef.current(nodeId); }, []);
  // What the last refused open said, shown in the panel because the toast
  // provider is not always above this component.
  const [openError, setOpenError] = useState<string | null>(null);
  const previewRef = useRef<((nodeId: string, revisionId: string, anchorId?: string) => void) | null>(null);
  // "Open larger preview" stays in this app and on this page: the same
  // authorized bytes the pane is already showing, in the shell's own image
  // viewer. It deliberately does NOT navigate to the document route — that is
  // what "Open presentation" is for — and it cannot be a new tab, because the
  // preview is a `no-store` object URL that only this document holds.
  const openPreview = useCallback((nodeId: string, revisionId: string, anchorId?: string) => {
    previewRef.current?.(nodeId, revisionId, anchorId);
  }, []);

  const askRef = useRef<((nodeId: string, question: string) => void) | null>(null);
  const askInRecordings = useCallback((nodeId: string, question: string) => {
    askRef.current?.(nodeId, question);
  }, []);

  const askTranscript = useCallback(async (nodeId: string, question: string): Promise<WorkActivityAskAnswer> => {
    const result = await graphApi.askTranscript(nodeId, {
      personId: parsed.personId,
      day: parsed.day,
      timezone: parsed.timezone,
      question,
    });
    const at = (value: string) => {
      const instant = Date.parse(value);
      return Number.isFinite(instant)
        ? new Intl.DateTimeFormat('en-GB', { hour: '2-digit', minute: '2-digit', hour12: false, timeZone: parsed.timezone }).format(new Date(instant))
        : value;
    };
    const citations = result.citations.map((citation) => ({
      id: citation.segmentId,
      label: `${at(citation.at)} ${citation.speaker}`,
      // Selecting a citation lands on the transcript at that exact line.
      selection: { kind: 'node' as const, id: nodeId, anchorId: citation.segmentId },
    }));
    return {
      text: result.answer ?? ASK_NO_ANSWER_TEXT,
      ...(citations.length > 0 ? { citations } : {}),
      note: `Answered from the ${result.grounding.replace(/-/g, ' ')} you are authorized to read.`,
    };
  }, [graphApi, parsed.personId, parsed.day, parsed.timezone]);

  // Every revision's COVER, and the slides of the ONE revision on screen.
  //
  // The revision's own handle is the cover; each slide or page has its own
  // beneath it, `<revisionHandle>.<anchorId>`, which the platform serves per
  // slide — that is what lets a reader paging through a deck look at the page
  // they are on rather than at its cover.
  //
  // Only the open revision's slides are fetched, and that is not an
  // optimisation for its own sake: every handle is a separate authorized
  // request, so a four-attempt deck meant thirty-two of them before the first
  // slide could appear, and for several seconds the pane showed the renderer's
  // bare "Preview unavailable" while thirty of those were for revisions nobody
  // was looking at.
  const openRevisionId = stored.selection?.kind === 'node' ? stored.selection.revisionId : undefined;
  const selectedNodeId = stored.selection?.kind === 'node' ? stored.selection.id : undefined;
  // NFR #207: a deck the viewer may open reads its revisions and the open
  // revision's slides from the deck's own caches (the editor's, the run
  // card's), not from this graph's detail and preview route.
  const deckPane = useDeckPane({
    api: graphApi,
    node: selectedNodeId ? graph.graph.nodes[selectedNodeId] : undefined,
    detail: selectedNodeId
      ? (graph.graph.activity?.details ?? []).find((candidate) => candidate.nodeId === selectedNodeId)
      : undefined,
    openRevisionId,
    idToken: identity.idToken ?? null,
  });
  const activity = useMemo(() => {
    const source = graph.graph.activity;
    const replaced = deckPane.detail;
    if (!source || !replaced) return source;
    return { ...source, details: (source.details ?? []).map((detail) => (detail.nodeId === replaced.nodeId ? replaced : detail)) };
  }, [graph.graph.activity, deckPane.detail]);
  // In priority order, because the preview cache is capped: each deck's card
  // (its newest revision's cover), then the open pane's revision and every
  // one of its slides. Older revisions' covers are not prefetched — nothing
  // draws them until a reader opens that revision (NFR #207: a 28-revision
  // deck cost 28 covers before anything was looked at). Handles the deck
  // pane serves from the document routes are left out entirely.
  const previewHandles = useMemo(() => {
    const cards: string[] = [];
    const open: string[] = [];
    for (const detail of activity?.details ?? []) {
      const revisions = detail.artifact?.revisions ?? [];
      revisions.forEach((revision, index) => {
        if (!revision.previewHandle) return;
        const selected = detail.nodeId === selectedNodeId
          && (openRevisionId ? revision.id === openRevisionId : index === revisions.length - 1);
        // Every page of the revision in the larger preview, too.
        const isOpen = selected
          || (lightbox?.nodeId === detail.nodeId && lightbox.revisionId === revision.id);
        // A card draws its deck's newest revision whatever the pane has open.
        const onCard = index === revisions.length - 1;
        if (onCard && !deckPane.owns(revision.previewHandle)) cards.push(revision.previewHandle);
        if (!isOpen) return;
        if (!onCard && !deckPane.owns(revision.previewHandle)) open.push(revision.previewHandle);
        open.push(...(revision.anchors ?? [])
          .filter((anchor) => anchor.kind === 'slide' || anchor.kind === 'page')
          .map((anchor) => `${revision.previewHandle}.${anchor.id}`)
          .filter((handle) => !deckPane.owns(handle)));
      });
    }
    return [...cards, ...open];
  }, [activity, selectedNodeId, openRevisionId, lightbox?.nodeId, lightbox?.revisionId, deckPane]);
  const previewScope = useMemo(
    () => ({ personId: parsed.personId, day: parsed.day, timezone: parsed.timezone }),
    [parsed.personId, parsed.day, parsed.timezone],
  );
  // NFR #221: pages the nodes the snapshot held back, for the "N more earlier" group.
  const fetchOmitted = useCallback(
    (after: string | undefined, limit: number, signal: AbortSignal) => graphApi.getOmitted(previewScope, after, limit, signal),
    [graphApi, previewScope],
  );
  // A failed preview retries itself with backoff and again as soon as the
  // graph stream is healthy (NFR #86).
  const previews = useArtifactPreviews(previewHandles, {
    api: graphApi,
    scope: previewScope,
    reachable: graph.status === 'ready' || graph.status === 'partial',
  });
  const previewFor = useCallback(
    (handle: string | undefined, alt: string) => (deckPane.owns(handle) ? deckPane.render(handle, alt) : previews.render(handle, alt)),
    [deckPane, previews],
  );
  const previewUrl = useCallback(
    (handle: string | undefined) => (deckPane.owns(handle) ? deckPane.url(handle) : previews.url(handle)),
    [deckPane, previews],
  );

  const activityDetails = useMemo(
    () => workActivityData({
      nodes,
      edges,
      // The same authorized layer the canvas draws from, so the pane and a
      // reference chip say what the node card says.
      v2: activity ?? null,
      now: Date.now(),
      timezone: parsed.timezone,
      askTranscript,
      previewFor,
      onOpenNode: openNode,
      onOpenPreview: openPreview,
      onStopRun: stopRunAction,
      onAskTranscript: askInRecordings,
      // Whose activity this is, so a pane's sharing clause is a fact. On your
      // own graph you are reading what you shared, not what was shared with you.
      ownedByViewer: parsed.personId === identity.userId,
    }).details,
    [nodes, edges, activity, parsed.timezone, askTranscript, previewFor, openNode, openPreview, stopRunAction, askInRecordings, parsed.personId, identity.userId],
  );

  /**
   * Whose activity this is, said the way a person would say it.
   *
   * The subtitle is three independent signals, and keeping them independent is
   * the point: presence says whether they are at their desk, sharing says they
   * chose to show you this, and a fresh lease says a process was observed
   * moving. One never implies another — "Sharing with you" stays true after
   * they close their laptop.
   */
  const people = usePeopleDirectory({ includeSelf: true });
  const person = people.find((candidate) => candidate.userId === parsed.personId);
  const isSelf = parsed.personId === identity.userId;
  const firstName = (person?.displayName ?? parsed.personId).trim().split(/\s+/)[0];
  const activityTitle = !parsedValue
    ? 'Invalid work graph'
    : isSelf ? 'Your activity' : `${firstName}’s activity`;
  const activitySubtitle = parsedValue
    ? [person?.online ? 'Working now' : 'Away', isSelf ? 'Shared by you' : 'Sharing with you'].join(' · ')
    : undefined;

  useEffect(() => {
    panelApi.setTitle(activityTitle);
  }, [panelApi, activityTitle]);

  /**
   * Clearing a selection is only believed once there is a graph to clear it
   * FROM.
   *
   * The shared renderer drops a selection whose node it cannot find, which is
   * every selection during the moment before the snapshot lands. On a deep
   * link that fired immediately: the URL was rewritten without the selection
   * and the pane never opened, and in split view it ate the first click on a
   * card while the canvas was still settling. An empty graph is "not yet",
   * not "that node is gone".
   */
  const select = useCallback((selection: WorkGraphSelection) => {
    if (!selection && Object.keys(graph.graph.nodes).length === 0) return;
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
  }, [fullPage, graph.graph.nodes, key, parsed, setSearchParams, workspace]);

  const open = useCallback(async (selection: Exclude<WorkGraphSelection, null>) => {
    const capability = authorizedOpenCapability(selection, nodes, edges);
    if (!capability) return;
    const action = await graphApi.exchangeAction({
      // Only the node is exchanged — see `workGraphActionTarget`.
      target: workGraphActionTarget(selection),
      capability,
    });
    const destination = workGraphDrilldownDestination(action);
    if (!destination) return;
    if (destination.kind === 'route') requireDocumentRoute(capability, destination.path);
    navigate(workGraphDrilldownPath(destination.path, selection, devIdentityParam(location.search)));
  }, [edges, graphApi, navigate, nodes, location.search]);

  // A refused or failed open used to be an unhandled rejection: nothing moved,
  // nothing was said, and the reader was left clicking a dead button.
  //
  // The toast is OPTIONAL — this panel is mounted outside the app's
  // ToastProvider on the standalone route, and was there too beside the chat —
  // so the message also lands in the panel itself. "Open presentation" on an
  // artifact whose node the server cannot locate is exactly this case, and it
  // was silent: the exchange answered 404 and nothing on screen changed.
  openRef.current = (selection) => {
    setOpenError(null);
    void open(selection).catch((error: unknown) => {
      const message = error instanceof Error && error.message ? error.message : 'That could not be opened.';
      setOpenError(message);
      toastApi?.toast(message, { type: 'error' });
    });
  };

  // "Stop run" is the same `view-run` exchange as "Open run": the server names
  // the run's route (or refuses), and the cancel is posted to that run. The
  // pane then shows the stop when the stream reports it, not on our say-so.
  const stopRun = useCallback(async (nodeId: string) => {
    const node = nodes.find((candidate) => candidate.id === nodeId);
    if (!node?.capabilities.includes('view-run')) return;
    const action = await graphApi.exchangeAction({ target: workGraphActionTarget({ kind: 'node', id: nodeId }), capability: 'view-run' });
    const runId = action.kind === 'route' ? workGraphRunIdOfRoute(action.path) : null;
    if (!runId) throw new Error('That run cannot be stopped from here.');
    await graphApi.cancelRun(runId, `stop-${runId}`);
  }, [graphApi, nodes]);
  stopRunRef.current = (nodeId) => {
    setOpenError(null);
    void stopRun(nodeId).catch((error: unknown) => {
      const message = error instanceof Error && error.message ? error.message : 'That run could not be stopped.';
      setOpenError(message);
      toastApi?.toast(message, { type: 'error' });
    });
  };

  /**
   * "Ask" is the same journey as "Open in Recordings", with the question
   * already written.
   *
   * It goes through the identical `view-transcript` exchange — a reader who
   * may not open the recording is refused by the server here too — and then
   * carries four things the Recordings page cannot know on its own: which
   * conversation the answer belongs to, which transcript node the question is
   * addressed to, the scope that node lives in, and the draft itself. None of
   * that is a grant; the Ask route authorizes the transcript for itself.
   */
  const askElsewhere = useCallback(async (nodeId: string, question: string) => {
    const node = nodes.find((candidate) => candidate.id === nodeId);
    if (!node?.capabilities.includes('view-transcript')) return;
    const action = await graphApi.exchangeAction({
      target: { kind: 'node', id: nodeId },
      capability: 'view-transcript',
    });
    const destination = workGraphDrilldownDestination(action);
    if (destination?.kind !== 'route') return;
    // On the standalone route the originating conversation is `?from=`; beside
    // a chat it is simply the page the reader is on, panel state and all, so
    // coming back restores the graph they left open.
    const here = `${location.pathname}${location.search}`;
    const from = fullPage ? workGraphFullPageReturnPath(searchParams) : (isSocialReturnPath(here) ? here : null);
    navigate(workGraphAskInRecordingsPath(destination.path, {
      from,
      transcriptNodeId: nodeId,
      personId: parsed.personId,
      day: parsed.day,
      timezone: parsed.timezone,
      question,
    }));
  }, [fullPage, graphApi, location.pathname, location.search, navigate, nodes, parsed.day, parsed.personId, parsed.timezone, searchParams]);

  askRef.current = (nodeId, question) => {
    void askElsewhere(nodeId, question).catch((error: unknown) => {
      toastApi?.toast(
        error instanceof Error && error.message ? error.message : 'That transcript could not be opened.',
        { type: 'error' },
      );
    });
  };

  previewRef.current = (nodeId, revisionId, anchorId) => {
    const detail = (activity?.details ?? []).find((candidate) => candidate.nodeId === nodeId);
    const revision = detail?.artifact?.revisions?.find((candidate) => candidate.id === revisionId);
    // Every page of the revision, opened on the one the reader has open.
    const { images } = lightboxImages(revision, anchorId, previewUrl, (anchor) => lightboxCaption(nodeId, revisionId, anchor));
    if (!images.length) {
      toastApi?.toast('No preview is available for this revision.', { type: 'info' });
      return;
    }
    setLightbox({ nodeId, revisionId, ...(anchorId ? { anchorId } : {}) });
  };
  const lightboxCaption = (nodeId: string, revisionId: string, anchorId: string | undefined) => formatWorkReferenceLabel(workReferenceLabels(
    { kind: 'node', id: nodeId, revisionId, ...(anchorId ? { anchorId } : {}) },
    graph.graph.nodes[nodeId],
    activityDetails[nodeId],
  ));
  const lightboxView = lightbox
    ? lightboxImages(
      (activity?.details ?? []).find((candidate) => candidate.nodeId === lightbox.nodeId)
        ?.artifact?.revisions?.find((candidate) => candidate.id === lightbox.revisionId),
      lightbox.anchorId,
      previewUrl,
      (anchor) => lightboxCaption(lightbox.nodeId, lightbox.revisionId, anchor),
    )
    : null;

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

  /**
   * Which body the panel shows. It lives in the URL (`panel.view=lab`) so a
   * pasted link opens on the lab the sender was looking at, and so switching
   * back and forth does not lose the day, the person or the selection — every
   * other panel field rides the same `panel.*` keys and `select` rewrites all
   * of them together.
   */
  const panelView: WorkActivityPanelView = parsed.view === 'lab' ? 'lab' : 'activity';
  const setPanelView = useCallback((next: WorkActivityPanelView) => {
    setSearchParams((current) => {
      const nextPanel = workGraphPanelRef({
        ...parsed,
        ...(next === 'lab' ? { view: 'lab' as const } : {}),
      });
      if (next !== 'lab') delete nextPanel.params?.view;
      const params = new URLSearchParams(current);
      params.set('panel', `${nextPanel.kind}:${nextPanel.id}`);
      for (const name of [...params.keys()]) if (name.startsWith('panel.')) params.delete(name);
      for (const [name, value] of Object.entries(nextPanel.params ?? {})) params.set(`panel.${name}`, value);
      return params;
    });
  }, [parsed, setSearchParams]);

  /**
   * How many parallel efforts the canvas draws.
   *
   * The renderer fits everything it is given into one pane, so a real
   * nine-effort day landed at roughly 0.12 zoom — a map of the work rather
   * than anything readable. Two lanes is the renderer's own default and the
   * host's too; the rest are one choice away in the header, and that choice
   * rides the URL beside the day, the person and the selection so a pasted
   * link opens on the same lanes the sender was looking at.
   */
  const effortCount = graph.graph.activity?.efforts?.length ?? 0;
  const maxEfforts = parsed.maxEfforts ?? WORK_ACTIVITY_DEFAULT_MAX_EFFORTS;
  const setMaxEfforts = useCallback((next: number) => {
    setSearchParams((current) => {
      // The standalone route's parser reads UNPREFIXED fields, exactly as the
      // selection does — see `select`.
      if (fullPage) {
        const params = new URLSearchParams(current);
        if (next === WORK_ACTIVITY_DEFAULT_MAX_EFFORTS) params.delete('max');
        else params.set('max', String(next));
        return params;
      }
      const nextPanel = workGraphPanelRef({ ...parsed, maxEfforts: next });
      const params = new URLSearchParams(current);
      params.set('panel', `${nextPanel.kind}:${nextPanel.id}`);
      for (const name of [...params.keys()]) if (name.startsWith('panel.')) params.delete(name);
      for (const [name, value] of Object.entries(nextPanel.params ?? {})) params.set(`panel.${name}`, value);
      return params;
    });
  }, [fullPage, parsed, setSearchParams]);

  // A revision is drawn inside its deck's card, so selecting one opens the
  // deck at that revision instead of a near-empty pane over a canvas with
  // nothing to focus (Loop 36 (activity)).
  const revisionTarget = revisionSelectionOf(stored.selection, graph.graph.nodes, edges, activity?.details);
  useEffect(() => {
    if (revisionTarget) select(revisionTarget);
  }, [revisionTarget?.id, revisionTarget?.revisionId]); // eslint-disable-line react-hooks/exhaustive-deps

  // The node whose pane is open. Read here rather than beside the pane because
  // the compute session behind it is a hook, and hooks cannot sit below the
  // invalid-link guard.
  const selectedNode = stored.selection?.kind === 'node'
    ? graph.graph.nodes[stored.selection.id]
    : undefined;

  /**
   * The person whose activity this is, which for a run node IS its requester:
   * the graph only projects a pipeline run onto the person who triggered it.
   * So the owner row names them, and "Shared with you" is simply the reader
   * being somebody else.
   */
  const computeOwner = useMemo(() => ({
    id: parsed.personId,
    name: person?.displayName ?? parsed.personId,
    ...(person?.avatarUrl ? { avatarUrl: person.avatarUrl } : {}),
  }), [parsed.personId, person?.displayName, person?.avatarUrl]);

  /**
   * The clause beside the view switch, derived rather than asserted.
   *
   * It used to read "Shared work · newest first" on every panel, including
   * your own — where nothing has been shared with you. Both halves are facts
   * the host holds: whose graph this is, and that `buildWorkActivityPresentation`
   * orders efforts by freshness descending. With no authorized effort yet there
   * is no ordering to describe, so only the first half is said.
   */
  const activityViewNote = useMemo(() => {
    const whose = parsed.personId === identity.userId ? 'Your work' : 'Shared work';
    const efforts = graph.graph.activity?.efforts?.length ?? 0;
    return efforts > 1 ? `${whose} · newest first` : whose;
  }, [parsed.personId, identity.userId, graph.graph.activity]);

  const openLab = useCallback(() => setPanelView('lab'), [setPanelView]);
  const nodeCompute = useNodeCompute({
    api: graphApi,
    node: selectedNode,
    timezone: parsed.timezone,
    owner: computeOwner,
    onOpenLab: openLab,
  });
  // NFR #153: who else has this node open, on a channel its own rule guards.
  const nodePresenceChannel = useWorkNodePresenceChannel({
    api: graphApi,
    node: selectedNode,
    personId: parsed.personId,
    viewer: identity.idToken ?? null,
  });

  /**
   * SOURCES USED, said the way the Documents explorer says it.
   *
   * The graph alone can only name a source, and its label there can be a
   * generic, disclosure-safe stand-in ("Project documents") rather than the
   * document's own title — the graph says a source was cited before it knows
   * the viewer holds `view-document` on it. Its real title, its type, its
   * revision count and where it sits in the tree are all the explorer's own
   * facts, resolved per row through that authorized exchange. A row that does
   * not resolve — the viewer may see it but not open it — keeps the label the
   * server sent rather than being told the document's real name or where it
   * lives.
   */
  const paneDetail = selectedNode ? activityDetails[selectedNode.id] : undefined;
  const sourceNodeIds = useMemo(
    () => (paneDetail?.sections?.sources ?? []).map((row) => row.id),
    [paneDetail],
  );
  const nodesById = useMemo(() => new Map(Object.entries(graph.graph.nodes)), [graph.graph.nodes]);
  // The newest revision's own number: the detail lists only a deck's newest
  // page of revisions (NFR #207), so its length is not the count.
  const revisionCountOf = useCallback(
    (nodeId: string) => {
      const revisions = (graph.graph.activity?.details ?? [])
        .find((candidate) => candidate.nodeId === nodeId)?.artifact?.revisions;
      const numbered = /^v(\d+)$/.exec(revisions?.[revisions.length - 1]?.id ?? '');
      return numbered ? Number(numbered[1]) : revisions?.length;
    },
    [graph.graph.activity],
  );
  const sourceRowOf = useSourceDocuments({
    api: graphApi,
    nodeIds: sourceNodeIds,
    nodesById,
    revisionCountOf,
    viewer: identity.idToken ?? null,
  });
  const paneDetailWithSources = useMemo(() => {
    if (!paneDetail?.sections?.sources?.length) return paneDetail;
    const sources = paneDetail.sections.sources.map((row) => {
      const resolved = sourceRowOf(row.id, row.title);
      return resolved ? { ...row, title: resolved.title, ...(resolved.meta ? { meta: resolved.meta } : {}) } : row;
    });
    return { ...paneDetail, sections: { ...paneDetail.sections, sources } };
  }, [paneDetail, sourceRowOf]);

  // Read whenever the switch is on screen — which is always — because the
  // header's clause beside it ("1 working · 4 loops today") is about what the
  // lab HOLDS, and a count that only appears once you are already there is a
  // count nobody needed.
  const fleet = useAgentLoopFleet({
    idToken: identity.idToken,
    personId: parsed.personId,
    day: parsed.day,
    timezone: parsed.timezone,
    enabled: !fullPage,
  });
  // A loop started in another window arrives as a new run node on this
  // graph's push; re-read the fleet then, not on its 30 s poll (NFR #133).
  useNudgeFleetOnNewProcesses(nodes, graph.status === 'ready' || graph.status === 'partial');

  if (!parsedValue) return <p className="p-4 text-sm text-text-secondary">This work graph link is invalid.</p>;

  // The fourth column of the Social grid — rail | chat | graph | pane. The
  // renderer would place it for us, but the host owns this page's layout, so
  // it asks for `none` and hands the pane to `CanvasPaneLayout`, which gives it
  // a column only while the canvas keeps its floor beside it, overlays it
  // below that, and lets the reader fold it to a rail (NFR #173: at 1280×720
  // the fixed 340 px column left the canvas a 240 px sliver). A node with no
  // authorized detail still opens a pane: the node's own title and status are
  // the honest minimum.
  const nodePane = selectedNode && stored.selection?.kind === 'node' ? (
    <WorkNodePane
      node={selectedNode}
      // The authorized detail, plus the live session behind it when this node
      // turned out to be an agent loop. Merged here rather than in
      // `activityDetails` because only the OPEN pane's run is read.
      detail={nodeCompute.compute
        ? { ...paneDetailWithSources, compute: nodeCompute.compute }
        : paneDetailWithSources}
      selection={stored.selection}
      onSelectionChange={select}
      // The canvas's liveness (the same window the view derives when none is
      // stored), so a lapsed lease reads "updates delayed" here as on the card.
      live={(stored.window ?? defaultWorkActivityWindow(workActivityDayBounds(parsed.day, parsed.timezone), Date.now())).following}
      onClose={() => select(null)}
      // Through the ref, which catches: calling `open` directly here left a
      // refused exchange as an unhandled rejection and a dead button.
      onOpen={(selection) => openRef.current?.(selection)}
      onReference={reference}
      headerAccessory={<WorkNodeViewers channel={nodePresenceChannel} />}
      className="h-full w-full"
      data-testid="work-node-pane"
    />
  ) : null;

  return (
    <div className={fullPage ? 'work-graph-page-content' : 'flex min-h-0 h-full flex-col'} data-testid="active-work-graph-panel">
      {/* The one header this panel gets, drawn here rather than by the
          renderer: a person with no authorized effort yet still has a name and
          a state, and a header that appears only once there is a graph to draw
          leaves the pane anonymous exactly when the reader is wondering what
          they are looking at. */}
      <WorkActivityHeader
        title={activityTitle}
        subtitle={activitySubtitle}
        expanded={expanded}
        onExpand={onExpand}
        onPopOut={onPopOut}
        onClose={panelApi.close}
        view={panelView}
        onViewChange={setPanelView}
        // The cap belongs to the graph, so the control is offered only while
        // the graph is the body. The renderer hides it below two efforts.
        effortCount={effortCount}
        maxEfforts={maxEfforts}
        {...(panelView === 'activity' ? { onMaxEffortsChange: setMaxEfforts } : {})}
        viewNote={panelView === 'lab' ? labViewNote(fleet.loops) : activityViewNote}
        data-testid="work-activity-header"
      />
      {openError && (
        <InlineAlert tone="error" onDismiss={() => setOpenError(null)} className="mx-3 mt-2" data-testid="work-graph-open-error">
          {openError}
        </InlineAlert>
      )}
      <div className={`relative flex min-h-0 flex-1${fullPage ? ' work-graph-page-row' : ''}`}>
      {panelView === 'lab' ? (
        <ComputerLabView
          idToken={identity.idToken}
          personId={parsed.personId}
          day={parsed.day}
          timezone={parsed.timezone}
          focusRunId={nodeCompute.runId}
          className="flex min-h-0 flex-1 flex-col"
        />
      ) : (
      <CanvasPaneLayout pane={nodePane} expandKey={selectedNode?.id} paneLabel="node details" data-testid="work-graph-canvas-layout">
      <WorkGraphView
        component={WorkGraph}
        day={parsed.day}
        timezone={parsed.timezone}
        mode={expanded ? 'full' : 'split'}
        detailsPlacement="none"
        askTranscript={askTranscript}
        previewFor={previewFor}
        onOpenNode={openNode}
        onOpenPreview={openPreview}
        onAskTranscript={askInRecordings}
        selection={stored.selection}
        viewport={stored.viewport}
        // Time range, follow-now and effort focus survive leaving and coming
        // back, keyed by viewer/organization/person/day/timezone like the
        // selection and viewport already were.
        activityWindow={stored.window}
        activityView={stored.activityView}
        // Controlled from the URL: the header above is this panel's own, so
        // the renderer draws no second control of its own.
        maxEfforts={maxEfforts}
        onMaxEffortsChange={setMaxEfforts}
        onActivityWindowChange={(next) => workspace.updateWindow(key, next)}
        onActivityViewChange={(next) => workspace.updateActivityView(key, next)}
        fetchOmitted={fetchOmitted}
        className={fullPage ? 'work-graph-page-view' : 'min-h-0 flex-1'}
        onSelectionChange={select}
        onViewportChange={(viewport) => workspace.updateViewport(key, viewport)}
        // Through the ref, which catches: calling `open` directly here left a
      // refused exchange as an unhandled rejection and a dead button.
      onOpen={(selection) => openRef.current?.(selection)}
        onReference={reference}
        onRequestCollaboration={(selection, capability) => { void requestCollaboration(selection, capability); }}
      />
      </CanvasPaneLayout>
      )}
      </div>
      {/* The shell's own image viewer, not a new tab: these bytes are a
          viewer-scoped object URL this document holds and nothing else can. */}
      <ImageLightbox
        images={lightboxView?.images ?? []}
        openIndex={lightboxView?.images.length ? lightboxView.index : null}
        onNavigate={(index) => {
          const anchorId = lightboxView?.anchorIds[index];
          setLightbox((current) => (current ? { nodeId: current.nodeId, revisionId: current.revisionId, ...(anchorId ? { anchorId } : {}) } : current));
          // The pane's pager follows: paging to slide 3 in the lightbox and
          // closing it left the pane — and "Reference in chat" — on slide 2.
          if (anchorId && lightbox && stored.selection?.kind === 'node' && stored.selection.id === lightbox.nodeId) {
            select({ ...stored.selection, revisionId: lightbox.revisionId, anchorId });
          }
        }}
        onClose={() => setLightbox(null)}
      />
      {/* THE CONTROLS MUST NOT EAT THE BODY.
          They are a sibling of the graph in a flex column and carried no
          `shrink-0`, so flexbox resolved their full content height first and
          shrank `flex-1` above them — on an account with a few work items the
          canvas and the details pane collapsed to zero height, which is why
          the pane rendered its chrome over an empty column and the Computer
          Lab body did not appear at all. Bounded and scrollable, they keep
          their own space and take none of the body's. */}
      {/* In the side panel they start folded to one row and step aside while
          a node's pane is open: at a 1280×577 viewport the open controls took
          195 of the panel's 488 px, the pane's body got 104 px and the page
          scrolled (loop 2026-09-23). The full page scrolls, so there they
          stay open. */}
      {parsed.personId === identity.userId && (
        <div
          className={`max-h-[40%] shrink-0 overflow-y-auto border-t border-border${!fullPage && nodePane ? ' hidden' : ''}`}
          data-testid="work-graph-owner-controls-region"
          data-folded-for-pane={!fullPage && nodePane ? 'true' : undefined}
        >
          {fullPage ? (
            <OwnerWorkGraphControls api={graphApi} nodes={nodes} edges={edges} />
          ) : (
            <CollapsibleSection title="Sharing and requests" defaultOpen={false} storageKey="work-graph-owner-controls">
              <OwnerWorkGraphControls api={graphApi} nodes={nodes} edges={edges} />
            </CollapsibleSection>
          )}
        </div>
      )}
    </div>
  );
}

export function ActiveWorkGraphPanel({
  panel,
  api: panelApi,
  fullPage = false,
  expanded,
  referenceChannel = null,
  onExpand,
  onPopOut,
}: {
  panel: ChatSidePanelRef;
  api: ChatSidePanelApi;
  fullPage?: boolean;
  /** In-place expansion. Defaults to `fullPage`, which is always expanded. */
  expanded?: boolean;
  referenceChannel?: string | null;
  /** Offered in the renderer's own header; the host owns the layout change. */
  onExpand?: () => void;
  onPopOut?: () => void;
}) {
  const parsed = parseWorkGraphPanel(panel);
  const identity = useIdentityContext();
  const gateway = useGateway();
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

  // The interval the SERVER is asked for: the whole local day, and nothing
  // about the visible window. Memoized on person/day/timezone alone — anything
  // else in these deps restarts the subscription, which is what put "Loading
  // shared work…" on screen every time a time handle moved.
  const queryWindow = useMemo(
    () => workGraphQueryWindow(workActivityDayBounds(queryScope.day, queryScope.timezone)),
    [queryScope.day, queryScope.timezone],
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
        expanded={expanded ?? fullPage}
        referenceChannel={referenceChannel}
        onExpand={onExpand}
        onPopOut={onPopOut}
      />
    </WorkGraphProvider>
  );
}
