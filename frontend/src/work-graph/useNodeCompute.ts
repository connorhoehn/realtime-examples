// frontend/src/work-graph/useNodeCompute.ts
//
// The compute session behind the SELECTED node, live.
//
// Two steps, and the first one is the security-relevant one. A node id is
// opaque, so the run id is obtained from the authorized action exchange — the
// same `POST /api/work-graph/actions` the canvas uses to open a run — and only
// for a node whose disclosed capabilities already include `view-run`. A viewer
// who does not hold it never makes the call and never gets a pane body.
//
// The second step is the ordinary loop read: `useAgentLoop` polls the summary
// and streams the tail, exactly as the chat lab does, so a run opened from the
// graph and the same run opened in chat show the same numbers from the same
// two sources.
//
// ONE node at a time, on purpose. Resolving every run node in a day's graph
// would be a POST and a poll per node for panes nobody has opened.

import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useNavigate } from 'react-router';
import { useIdentityContext } from '../contexts/IdentityContext';
import { useAgentLoop } from '../hooks/useAgentLoop';
import { PLATFORM_API_URL } from '../utils/platformApi';
import type { WorkGraphApiClient } from './api';
import {
  agentLoopRunIdFromPath,
  agentLoopRunPath,
  buildWorkComputeDetail,
  isAgentLoopRoute,
  isComputeNode,
  type WorkComputeDetail,
} from './compute';
import type { ViewerWorkNode } from './contracts';

export interface UseNodeComputeOptions {
  api: Pick<WorkGraphApiClient, 'exchangeAction'>;
  /** The selected node, or undefined when nothing that could be a run is open. */
  node: ViewerWorkNode | undefined;
  timezone: string;
  /** Whose activity this graph is; the run's requester, and so its owner. */
  owner: { id: string; name: string; avatarUrl?: string };
  /** Hands the whole session to the Computer Lab view of the same panel. */
  onOpenLab?: (runId: string) => void;
}

export interface NodeComputeResult {
  compute?: WorkComputeDetail;
  /** The run behind the selected node, once the exchange has named it. */
  runId: string | null;
}

/** "09:15" in the graph's timezone, or nothing when the run recorded no start. */
function timeOfDay(value: string | undefined, timezone: string): string | undefined {
  if (!value) return undefined;
  const at = Date.parse(value);
  if (!Number.isFinite(at)) return undefined;
  return new Intl.DateTimeFormat('en-GB', {
    hour: '2-digit', minute: '2-digit', hour12: false, timeZone: timezone,
  }).format(new Date(at));
}

export function useNodeCompute({
  api, node, timezone, owner, onOpenLab,
}: UseNodeComputeOptions): NodeComputeResult {
  const identity = useIdentityContext();
  const navigate = useNavigate();
  const [runId, setRunId] = useState<string | null>(null);

  // nodeId → runId, or null for "asked, and it is not an agent loop". Both
  // answers are worth keeping: without the null the pane re-POSTs every time
  // the reader clicks back onto a terminal node that has no loop behind it.
  const resolved = useRef(new Map<string, string | null>());
  const nodeId = isComputeNode(node) ? node!.id : undefined;

  useEffect(() => {
    if (!nodeId) { setRunId(null); return undefined; }
    const cached = resolved.current.get(nodeId);
    if (cached !== undefined) { setRunId(cached); return undefined; }
    let live = true;
    setRunId(null);
    void (async () => {
      let found: string | null = null;
      try {
        const action = await api.exchangeAction({
          target: { kind: 'node', id: nodeId },
          capability: 'view-run',
        });
        // The route is authorized for every pipeline run, not only agent
        // loops — a seeded run like "Generate presentation" resolves to one
        // just as validly. Only a route naming the loop pipeline is fetched
        // from `/api/agent-loops`; anything else renders the node's ordinary
        // run pane, with no network call and no 404.
        if (action.kind === 'route' && isAgentLoopRoute(action.path)) {
          found = agentLoopRunIdFromPath(action.path);
        }
      } catch {
        // A refused or unavailable exchange is not an error the graph should
        // interrupt for: the node keeps its ordinary pane, which is what a
        // viewer without the capability is meant to see.
        found = null;
      }
      resolved.current.set(nodeId, found);
      if (live) setRunId(found);
    })();
    return () => { live = false; };
  }, [api, nodeId]);

  const loop = useAgentLoop({
    apiBaseUrl: PLATFORM_API_URL,
    idToken: identity.idToken,
    runId,
  });

  const { downloadFile } = loop;
  const onDownload = useCallback(
    (fileId: string, name: string) => downloadFile(fileId, name),
    [downloadFile],
  );

  const view = loop.loop;
  const openInNew = useCallback(() => {
    if (view) navigate(agentLoopRunPath(view));
  }, [navigate, view]);
  const openLab = useCallback(() => {
    if (runId) onOpenLab?.(runId);
  }, [onOpenLab, runId]);

  const compute = useMemo(() => {
    if (!view || !runId) return undefined;
    return buildWorkComputeDetail({
      view,
      status: loop.status,
      steps: loop.steps,
      events: loop.events,
      owner,
      shared: owner.id !== identity.userId,
      ...(timeOfDay(view.startedAt, timezone) ? { startedAtLabel: timeOfDay(view.startedAt, timezone)! } : {}),
      ...(loop.notice ? { notice: loop.notice } : {}),
      ...(loop.shellUrl ? { shellUrl: loop.shellUrl } : {}),
      onOpenShell: loop.requestShell,
      onOpenInNew: openInNew,
      ...(onOpenLab ? { onOpenLab: openLab } : {}),
      onDownload,
    });
  }, [
    view, runId, loop.status, loop.steps, loop.events, loop.notice, loop.shellUrl,
    loop.requestShell, owner, identity.userId, timezone, openInNew, openLab, onOpenLab, onDownload,
  ]);

  return { ...(compute ? { compute } : {}), runId };
}

export default useNodeCompute;
