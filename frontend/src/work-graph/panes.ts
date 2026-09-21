// frontend/src/work-graph/panes.ts
//
// The per-kind detail pane a node opens, built from the same authorized
// snapshot the canvas draws.
//
// ## Why these types live here and not in ui-components
//
// The shared renderer is adding these fields to `WorkActivityNodeDetail`. Until
// that release is pinned, `WorkActivityPaneDetail` below is a local structural
// extension with the AGREED field names, so `tsc -b` stays green and the day
// the new pin lands the adapter output already fits. The pinned 2.332.0
// renderer ignores the extra keys; nothing here changes what it draws today.
//
// ## What a pane may say
//
// Every line comes from an authorized field of the snapshot: the node's own
// title/description/status/timestamps, the v2 artifact revisions and anchors,
// the v2 tool list, and the edges the source actually supplied. Where the
// prototype's copy needs a fact the contract does not carry — a transcript's
// speaker count, an agent's error summary — the pane says less rather than
// guessing. Transcript segments and grounded Ask have no producer at all yet,
// so the transcript pane reports Ask as unavailable instead of answering.

import type {
  WorkActivityNodeDetail,
  WorkArtifactRevision,
} from '@connorhoehn/ui-components/graph';
import type { ViewerWorkEdge, ViewerWorkNode, WorkGraphSelection } from './contracts';

export type WorkActivityBannerTone = 'info' | 'success' | 'error';

export interface WorkActivityBanner {
  tone: WorkActivityBannerTone;
  title: string;
  description?: string;
}

/** A row in SOURCES USED / WORK ITEM: opening it selects the canonical node. */
export interface WorkActivitySourceRow {
  id: string;
  title: string;
  meta?: string;
  selection: Exclude<WorkGraphSelection, null>;
}

export interface WorkActivityTranscriptSegment {
  at: string;
  speaker: string;
  text: string;
  anchorId?: string;
}

/**
 * Grounded transcript Ask. No authorized producer exists, so `enabled` is
 * false and `unavailableReason` is what the pane shows. A disabled Ask is the
 * honest answer; a sample answer would be a fabricated citation.
 */
export interface WorkActivityAsk {
  enabled: boolean;
  unavailableReason?: string;
  onAsk?(question: string): Promise<{ text: string; citations: WorkActivitySourceRow[] }>;
}

export interface WorkActivityPaneSections {
  /** Upstream nodes wired into this one by supplied edges. */
  inputs?: string[];
  tools?: string[];
  sources?: WorkActivitySourceRow[];
  workItem?: WorkActivitySourceRow;
  description?: string;
}

export interface WorkArtifactSlide {
  id: string;
  index: number;
  title: string;
}

export type WorkActivityPaneRevision = WorkArtifactRevision & { slides?: WorkArtifactSlide[] };

export interface WorkActivityPaneDetail extends WorkActivityNodeDetail {
  banner?: WorkActivityBanner;
  /** "<kind label> · Shared with you", or "· Running" for a live process. */
  subtitle?: string;
  sections?: WorkActivityPaneSections;
  transcript?: {
    segments: WorkActivityTranscriptSegment[];
    ask?: WorkActivityAsk;
  };
  artifact?: NonNullable<WorkActivityNodeDetail['artifact']> & {
    revisions: WorkActivityPaneRevision[];
  };
}

export const ASK_UNAVAILABLE_REASON =
  'Ask is unavailable: no authorized transcript query is connected yet.';

const KIND_LABELS: Record<ViewerWorkNode['kind'], string> = {
  project: 'Project',
  terminal: 'Cloud terminal',
  agent: 'Agent',
  run: 'Run',
  document: 'Document',
  change: 'Change',
  conversation: 'Conversation',
  meeting: 'Meeting',
  transcript: 'Meeting transcript',
  task: 'Work item',
};

/** Live process states, as distinct from "the person is online" and "it is shared". */
function isLive(node: ViewerWorkNode): boolean {
  return !node.endedAt && (node.status === 'running' || node.status === 'waiting');
}

export function workActivityKindLabel(
  node: ViewerWorkNode,
  mediaKind?: 'presentation' | 'document' | 'image',
): string {
  if (node.kind === 'document' && mediaKind === 'presentation') return 'Presentation';
  if (node.kind === 'document' && mediaKind === 'image') return 'Image';
  return KIND_LABELS[node.kind];
}

function timeOfDay(value: string | undefined, timezone: string): string | null {
  if (!value) return null;
  const at = Date.parse(value);
  if (!Number.isFinite(at)) return null;
  return new Intl.DateTimeFormat('en-GB', {
    hour: '2-digit', minute: '2-digit', hour12: false, timeZone: timezone,
  }).format(new Date(at));
}

/** "08:30–09:00", "from 09:15", or nothing when the snapshot carries no times. */
export function workActivityTimeRange(node: ViewerWorkNode, timezone: string): string | null {
  const from = timeOfDay(node.startedAt, timezone);
  const to = timeOfDay(node.endedAt, timezone);
  if (from && to) return `${from}–${to}`;
  if (from) return `from ${from}`;
  return to ? `until ${to}` : null;
}

function sourceRow(node: ViewerWorkNode, timezone: string, mediaKind?: 'presentation' | 'document' | 'image'): WorkActivitySourceRow {
  const parts = [workActivityKindLabel(node, mediaKind), workActivityTimeRange(node, timezone), node.description]
    .filter((part): part is string => !!part);
  return {
    id: node.id,
    title: node.title,
    ...(parts.length > 0 ? { meta: parts.join(' · ') } : {}),
    selection: { kind: 'node', id: node.id },
  };
}

interface ArtifactState {
  revisions: WorkActivityPaneRevision[];
  pending?: NonNullable<WorkActivityNodeDetail['artifact']>['pending'];
  mediaKind?: 'presentation' | 'document' | 'image';
}

/**
 * The status banner. A failed generation is an error the viewer must be able
 * to act on; a pending one must never read as though the newer revision is
 * already there.
 */
export function workActivityBanner(
  node: ViewerWorkNode,
  artifact: ArtifactState | undefined,
  timezone: string,
): WorkActivityBanner {
  const latestReady = artifact?.revisions[artifact.revisions.length - 1];
  const pending = artifact?.pending;
  if (pending?.status === 'failed') {
    return {
      tone: 'error',
      title: `${pending.label} failed`,
      description: latestReady
        ? `${latestReady.label} is still available · inspect run`
        : 'Inspect run',
      ...(pending.message ? { description: pending.message } : {}),
    };
  }
  if (pending?.status === 'generating') {
    return {
      tone: 'info',
      title: `Generating ${pending.label}`,
      ...(latestReady
        ? { description: `${latestReady.label} is available to review while the agent works` }
        : {}),
    };
  }
  if (node.status === 'error') {
    return {
      tone: 'error',
      title: `${node.title} failed`,
      ...(node.description ? { description: node.description } : {}),
    };
  }
  if (isLive(node)) {
    const started = timeOfDay(node.startedAt, timezone);
    return {
      tone: 'info',
      title: `${node.title} ${node.status === 'waiting' ? 'waiting' : 'running'}`,
      ...(started ? { description: `Session started ${started} · Shared with you` } : {}),
    };
  }
  if (node.kind === 'transcript' || node.kind === 'meeting') {
    const range = workActivityTimeRange(node, timezone);
    return {
      tone: 'success',
      title: node.kind === 'transcript' ? 'Transcript ready' : node.title,
      description: [node.title, range].filter(Boolean).join(' · '),
    };
  }
  if (latestReady) {
    return { tone: 'success', title: `${latestReady.label} ready`, description: node.title };
  }
  return {
    tone: 'info',
    title: node.title,
    description: node.description ?? 'Shared work context',
  };
}

export interface WorkActivityPaneInput {
  node: ViewerWorkNode;
  nodesById: ReadonlyMap<string, ViewerWorkNode>;
  edges: readonly ViewerWorkEdge[];
  timezone: string;
  /** v2 tool list for this node; absent on the v1 path. */
  tools?: readonly string[];
  artifact?: ArtifactState;
}

/**
 * Everything the pane shows beyond the canvas node itself. Upstream/downstream
 * come from supplied edges only — never from "same person, same day".
 */
export function workActivityPaneDetail(input: WorkActivityPaneInput): WorkActivityPaneDetail {
  const { node, nodesById, edges, timezone } = input;
  const upstream = edges
    .filter((edge) => edge.toId === node.id)
    .map((edge) => nodesById.get(edge.fromId))
    .filter((candidate): candidate is ViewerWorkNode => !!candidate);

  const inputs = upstream.map((source) => source.title);
  const sources = upstream.map((source) => sourceRow(source, timezone));
  const workItem = upstream.find((source) => source.kind === 'task' || source.kind === 'project');

  const sections: WorkActivityPaneSections = {
    ...(inputs.length > 0 ? { inputs } : {}),
    ...(input.tools && input.tools.length > 0 ? { tools: [...input.tools] } : {}),
    ...(sources.length > 0 ? { sources } : {}),
    ...(workItem ? { workItem: sourceRow(workItem, timezone) } : {}),
    ...(node.description ? { description: node.description } : {}),
  };

  const isProcess = node.kind === 'agent' || node.kind === 'run' || node.kind === 'terminal';
  return {
    banner: workActivityBanner(node, input.artifact, timezone),
    subtitle: `${workActivityKindLabel(node, input.artifact?.mediaKind)} · ${
      isProcess && isLive(node) ? 'Running' : 'Shared with you'
    }`,
    ...(Object.keys(sections).length > 0 ? { sections } : {}),
    ...(node.kind === 'transcript' || node.kind === 'meeting'
      ? {
        transcript: {
          // No producer sends authorized segments yet. An empty list is the
          // honest shape; sample lines would be fabricated quotes.
          segments: [],
          ask: { enabled: false, unavailableReason: ASK_UNAVAILABLE_REASON },
        },
      }
      : {}),
  };
}
