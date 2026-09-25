// frontend/src/work-graph/activity.ts
//
// Host adapter: authorized snapshot → the shared renderer's controlled
// `WorkActivityPresentation`.
//
// Two inputs, and the difference between them is the whole point of this file.
//
//   v2 — a producer sent explicit `efforts`, `details`, `operations` and
//        `temporal` coverage. Every grouping decision was made by the server
//        against the viewer's authorization, so this path copies rather than
//        infers.
//
//   v1 — the snapshot is nodes and edges only. Efforts come ONLY from real
//        provenance anchors (`project` / `task` / `meeting` nodes) and the
//        nodes/edges reachable from them through edges the source actually
//        supplied. No anchor means no effort, and the caller then falls back
//        to the legacy renderer rather than presenting one invented group.
//
// Things this adapter deliberately never does:
//
//   * animate an edge on the v1 path. `activeEdgeIds` is fresh-operation
//     evidence with a lease; v1 carries no lease, and a `running` status is
//     lifecycle, not freshness. See the note on `activeEdgeIds` below.
//   * claim historical replay. v1 (and a v2 `live`/`recent` snapshot) is
//     latest projected state, so `temporalMode` is 'recent'. Only an explicit
//     v2 `as-of` result is 'as-of'.
//   * invent artifact revisions, tools, feedback counts or attention. Those
//     exist only where a v2 detail carried them.
//
// Everything here is pure: `now` is a parameter, not a clock read, so the
// lease and window behaviour is testable and the same value drives one render.

import type { ReactNode } from 'react';
import { workDayWindow } from '@connorhoehn/realtime-modules/work-graph';
import type {
  ViewerWorkActivityDetail,
  ViewerWorkEffort,
  ViewerWorkOperation,
  WorkGraphSnapshotV2,
} from '@connorhoehn/realtime-modules/work-graph';
import type {
  WorkActivityEffort,
  WorkActivityNodeDetail,
  WorkActivityPresentation,
  WorkActivityView,
  WorkActivityWindow,
} from '@connorhoehn/ui-components/graph';
import {
  workActivityPaneDetail,
  type WorkActivityAskAnswer,
  type WorkActivityPaneDetail,
  type WorkActivityPaneRevision,
} from './panes';
import type { ViewerWorkEdge, ViewerWorkNode, WorkGraphSelection } from './contracts';

/** The default window the spec asks for: the latest quarter hour, following now. */
export const DEFAULT_WORK_ACTIVITY_WINDOW_MS = 15 * 60_000;

/** Bounded so a long day cannot hand the time strip thousands of marks. */
export const MAX_WORK_ACTIVITY_EVENTS = 1_500;

/** Provenance anchors. An effort exists because one of these does, or not at all. */
export const WORK_ACTIVITY_ANCHOR_KINDS: ReadonlySet<ViewerWorkNode['kind']> = new Set([
  'project',
  'task',
  'meeting',
]);

export interface WorkActivityDayBounds {
  start: number;
  end: number;
}

/** The reader-side v2 layer, as `useWorkGraph` surfaces it on the graph state. */
export interface WorkActivityV2Input {
  efforts: readonly ViewerWorkEffort[];
  details?: readonly ViewerWorkActivityDetail[];
  operations?: readonly ViewerWorkOperation[];
  eventBuckets?: WorkGraphSnapshotV2['eventBuckets'];
  temporal?: WorkGraphSnapshotV2['temporal'];
}

export interface WorkActivityDataInput {
  nodes: readonly ViewerWorkNode[];
  edges: readonly ViewerWorkEdge[];
  /** Present only when a producer sent an opt-in v2 snapshot for this scope. */
  v2?: WorkActivityV2Input | null;
  /** Evaluation instant — lease expiry is read against this, never Date.now(). */
  now: number;
  /** IANA zone the pane formats times in. Defaults to UTC rather than guessing. */
  timezone?: string;
  /** Host-owned transcript query; without it Ask stays honestly unavailable. */
  askTranscript?(nodeId: string, question: string): Promise<WorkActivityAskAnswer>;
  /**
   * Resolves an authorized preview handle to something renderable. Returning
   * undefined leaves the revision without a preview, which is the honest state
   * for one that has not arrived — never a placeholder.
   */
  previewFor?(handle: string | undefined, alt: string): ReactNode;
  /** Opens a node through the host's authorized action exchange. */
  onOpenNode?(nodeId: string): void;
  onStopRun?(nodeId: string): void;
  /** Opens one revision of an artifact at full size, through the same exchange. */
  onOpenPreview?(nodeId: string, revisionId: string, anchorId?: string): void;
  /** Opens the recording a transcript came from, with a question drafted. */
  onAskTranscript?(nodeId: string, question: string): void;
  /**
   * Whether the reader is the person whose activity this is. Threaded to every
   * pane so the sharing clause is a fact rather than a fixed string; omitted,
   * the panes say nothing about sharing at all.
   */
  ownedByViewer?: boolean;
}

export interface WorkActivityData {
  efforts: WorkActivityEffort[];
  details: Record<string, WorkActivityPaneDetail>;
  activeEdgeIds: string[];
  /** Operations whose latest attempt failed — drawn in the danger tone. */
  failedEdgeIds: string[];
  /** Canonical edges whose visual arrow points the other way; ids are unchanged. */
  reversedEdgeIds: string[];
  /** Pill wording per edge: "generating", "failed". Only where evidence says so. */
  edgeLabels: Record<string, string>;
  temporalMode: WorkActivityPresentation['temporalMode'];
  events: Array<{ at: number; count: number }>;
}

export interface WorkActivityPresentationInput extends WorkActivityDataInput {
  /** Calendar day and IANA zone the host is showing; real DST bounds come from these. */
  day: string;
  timezone: string;
  mode: WorkActivityPresentation['mode'];
  /** Persisted window for this viewer/person/day/timezone; a default is derived when absent. */
  window?: WorkActivityWindow | null;
  view?: WorkActivityView | null;
  /**
   * Where the selected node's pane goes. The Social host lays out its own
   * fourth column, so it passes 'none' and renders `WorkNodePane` itself.
   */
  detailsPlacement?: WorkActivityPresentation['detailsPlacement'];
  title?: string;
  subtitle?: string;
  expanded?: boolean;
  onExpand?(): void;
  onPopOut?(): void;
  onClose?(): void;
  /** NFR #221: the held-back group, owned by the host (`useOmittedWork`). */
  omitted?: WorkActivityPresentation['omitted'];
  onWindowChange(window: WorkActivityWindow): void;
  onViewChange(view: WorkActivityView): void;
  onFeedback?(selection: Exclude<WorkGraphSelection, null>): void;
}

export const EMPTY_WORK_ACTIVITY_VIEW: WorkActivityView = Object.freeze({
  focusedEffortId: null,
  expandedSourceEfforts: [],
});

function instant(value: string | undefined): number | null {
  if (!value) return null;
  const parsed = Date.parse(value);
  return Number.isFinite(parsed) ? parsed : null;
}

/** An unexpired lease, measured as an instant. A missing or malformed one is not fresh. */
function leaseHolds(expiresAt: string | undefined, now: number): boolean {
  const expiry = instant(expiresAt);
  return expiry !== null && expiry > now;
}

/**
 * The person's calendar day as real UTC instants. `workDayWindow` resolves the
 * IANA zone, so a 23-hour spring-forward day and a 25-hour fall-back day are
 * the lengths they actually are rather than a hardcoded 86,400,000.
 */
export function workActivityDayBounds(day: string, timezone: string): WorkActivityDayBounds {
  const window = workDayWindow(day, timezone);
  return { start: Date.parse(window.start), end: Date.parse(window.end) };
}

function clamp(value: number, low: number, high: number): number {
  return Math.min(Math.max(value, low), high);
}

/**
 * Latest `durationMs` of the day, following now. `following` is false once the
 * day is over: a lit "Following now" chip on a day that cannot move is a lie.
 */
export function defaultWorkActivityWindow(
  bounds: WorkActivityDayBounds,
  now: number,
  durationMs: number = DEFAULT_WORK_ACTIVITY_WINDOW_MS,
): WorkActivityWindow {
  const end = clamp(now, bounds.start, bounds.end);
  const span = Math.min(durationMs, bounds.end - bounds.start);
  return {
    start: Math.max(bounds.start, end - span),
    end,
    following: now < bounds.end,
  };
}

/**
 * The interval to ASK THE SERVER for, which is deliberately NOT the interval on
 * screen. It is always the person's whole local day, live.
 *
 * Changing this restarts the subscription, and the panel says "Loading shared
 * work…" while it does. Deriving it from the visible window meant every drag of
 * a time handle tore down the handshake and reloaded the graph — the timeline
 * became unusable for the one thing it is for. So the transport fetches the day
 * once and the visible window is applied client-side; only choosing a different
 * DAY is a different query.
 *
 * `temporalMode` stays 'recent' because the server is serving latest state, not
 * a reconstruction of the selected minutes.
 */
export function workGraphQueryWindow(
  bounds: WorkActivityDayBounds,
): { start: string; end: string; mode: 'live' | 'as-of' } {
  return {
    start: new Date(bounds.start).toISOString(),
    end: new Date(bounds.end).toISOString(),
    mode: 'live',
  };
}

/**
 * Advance a following window to `now` without changing its length, and without
 * touching view state — following must never refit the canvas. Returns the
 * same object when the window is not following or has nowhere left to go, so a
 * caller can compare identity before writing state.
 */
export function followingWorkActivityWindow(
  window: WorkActivityWindow,
  bounds: WorkActivityDayBounds,
  now: number,
): WorkActivityWindow {
  if (!window.following) return window;
  const end = clamp(now, bounds.start, bounds.end);
  if (end === window.end) return window;
  const span = Math.max(0, window.end - window.start);
  return { start: Math.max(bounds.start, end - span), end, following: true };
}

/**
 * Can this node name an effort? An existence-only or locked node is a
 * placeholder the server deliberately withheld; titling a whole frame with it
 * would put a redaction where the viewer reads a project name.
 */
function isAnchor(node: ViewerWorkNode): boolean {
  return WORK_ACTIVITY_ANCHOR_KINDS.has(node.kind)
    && node.disclosure !== 'existence'
    && node.locked !== true;
}

/** Nodes that can be the acting side of an operation on an edge. */
const PROCESS_KINDS: ReadonlySet<ViewerWorkNode['kind']> = new Set(['agent', 'run', 'terminal']);

/**
 * Sources declare provenance pointing BACKWARDS — "this run derived from that
 * transcript" — because that is how a producer knows it. A reader follows the
 * work forwards, so these edges are drawn reversed: Planning sync → Transcript
 * → Generate presentation → Sprint review. The canonical edge id is unchanged;
 * only the arrow turns around.
 */
const REVERSED_RELATIONS: ReadonlySet<ViewerWorkEdge['relation']> = new Set([
  'derived-from',
  // "this terminal runs in that project", "this session works on that task" —
  // same backwards shape, so the work item sits above the session it feeds.
  'runs-in',
  'works-on',
]);

/** A step the work actually moved through, as opposed to something it read. */
const STEP_KINDS: ReadonlySet<ViewerWorkNode['kind']> = new Set([
  'agent', 'run', 'terminal', 'document', 'change',
]);

/**
 * The left column: everything the effort STARTED from.
 *
 * An effort with a real chain reads as two columns — what was brought in on
 * the left, what happened to it on the right. The server names its own folded
 * context and that always wins; where it names none, a node nothing else in
 * the effort points AT (in the direction the reader sees, so after reversal)
 * is by definition where the chain begins. Without this the whole effort
 * packs into one tall column, which is the shape the design exists to avoid.
 *
 * Only for efforts that have a step to speak of: a two-node effort has no
 * "inputs and then work", it just has two nodes.
 */
function contextNodeIdsFor(
  nodeIds: readonly string[],
  edgeIds: readonly string[],
  edgesById: ReadonlyMap<string, ViewerWorkEdge>,
  nodesById: ReadonlyMap<string, ViewerWorkNode>,
  reversed: ReadonlySet<string>,
  declared: readonly string[],
): string[] {
  const members = new Set(nodeIds);
  const hasStep = nodeIds.some((id) => {
    const kind = nodesById.get(id)?.kind;
    return !!kind && STEP_KINDS.has(kind);
  });
  if (!hasStep) return [...declared];

  const inDegree = new Map<string, number>(nodeIds.map((id) => [id, 0]));
  for (const edgeId of edgeIds) {
    const edge = edgesById.get(edgeId);
    if (!edge || !members.has(edge.fromId) || !members.has(edge.toId)) continue;
    // The arrow the reader sees, which is the reversed one where we reversed it.
    const target = reversed.has(edge.id) ? edge.fromId : edge.toId;
    inDegree.set(target, (inDegree.get(target) ?? 0) + 1);
  }
  const sources = nodeIds.filter((id) => (inDegree.get(id) ?? 0) === 0);
  // Everything being a source means there is no chain to split.
  return sources.length === nodeIds.length ? [...declared] : [...new Set([...declared, ...sources])];
}

/**
 * A `change` node whose every relationship in this effort is an `edited` edge
 * into one of its members IS that member's revision history. Drawing it as well
 * puts "Document change" on the canvas three times beside the one document it
 * changed — a card whose whole content is that something changed, next to the
 * thing that changed.
 *
 * Deliberately narrow: a change node doing anything ELSE inside the effort is
 * doing something the document's own card does not describe, so it stays.
 */
function foldedRevisionNodes(
  nodeIds: readonly string[],
  edgeIds: readonly string[],
  nodesById: ReadonlyMap<string, ViewerWorkNode>,
  edgesById: ReadonlyMap<string, ViewerWorkEdge>,
): Set<string> {
  const members = new Set(nodeIds);
  const folded = new Set<string>();
  for (const id of nodeIds) {
    if (nodesById.get(id)?.kind !== 'change') continue;
    const touching = edgeIds
      .map((edgeId) => edgesById.get(edgeId))
      .filter((edge): edge is ViewerWorkEdge => !!edge && (edge.fromId === id || edge.toId === id));
    if (touching.length === 0) continue;
    const onlyEditsAMember = touching.every((edge) => edge.relation === 'edited'
      && edge.fromId === id
      && members.has(edge.toId));
    if (onlyEditsAMember) folded.add(id);
  }
  return folded;
}

/**
 * The clause under an effort's frame title — "v3 generating · v2 available".
 * Taken from the artifact state of a member, or from the anchor's own
 * description. Never composed out of nothing.
 */
function effortSubtitle(
  effort: WorkActivityEffort,
  details: Record<string, WorkActivityPaneDetail>,
  nodesById: ReadonlyMap<string, ViewerWorkNode>,
): string | undefined {
  for (const id of effort.nodeIds) {
    const artifact = details[id]?.artifact;
    if (!artifact?.pending) continue;
    const latestReady = artifact.revisions[artifact.revisions.length - 1];
    const state = artifact.pending.status === 'failed' ? 'failed' : 'generating';
    return latestReady
      ? `${artifact.pending.label} ${state} · ${latestReady.label} available`
      : `${artifact.pending.label} ${state}`;
  }
  return nodesById.get(effort.id)?.description;
}

/**
 * Presentational weight, read off authorized fields only.
 *
 * `current` is what is happening NOW and earns the strong border: the run that
 * is running, the terminal that is live, and the artifact something is being
 * generated into. `input` is what the effort started from — the left column.
 * Everything else is earlier work, drawn muted.
 *
 * Note what is absent: a node is never `current` merely because it is
 * `completed`, and never `input` merely because it is idle. Weight follows the
 * node's role in this effort, not its lifecycle word.
 */
function emphasisOf(
  node: ViewerWorkNode,
  options: { context?: boolean; pendingArtifact?: boolean } = {},
): WorkActivityNodeDetail['emphasis'] {
  if (options.pendingArtifact) return 'current';
  if (PROCESS_KINDS.has(node.kind) && !node.endedAt
    && (node.status === 'running' || node.status === 'waiting')) return 'current';
  if (options.context) return 'input';
  return 'earlier';
}

interface Adjacency {
  byNode: Map<string, ViewerWorkEdge[]>;
}

function adjacency(edges: readonly ViewerWorkEdge[], nodeIds: ReadonlySet<string>): Adjacency {
  const byNode = new Map<string, ViewerWorkEdge[]>();
  for (const edge of edges) {
    // A dangling endpoint is a filtered-out node, not a hidden one to guess at.
    if (!nodeIds.has(edge.fromId) || !nodeIds.has(edge.toId)) continue;
    for (const id of [edge.fromId, edge.toId]) {
      const list = byNode.get(id);
      if (list) list.push(edge);
      else byNode.set(id, [edge]);
    }
  }
  return { byNode };
}

/**
 * One effort per anchor, and the hard part is which non-anchor nodes belong to
 * which.
 *
 * Plain reachability does not work: a transcript that fed an agent gives the
 * meeting a path to the whole coding session, and every effort ends up drawn
 * as a near-copy of every other — the "a person's day is not one pipeline"
 * failure the design names. So membership is a nearest-anchor partition: one
 * simultaneous breadth-first walk from every anchor at once, each non-anchor
 * node owned by the anchor that reaches it in the fewest supplied edges, ties
 * going to the earlier anchor in the snapshot. Owned sets are disjoint.
 *
 * A node owned by a neighbouring effort but wired directly to one of these
 * members is still real upstream context — the planning transcript beside the
 * agent that read it — so it joins as foldable context, one hop only. That is
 * the "shared inputs may appear in more than one group, with one canonical
 * id" case, bounded so it cannot grow back into whole-day reachability.
 */
function v1Efforts(
  nodes: readonly ViewerWorkNode[],
  edges: readonly ViewerWorkEdge[],
): WorkActivityEffort[] {
  const byId = new Map(nodes.map((node) => [node.id, node]));
  const { byNode } = adjacency(edges, new Set(byId.keys()));
  const anchors = nodes.filter(isAnchor);
  if (anchors.length === 0) return [];

  // Nearest-anchor partition. Anchors own themselves and never change hands.
  const owner = new Map<string, string>(anchors.map((anchor) => [anchor.id, anchor.id]));
  let frontier = anchors.map((anchor) => anchor.id);
  while (frontier.length > 0) {
    const next: string[] = [];
    for (const current of frontier) {
      const claimant = owner.get(current)!;
      for (const edge of byNode.get(current) ?? []) {
        const neighbour = edge.fromId === current ? edge.toId : edge.fromId;
        if (owner.has(neighbour)) continue;
        owner.set(neighbour, claimant);
        next.push(neighbour);
      }
    }
    frontier = next;
  }

  return anchors.map((anchor) => {
    const owned = new Set<string>([anchor.id]);
    for (const [id, claimant] of owner) if (claimant === anchor.id) owned.add(id);
    const context = new Set<string>();
    for (const id of owned) {
      for (const edge of byNode.get(id) ?? []) {
        const neighbour = edge.fromId === id ? edge.toId : edge.fromId;
        if (!owned.has(neighbour)) context.add(neighbour);
      }
    }
    const members = new Set([...owned, ...context]);
    const edgeIds = edges
      .filter((edge) => members.has(edge.fromId) && members.has(edge.toId))
      .map((edge) => edge.id);
    return {
      id: anchor.id,
      title: anchor.title,
      nodeIds: [...members],
      edgeIds,
      ...(context.size > 0 ? { contextNodeIds: [...context] } : {}),
    };
  });
}

/** Minute buckets of real observed instants, so the strip's marks are evidence. */
function v1Events(
  nodes: readonly ViewerWorkNode[],
  edges: readonly ViewerWorkEdge[],
  memberNodeIds: ReadonlySet<string>,
  memberEdgeIds: ReadonlySet<string>,
): Array<{ at: number; count: number }> {
  const buckets = new Map<number, number>();
  const add = (value: string | undefined) => {
    const at = instant(value);
    if (at === null) return;
    const bucket = Math.floor(at / 60_000) * 60_000;
    buckets.set(bucket, (buckets.get(bucket) ?? 0) + 1);
  };
  for (const node of nodes) {
    if (!memberNodeIds.has(node.id)) continue;
    add(node.startedAt);
    add(node.updatedAt);
    add(node.endedAt);
  }
  for (const edge of edges) {
    if (!memberEdgeIds.has(edge.id)) continue;
    add(edge.startedAt);
    add(edge.updatedAt);
    add(edge.endedAt);
  }
  return [...buckets.entries()]
    .map(([at, count]) => ({ at, count }))
    .sort((a, b) => a.at - b.at)
    .slice(0, MAX_WORK_ACTIVITY_EVENTS);
}

function revisionsOf(
  detail: ViewerWorkActivityDetail,
  previewFor: WorkActivityDataInput['previewFor'],
  title: string,
): WorkActivityPaneRevision[] {
  return (detail.artifact?.revisions ?? []).map((revision) => {
    const anchor = revision.anchors?.[0];
    // Slides and pages are the anchors a reference or a preview can point at;
    // the order the snapshot lists them in is the deck's order.
    //
    // EACH SLIDE HAS ITS OWN PREVIEW NOW. The revision's own handle
    // (`<nodeId>.<revisionId>`) is the COVER; a page is
    // `<nodeId>.<revisionId>.<slideId>`, which the platform serves per slide.
    // Every page used to share the cover — honest while one image was all the
    // server had, and wrong the moment it had more, because a reader paging to
    // slide 7 would have kept looking at slide 1.
    const preview = previewFor?.(revision.previewHandle, `${title} ${revision.label}`);
    const slides = (revision.anchors ?? [])
      .filter((candidate) => candidate.kind === 'slide' || candidate.kind === 'page')
      .map((candidate, index) => {
        // Built from the revision's OWN handle, so two revisions' page 2 are
        // two different handles and never resolve to one image.
        const handle = revision.previewHandle
          ? `${revision.previewHandle}.${candidate.id}`
          : undefined;
        const slidePreview = previewFor?.(handle, `${title} ${revision.label} ${candidate.label}`);
        return {
          id: candidate.id,
          index: index + 1,
          title: candidate.label,
          ...(slidePreview ? { preview: slidePreview } : {}),
        };
      });
    return {
      id: revision.id,
      label: revision.label,
      createdAt: revision.createdAt,
      ...(preview ? { preview } : {}),
      ...(anchor ? { anchorId: anchor.id, anchorLabel: anchor.label } : {}),
      ...(slides.length > 0 ? { slides } : {}),
    };
  });
}

function detailFrom(
  detail: ViewerWorkActivityDetail,
  now: number,
  previewFor: WorkActivityDataInput['previewFor'],
  title: string,
  onOpenPreview?: WorkActivityDataInput['onOpenPreview'],
): WorkActivityNodeDetail {
  const revisions = revisionsOf(detail, previewFor, title);
  const pending = detail.artifact?.pending;
  const attention = detail.attention && leaseHolds(detail.attention.expiresAt, now)
    ? detail.attention
    : undefined;
  const attentionRevision = attention?.revisionId
    ? revisions.find((revision) => revision.id === attention.revisionId)
    : undefined;
  return {
    // Emphasis is applied later, once the effort's columns are known.
    // Freshness is a source lease. An expired one is simply not fresh; it does
    // not become "probably still running".
    ...(leaseHolds(detail.freshness?.expiresAt, now) ? { fresh: true } : {}),
    ...(detail.tools && detail.tools.length > 0 ? { tools: [...detail.tools] } : {}),
    ...(attention
      ? { attentionLabel: attentionRevision ? `Reviewing ${attentionRevision.label}` : 'Reviewing' }
      : {}),
    ...(detail.feedback ? { feedbackCount: detail.feedback.count } : {}),
    ...(detail.artifact && (revisions.length > 0 || pending)
      ? {
        artifact: {
          revisions,
          // A pending attempt is never a selectable revision — that is the
          // "selecting v2 must not silently switch to v3" rule, enforced by
          // keeping the two lists apart rather than by ordering.
          ...(pending
            ? {
              pending: {
                id: pending.revisionId,
                label: pending.label,
                status: pending.status,
                ...(pending.message ? { message: pending.message } : {}),
              },
            }
            : {}),
          // "Open presentation" — the real document, at the revision the
          // reader is looking at, through the same authorized exchange every
          // other open uses.
          ...(onOpenPreview
            ? {
              onOpenPreview: (revisionId: string, anchorId?: string) =>
                onOpenPreview(detail.nodeId, revisionId, anchorId),
            }
            : {}),
        },
      }
      : {}),
  };
}

function v2Data(
  input: WorkActivityDataInput,
  v2: WorkActivityV2Input,
): WorkActivityData {
  const nodesById = new Map(input.nodes.map((node) => [node.id, node]));
  const edgeIds = new Set(input.edges.map((edge) => edge.id));
  const keepNodes = (ids: readonly string[]) => ids.filter((id) => nodesById.has(id));
  const keepEdges = (ids: readonly string[]) => ids.filter((id) => edgeIds.has(id));

  const edgesById = new Map(input.edges.map((edge) => [edge.id, edge]));
  const draftEfforts = v2.efforts.map((effort) => ({
    id: effort.id,
    title: effort.title,
    nodeIds: keepNodes(effort.nodeIds),
    edgeIds: keepEdges(effort.edgeIds),
    // The server's own folded context when it names any; today it sends an
    // empty list, and the host does not invent one in its place.
    context: keepNodes(effort.contextNodeIds ?? []),
  }));

  const timezone = input.timezone ?? 'UTC';
  const byNodeId = new Map((v2.details ?? []).map((detail) => [detail.nodeId, detail]));
  // Details are built first: folding a revision node into its artifact needs to
  // know which members actually carry an artifact.
  const details: Record<string, WorkActivityPaneDetail> = {};
  // Panes need the graph as the reader SEES it, so the reversal and the folded
  // set are computed first and handed to every pane.
  const reversedIds = new Set(input.edges
    .filter((edge) => REVERSED_RELATIONS.has(edge.relation))
    .map((edge) => edge.id));
  const foldedIds = new Set(draftEfforts.flatMap((effort) => [
    ...foldedRevisionNodes(effort.nodeIds, effort.edgeIds, nodesById, edgesById),
  ]));
  const describe = (id: string) => {
    const node = nodesById.get(id);
    if (!node || details[id]) return;
    const source = byNodeId.get(id);
    const base = source
      ? detailFrom(source, input.now, input.previewFor, node.title, input.onOpenPreview)
      : {};
    details[id] = {
      ...workActivityPaneDetail({
        node,
        nodesById,
        edges: input.edges,
        timezone,
        ...(input.ownedByViewer !== undefined ? { ownedByViewer: input.ownedByViewer } : {}),
        ...(source?.tools ? { tools: source.tools } : {}),
        ...(base.artifact
          ? {
            artifact: {
              ...base.artifact,
              ...(source?.artifact?.mediaKind ? { mediaKind: source.artifact.mediaKind } : {}),
            },
          }
          : {}),
        ...(source ? { authorized: source } : {}),
        ...(input.askTranscript ? { askTranscript: input.askTranscript } : {}),
        ...(input.onOpenNode ? { onOpenNode: input.onOpenNode } : {}),
        ...(input.onStopRun ? { onStopRun: input.onStopRun } : {}),
        ...(input.onAskTranscript ? { onAskTranscript: input.onAskTranscript } : {}),
        reversedEdgeIds: reversedIds,
        foldedNodeIds: foldedIds,
        detailOf: (other) => byNodeId.get(other),
        artifactOf: (id) => {
          const other = byNodeId.get(id);
          if (!other?.artifact) return undefined;
          return {
            mediaKind: other.artifact.mediaKind,
            revisions: revisionsOf(other, input.previewFor, nodesById.get(id)?.title ?? ''),
            ...(other.artifact.pending
              ? {
                pending: {
                  id: other.artifact.pending.revisionId,
                  label: other.artifact.pending.label,
                  status: other.artifact.pending.status,
                  ...(other.artifact.pending.message ? { message: other.artifact.pending.message } : {}),
                },
              }
              : {}),
          };
        },
      }),
      ...base,
    };
  };
  for (const detail of v2.details ?? []) describe(detail.nodeId);
  // Nodes a v2 snapshot said nothing about still get their lifecycle emphasis
  // and their pane chrome; they get no artifact, tools, feedback or freshness.
  for (const effort of draftEfforts) for (const id of effort.nodeIds) describe(id);
  // A node outside every drawn effort can still be selected — from the
  // accessible list or a shared link — and without chrome its pane read "No
  // further detail is shared with you." with no way to open it: the #general
  // conversation lost its "Open conversation" (Loop 37 activity). Every node the
  // snapshot sent gets the same chrome; a snapshot is capped, so this is cheap.
  for (const node of input.nodes) describe(node.id);

  const reversed = reversedIds;

  const efforts: WorkActivityEffort[] = draftEfforts.map((effort) => {
    const folded = foldedRevisionNodes(effort.nodeIds, effort.edgeIds, nodesById, edgesById);
    const nodeIds = effort.nodeIds.filter((id) => !folded.has(id));
    const edgeIds = effort.edgeIds.filter((id) => {
      const edge = edgesById.get(id);
      return !!edge && !folded.has(edge.fromId) && !folded.has(edge.toId);
    });
    const context = contextNodeIdsFor(
      nodeIds,
      edgeIds,
      edgesById,
      nodesById,
      reversed,
      effort.context.filter((id) => !folded.has(id)),
    );
    return {
      id: effort.id,
      title: effort.title,
      nodeIds,
      edgeIds,
      ...(context.length > 0 ? { contextNodeIds: context } : {}),
    };
  }).filter((effort) => effort.nodeIds.length > 0);

  const reversedEdgeIds = input.edges
    .filter((edge) => reversed.has(edge.id)
      && efforts.some((effort) => effort.edgeIds.includes(edge.id)))
    .map((edge) => edge.id);

  const activeEdgeIds = (v2.operations ?? [])
    .filter((operation) => edgeIds.has(operation.edgeId) && leaseHolds(operation.expiresAt, input.now))
    .map((operation) => operation.edgeId);

  // A pending attempt IS an operation on the edge that produces the artifact,
  // so that edge — and only that edge — carries the attempt's word. Nothing is
  // inferred for a neighbour.
  const failedEdgeIds: string[] = [];
  const edgeLabels: Record<string, string> = {};
  for (const [nodeId, detail] of Object.entries(details)) {
    const pending = detail.artifact?.pending;
    if (!pending) continue;
    for (const edge of input.edges) {
      if (edge.toId !== nodeId) continue;
      const producer = nodesById.get(edge.fromId);
      if (!producer || !PROCESS_KINDS.has(producer.kind)) continue;
      edgeLabels[edge.id] = pending.status === 'failed' ? 'failed' : 'generating';
      if (pending.status === 'failed') failedEdgeIds.push(edge.id);
    }
  }

  /**
   * Newest work first, which is what the footer promises.
   *
   * "Newest" is the freshest thing that actually happened in the effort: an
   * operation the source observed, or failing that the latest update to any of
   * its members. Snapshot order is whatever the projection happened to emit,
   * and reading it as recency put a day-old effort above one that moved a
   * minute ago.
   */
  const freshnessOf = (effort: WorkActivityEffort): number => {
    const members = new Set(effort.nodeIds);
    const edgeMembers = new Set(effort.edgeIds);
    const observed = (v2.operations ?? [])
      .filter((operation) => edgeMembers.has(operation.edgeId) || members.has(operation.processNodeId))
      .map((operation) => instant(operation.observedAt) ?? 0);
    const updated = effort.nodeIds.map((id) => instant(nodesById.get(id)?.updatedAt) ?? 0);
    return Math.max(0, ...observed, ...updated);
  };
  const freshness = new Map(efforts.map((effort) => [effort.id, freshnessOf(effort)]));
  efforts.sort((a, b) => (freshness.get(b.id) ?? 0) - (freshness.get(a.id) ?? 0));

  // Emphasis last: `input` means "this is where the effort started", which is
  // only knowable once the columns are settled.
  const contextIds = new Set(efforts.flatMap((effort) => effort.contextNodeIds ?? []));
  for (const effort of efforts) {
    for (const id of effort.nodeIds) {
      const node = nodesById.get(id);
      if (!node) continue;
      details[id] = {
        ...details[id],
        emphasis: emphasisOf(node, {
          context: contextIds.has(id),
          pendingArtifact: !!details[id]?.artifact?.pending,
        }),
      };
    }
  }

  // The server's own effort clause when it sent one; the host derives one only
  // where it did not.
  const subtitleOf = new Map(v2.efforts.map((effort) => [effort.id, effort.subtitle]));
  for (const effort of efforts) {
    const subtitle = subtitleOf.get(effort.id) ?? effortSubtitle(effort, details, nodesById);
    if (subtitle) effort.subtitle = subtitle;
  }

  const events = (v2.eventBuckets ?? [])
    .map((bucket) => ({ at: Date.parse(bucket.at), count: bucket.count }))
    .filter((bucket) => Number.isFinite(bucket.at))
    .sort((a, b) => a.at - b.at)
    .slice(0, MAX_WORK_ACTIVITY_EVENTS);

  return {
    efforts,
    details,
    activeEdgeIds: [...new Set(activeEdgeIds)],
    failedEdgeIds: [...new Set(failedEdgeIds)],
    edgeLabels,
    reversedEdgeIds,
    // `live` is the latest projected state, not a replay of the selected
    // instant, so it reads as recent work alongside v1.
    temporalMode: v2.temporal?.mode === 'as-of' ? 'as-of' : 'recent',
    events,
  };
}

function v1Data(input: WorkActivityDataInput): WorkActivityData {
  const efforts = v1Efforts(input.nodes, input.edges);
  const memberNodeIds = new Set(efforts.flatMap((effort) => effort.nodeIds));
  const memberEdgeIds = new Set(efforts.flatMap((effort) => effort.edgeIds));
  const timezone = input.timezone ?? 'UTC';
  const nodesById = new Map(input.nodes.map((node) => [node.id, node]));
  const details: Record<string, WorkActivityPaneDetail> = {};
  for (const node of input.nodes) {
    if (!memberNodeIds.has(node.id)) continue;
    details[node.id] = {
      ...workActivityPaneDetail({
        node,
        nodesById,
        edges: input.edges,
        timezone,
        ...(input.ownedByViewer !== undefined ? { ownedByViewer: input.ownedByViewer } : {}),
        ...(input.askTranscript ? { askTranscript: input.askTranscript } : {}),
        reversedEdgeIds: new Set(input.edges
          .filter((edge) => REVERSED_RELATIONS.has(edge.relation))
          .map((edge) => edge.id)),
      }),
    };
  }
  const v1Context = new Set(efforts.flatMap((effort) => effort.contextNodeIds ?? []));
  for (const id of memberNodeIds) {
    const node = nodesById.get(id);
    if (node) details[id] = { ...details[id], emphasis: emphasisOf(node, { context: v1Context.has(id) }) };
  }
  for (const effort of efforts) {
    const subtitle = effortSubtitle(effort, details, nodesById);
    if (subtitle) effort.subtitle = subtitle;
  }
  return {
    efforts,
    details,
    // No lease exists in v1, so nothing animates. A `running` status says the
    // process lifecycle, not that anything was observed moving just now.
    activeEdgeIds: [],
    // A failed EDGE needs attempt evidence, which only v2 carries.
    failedEdgeIds: [],
    edgeLabels: {},
    reversedEdgeIds: input.edges
      .filter((edge) => REVERSED_RELATIONS.has(edge.relation) && memberEdgeIds.has(edge.id))
      .map((edge) => edge.id),
    temporalMode: 'recent',
    events: v1Events(input.nodes, input.edges, memberNodeIds, memberEdgeIds),
  };
}

/** The authorized effort/detail/freshness half of the presentation. */
export function workActivityData(input: WorkActivityDataInput): WorkActivityData {
  return input.v2 && input.v2.efforts.length > 0 ? v2Data(input, input.v2) : v1Data(input);
}

/**
 * The complete controlled presentation, or `null` when no authorized effort
 * exists — the caller then renders the legacy graph rather than an empty
 * frame that implies the person shared nothing.
 */
export function buildWorkActivityPresentation(
  input: WorkActivityPresentationInput,
): WorkActivityPresentation | null {
  const data = workActivityData(input);
  if (data.efforts.length === 0) return null;
  const bounds = workActivityDayBounds(input.day, input.timezone);
  // The visible window is a HIGHLIGHT over the day, not a membership filter.
  // Dropping nodes outside it emptied the default view completely — the
  // default is the latest fifteen minutes, and a person's day mostly is not in
  // them. The strip and its event markers say when things happened; the frames
  // say what the work was.
  const window = input.window ?? defaultWorkActivityWindow(bounds, input.now);
  return {
    efforts: data.efforts,
    details: data.details,
    activeEdgeIds: data.activeEdgeIds,
    ...(data.failedEdgeIds.length > 0 ? { failedEdgeIds: data.failedEdgeIds } : {}),
    ...(Object.keys(data.edgeLabels).length > 0 ? { edgeLabels: data.edgeLabels } : {}),
    ...(data.reversedEdgeIds.length > 0 ? { reversedEdgeIds: data.reversedEdgeIds } : {}),
    ...(input.detailsPlacement ? { detailsPlacement: input.detailsPlacement } : {}),
    ...(input.title ? { title: input.title } : {}),
    ...(input.subtitle ? { subtitle: input.subtitle } : {}),
    ...(input.expanded !== undefined ? { expanded: input.expanded } : {}),
    ...(input.onExpand ? { onExpand: input.onExpand } : {}),
    ...(input.onPopOut ? { onPopOut: input.onPopOut } : {}),
    ...(input.onClose ? { onClose: input.onClose } : {}),
    mode: input.mode,
    window,
    bounds,
    temporalMode: data.temporalMode,
    ...(data.events.length > 0 ? { events: data.events } : {}),
    view: input.view ?? EMPTY_WORK_ACTIVITY_VIEW,
    ...(input.omitted ? { omitted: input.omitted } : {}),
    onWindowChange: input.onWindowChange,
    onViewChange: input.onViewChange,
    ...(input.onFeedback ? { onFeedback: input.onFeedback } : {}),
  };
}

/**
 * The deck a selected revision belongs to, open at that revision.
 *
 * A `change` node is folded into its deck's card (`foldedRevisionNodes`), so
 * it is never drawn on its own: selecting one — from the list, a deep link, a
 * relationship row — left a pane that said only "From 18:17" and a canvas
 * with nothing to focus, which dropped the reader into the list view. The
 * revision is the deck's own revision whose save time is the change's start
 * (the platform projects one `change` per saved revision from that record).
 * Anything else — a change that edits no deck, or two, or a revision the
 * deck's detail no longer lists — is left as it is.
 */
export function revisionSelectionOf(
  selection: { kind: string; id: string } | null | undefined,
  nodesById: Readonly<Record<string, ViewerWorkNode>>,
  edges: readonly ViewerWorkEdge[],
  details: readonly ViewerWorkActivityDetail[] | undefined,
): { kind: 'node'; id: string; revisionId: string } | null {
  if (selection?.kind !== 'node') return null;
  const change = nodesById[selection.id];
  if (change?.kind !== 'change') return null;
  const decks = [...new Set(edges
    .filter((edge) => edge.relation === 'edited' && edge.fromId === change.id && nodesById[edge.toId]?.kind === 'document')
    .map((edge) => edge.toId))];
  if (decks.length !== 1) return null;
  const savedAt = Date.parse(change.startedAt ?? change.updatedAt);
  const revisions = (details ?? []).find((detail) => detail.nodeId === decks[0])?.artifact?.revisions ?? [];
  // The revision saved by this change; otherwise — an edit of the deck's text,
  // which saves no revision of its own (NFR #229) — the newest revision saved
  // at or before it, which is the one that edit was made on.
  const revision = revisions.find((candidate) => Date.parse(candidate.createdAt) === savedAt)
    ?? revisions.filter((candidate) => Date.parse(candidate.createdAt) <= savedAt)
      .sort((left, right) => Date.parse(right.createdAt) - Date.parse(left.createdAt))[0];
  return revision ? { kind: 'node', id: decks[0], revisionId: revision.id } : null;
}
