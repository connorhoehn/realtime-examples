import { useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import type { WorkActivityView, WorkActivityWindow } from '@connorhoehn/ui-components/graph';
import type { WorkActivityAskAnswer } from './panes';
import {
  buildWorkActivityPresentation,
  defaultWorkActivityWindow,
  followingWorkActivityWindow,
  workActivityDayBounds,
} from './activity';
import type {
  WorkGraphCapability,
  WorkGraphComponent,
  WorkGraphSelection,
  WorkGraphViewport,
} from './contracts';
import { useActiveWorkGraph } from './useActiveWorkGraph';
import { useOmittedWork, type FetchOmittedPage } from './useOmittedWork';

/**
 * How often a following window is advanced. Coarse on purpose: the point is
 * that "now" keeps moving, not that it is accurate to the frame, and every
 * tick is a state write in the host.
 */
export const FOLLOW_NOW_TICK_MS = 15_000;

/**
 * How long a handshake may sit in `loading` before the panel says so.
 *
 * A snapshot that never answers is indistinguishable from one still on its
 * way, and "Loading shared work…" forever is the worst version of that: it
 * tells the reader nothing and offers them nothing. After this the panel says
 * the work is unavailable and shows Retry, which is both honest and a way out.
 */
export const HANDSHAKE_STALL_MS = 20_000;

const FALLBACK_DAY = '1970-01-01';
const FALLBACK_TIMEZONE = 'UTC';

export interface WorkGraphViewProps {
  component: WorkGraphComponent;
  selection: WorkGraphSelection;
  viewport: WorkGraphViewport;
  className?: string;
  day?: string;
  timezone?: string;
  /** Split beside a conversation, or the deliberate full view. */
  mode?: 'split' | 'full';
  /**
   * Where the selected node's pane goes. The Social host owns its own fourth
   * column and passes 'none'; a host with no grid of its own lets the renderer
   * place it.
   */
  detailsPlacement?: 'auto' | 'column' | 'overlay' | 'none';
  activityTitle?: string;
  activitySubtitle?: string;
  expanded?: boolean;
  onExpand?(): void;
  onPopOut?(): void;
  onClosePanel?(): void;
  /** Persisted per viewer/person/day/timezone; a default is derived when absent. */
  activityWindow?: WorkActivityWindow | null;
  activityView?: WorkActivityView | null;
  /**
   * How many parallel efforts the canvas may draw, defaulting in the renderer
   * to `WORK_ACTIVITY_DEFAULT_MAX_EFFORTS` (2); `WORK_ACTIVITY_ALL_EFFORTS`
   * (0) lifts the cap. Passed straight through — with `onMaxEffortsChange` the
   * renderer is controlled by the host rather than owning the cap itself.
   */
  maxEfforts?: number;
  onMaxEffortsChange?(maxEfforts: number): void;
  onActivityWindowChange?(window: WorkActivityWindow): void;
  /** NFR #221: pages the nodes the snapshot held back; without it no group is drawn. */
  fetchOmitted?: FetchOmittedPage;
  onActivityViewChange?(view: WorkActivityView): void;
  onFeedback?(selection: Exclude<WorkGraphSelection, null>): void;
  /** Host-owned grounded transcript query, passed on to the transcript pane. */
  askTranscript?(nodeId: string, question: string): Promise<WorkActivityAskAnswer>;
  /** Host-owned preview resolution for authorized revision handles. */
  previewFor?(handle: string | undefined, alt: string): ReactNode;
  /** Opens a node through the host's authorized action exchange. */
  onOpenNode?(nodeId: string): void;
  /** Opens one revision of an artifact at full size, through the same exchange. */
  onOpenPreview?(nodeId: string, revisionId: string, anchorId?: string): void;
  onAskTranscript?(nodeId: string, question: string): void;
  onSelectionChange(selection: WorkGraphSelection): void;
  onViewportChange(viewport: WorkGraphViewport): void;
  onOpen?(selection: Exclude<WorkGraphSelection, null>): void;
  onReference?(selection: Exclude<WorkGraphSelection, null>): void;
  onRequestCollaboration?(
    selection: Exclude<WorkGraphSelection, null>,
    capability: WorkGraphCapability,
  ): void;
}

function noop() { /* an uncontrolled host simply keeps the derived default */ }

/** The same controlled body is used in chat split and full-page routes. */
export function WorkGraphView({
  component: Component,
  mode = 'split',
  detailsPlacement,
  activityTitle,
  activitySubtitle,
  expanded,
  onExpand,
  onPopOut,
  onClosePanel,
  activityWindow = null,
  activityView = null,
  onActivityWindowChange,
  onActivityViewChange,
  onFeedback,
  askTranscript,
  previewFor,
  onOpenNode,
  onOpenPreview,
  onAskTranscript,
  fetchOmitted,
  ...props
}: WorkGraphViewProps) {
  const result = useActiveWorkGraph();
  // Stable identities: the reducer replaces these record maps only when the
  // authorized graph actually changes, so the adapter is not rerun on every
  // unrelated render (a follow-now tick included).
  const nodes = useMemo(() => Object.values(result.graph.nodes), [result.graph.nodes]);
  const edges = useMemo(() => Object.values(result.graph.edges), [result.graph.edges]);
  const sources = useMemo(() => Object.values(result.graph.sources), [result.graph.sources]);
  const loading = result.status === 'loading' || result.status === 'idle';
  const [stalled, setStalled] = useState(false);
  useEffect(() => {
    if (!loading) { setStalled(false); return undefined; }
    const timer = setTimeout(() => setStalled(true), HANDSHAKE_STALL_MS);
    return () => clearTimeout(timer);
  }, [loading, result.graph.subscriptionGeneration]);

  const state = result.status === 'error' || (loading && stalled)
    ? 'error'
    : loading
      ? 'loading'
      : nodes.length === 0
        ? 'empty'
        : result.status === 'partial'
          ? 'partial'
          : 'ready';

  const day = props.day ?? FALLBACK_DAY;
  const timezone = props.timezone ?? FALLBACK_TIMEZONE;
  const bounds = useMemo(() => workActivityDayBounds(day, timezone), [day, timezone]);

  // `now` is state rather than a read per render, so one value drives lease
  // expiry, the window and the presentation in a single pass.
  const [now, setNow] = useState(() => Date.now());
  // Memoised, not derived per render: an unstable default window would rerun
  // the adapter on every render and hand the renderer a new object each time.
  const derivedWindow = useMemo(() => defaultWorkActivityWindow(bounds, now), [bounds, now]);
  const timeWindow = activityWindow ?? derivedWindow;
  const following = timeWindow.following;
  const windowRef = useRef(timeWindow);
  windowRef.current = timeWindow;

  useEffect(() => {
    if (!following) return undefined;
    const timer = setInterval(() => setNow(Date.now()), FOLLOW_NOW_TICK_MS);
    return () => clearInterval(timer);
  }, [following]);

  // The tick moves the window and NOTHING else. View state — effort focus,
  // unfolded sources, the canvas's own initialisation flag — is untouched, so
  // following now never refits the canvas under the viewer.
  const windowChange = onActivityWindowChange ?? noop;
  useEffect(() => {
    if (!following) return;
    const next = followingWorkActivityWindow(windowRef.current, bounds, now);
    if (next !== windowRef.current) windowChange(next);
  }, [now, following, bounds, windowChange]);

  // Present only for a schemaVersion 2 handshake. When it is there the adapter
  // copies the server's own efforts and details; when it is not — a v1 host, or
  // a scope with no activity layer — the v1 fallback still renders.
  const v2 = result.graph.activity ?? null;
  const omitted = useOmittedWork(v2?.temporal?.coverage.omitted, fetchOmitted, `${day}\u0000${timezone}`);

  const activity = useMemo(() => buildWorkActivityPresentation({
    nodes,
    edges,
    v2,
    now,
    day,
    timezone,
    mode,
    ...(askTranscript ? { askTranscript } : {}),
    ...(previewFor ? { previewFor } : {}),
    ...(onOpenNode ? { onOpenNode } : {}),
    ...(onOpenPreview ? { onOpenPreview } : {}),
    ...(onAskTranscript ? { onAskTranscript } : {}),
    window: timeWindow,
    view: activityView,
    ...(detailsPlacement ? { detailsPlacement } : {}),
    ...(activityTitle ? { title: activityTitle } : {}),
    ...(activitySubtitle ? { subtitle: activitySubtitle } : {}),
    ...(expanded !== undefined ? { expanded } : {}),
    ...(onExpand ? { onExpand } : {}),
    ...(onPopOut ? { onPopOut } : {}),
    ...(onClosePanel ? { onClose: onClosePanel } : {}),
    ...(omitted ? { omitted } : {}),
    onWindowChange: windowChange,
    onViewChange: onActivityViewChange ?? noop,
    ...(onFeedback ? { onFeedback } : {}),
  }), [
    omitted,
    nodes, edges, v2, now, day, timezone, mode, detailsPlacement, askTranscript, previewFor, onOpenNode, onOpenPreview, onAskTranscript,
    activityTitle, activitySubtitle, expanded, onExpand, onPopOut, onClosePanel,
    timeWindow, activityView, windowChange, onActivityViewChange, onFeedback,
  ]);

  return (
    <Component
      nodes={nodes}
      edges={edges}
      sources={sources}
      state={state}
      errorMessage={result.error || stalled ? 'Shared work is unavailable.' : undefined}
      onRetry={result.retry}
      // Omitted rather than passed as undefined: without at least one
      // authorized effort the shared renderer must keep the legacy view, not
      // draw an empty frame implying the person shared nothing.
      {...(activity ? { activity } : {})}
      {...props}
    />
  );
}

export const WorkGraphFullPageView = WorkGraphView;
