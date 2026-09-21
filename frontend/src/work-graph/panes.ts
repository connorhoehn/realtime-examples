// frontend/src/work-graph/panes.ts
//
// The per-kind detail pane a node opens, built from the same authorized
// snapshot the canvas draws.
//
// The shapes are the renderer's own (`WorkActivityNodeDetail` and friends,
// ui-components 2.333.0) — re-exported here so the rest of the host imports
// them from one place. What lives here is the derivation: which authorized
// field becomes which line.
//
// ## What a pane may say
//
// Every line comes from an authorized field of the snapshot: the node's own
// title/description/status/timestamps, the v2 artifact revisions and anchors,
// the v2 tool list, and the edges the source actually supplied. Where the
// prototype's copy needs a fact the contract does not carry — a transcript's
// speaker count, a quoted excerpt, an agent's error summary — the pane says
// less rather than guessing. Transcript segments and grounded Ask have no
// producer at all yet, so the transcript pane reports Ask as unavailable
// instead of answering.

import type {
  WorkActivityAsk,
  WorkActivityAskAnswer,
  WorkActivityBanner,
  WorkActivityNodeDetail,
  WorkActivityPaneAction,
  WorkActivityPaneSections,
  WorkActivityReference,
  WorkActivityTranscriptSegment,
  WorkArtifactRevision,
  WorkArtifactSlide,
} from '@connorhoehn/ui-components/graph';
import type { ViewerWorkActivityDetail } from '@connorhoehn/realtime-modules/work-graph';
import type { ViewerWorkEdge, ViewerWorkNode } from './contracts';

export type {
  WorkActivityAsk,
  WorkActivityAskAnswer,
  WorkActivityBanner,
  WorkActivityNodeDetail,
  WorkActivityPaneAction,
  WorkActivityPaneSections,
  WorkActivityReference,
  WorkActivityTranscriptSegment,
  WorkArtifactRevision,
  WorkArtifactSlide,
};

/**
 * The renderer's detail shape, unchanged. The alias is what the host used
 * while these fields were still unreleased; it now resolves to the real type.
 */
export type WorkActivityPaneDetail = WorkActivityNodeDetail;
export type WorkActivityPaneRevision = WorkArtifactRevision;
export type ArtifactState = NonNullable<WorkActivityNodeDetail['artifact']> & {
  mediaKind?: 'presentation' | 'document' | 'image';
};

/**
 * "v3 generating · v2 available" — an artifact's body line.
 *
 * Composed from the artifact's own revisions and pending attempt, which is why
 * it is safe: every part of it is a label the server already disclosed. Given
 * no line at all the renderer falls back to the node's status word, and
 * "completed" on a deck that is mid-generation is worse than saying nothing.
 */
export function workArtifactStateLine(artifact: ArtifactState | undefined): string | undefined {
  const latestReady = artifact?.revisions[artifact.revisions.length - 1];
  const pending = artifact?.pending;
  if (pending) {
    const state = pending.status === 'failed' ? 'failed' : 'generating';
    return latestReady
      ? `${pending.label} ${state} · ${latestReady.label} available`
      : `${pending.label} ${state}`;
  }
  return latestReady ? `${latestReady.label} available` : undefined;
}

export const ASK_UNAVAILABLE_LABEL =
  'Ask is unavailable: this viewer does not hold the capability to query this transcript.';

/** Said when the transcript genuinely contains no answer. Not an error state. */
export const ASK_NO_ANSWER_TEXT = 'Nothing in this transcript answers that.';

/**
 * A disabled Ask still has to be given an `onAsk`. It refuses, loudly — the
 * one thing this must never do is answer, because an answer with no authorized
 * transcript behind it is a fabricated citation.
 */
export const UNAVAILABLE_ASK: WorkActivityAsk = {
  enabled: false,
  unavailableLabel: ASK_UNAVAILABLE_LABEL,
  onAsk: () => Promise.reject(new Error(ASK_UNAVAILABLE_LABEL)),
};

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

function referenceRow(
  node: ViewerWorkNode,
  timezone: string,
  mediaKind?: 'presentation' | 'document' | 'image',
): WorkActivityReference {
  const parts = [workActivityKindLabel(node, mediaKind), workActivityTimeRange(node, timezone), node.description]
    .filter((part): part is string => !!part);
  return {
    id: node.id,
    title: node.title,
    ...(parts.length > 0 ? { meta: parts.join(' · ') } : {}),
    // An existence-only row may be named but not opened.
    ...(node.disclosure === 'existence' || node.locked
      ? {}
      : { selection: { kind: 'node' as const, id: node.id } }),
  };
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
      description: pending.message
        ?? (latestReady ? `${latestReady.label} is still available · inspect run` : 'Inspect run'),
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

/**
 * The authorized v2 detail for this node, when the server sent one. Every
 * field here was filtered for this viewer server-side, so it WINS over the
 * host's own derivation — the host guesses only where the server said nothing.
 */
/**
 * The authorized v2 detail for this node, as the server sends it. Every field
 * was filtered for this viewer server-side, so it WINS over anything the host
 * could derive — the host fills in only where the server said nothing.
 */
export type AuthorizedPaneDetail = ViewerWorkActivityDetail;

export interface WorkActivityPaneInput {
  node: ViewerWorkNode;
  nodesById: ReadonlyMap<string, ViewerWorkNode>;
  edges: readonly ViewerWorkEdge[];
  timezone: string;
  /** v2 tool list for this node; absent on the v1 path. */
  tools?: readonly string[];
  artifact?: ArtifactState;
  authorized?: AuthorizedPaneDetail;
  /**
   * Host-owned transcript query. Given, and with the viewer holding the
   * capability, Ask is live; absent, the pane says so rather than answering.
   */
  askTranscript?(nodeId: string, question: string): Promise<WorkActivityAskAnswer>;
}

function linkRow(
  link: { nodeId: string; label: string; meta?: string },
  nodesById: ReadonlyMap<string, ViewerWorkNode>,
): WorkActivityReference {
  const node = nodesById.get(link.nodeId);
  return {
    id: link.nodeId,
    title: link.label,
    ...(link.meta ? { meta: link.meta } : {}),
    ...(node && node.disclosure !== 'existence' && !node.locked
      ? { selection: { kind: 'node' as const, id: link.nodeId } }
      : {}),
  };
}

/**
 * Everything the card and the pane show beyond the node's own title. Upstream
 * and downstream come from supplied edges only — never from "same person,
 * same day".
 */
export function workActivityPaneDetail(input: WorkActivityPaneInput): WorkActivityPaneDetail {
  const { node, nodesById, edges, timezone } = input;
  const upstream = edges
    .filter((edge) => edge.toId === node.id)
    .map((edge) => nodesById.get(edge.fromId))
    .filter((candidate): candidate is ViewerWorkNode => !!candidate);

  const authorized = input.authorized;
  const range = workActivityTimeRange(node, timezone);
  const derivedLine = [node.description, range].filter(Boolean).join(' · ');
  // The server's own summary wins outright — for an artifact that is the
  // revision state ("v3 generating · v2 available"). Only where it sends none
  // does the host compose one from the revision labels it already disclosed,
  // because with no line at all the renderer falls back to the node's status
  // word and says "completed" about a deck that is mid-generation.
  const summaryLine = authorized?.summary
    ?? (input.artifact ? workArtifactStateLine(input.artifact) : undefined);
  const lines = summaryLine || authorized?.lines?.length
    ? [summaryLine, ...(authorized?.lines ?? [])].filter((line): line is string => !!line)
    : (authorized ? [] : [derivedLine].filter((line): line is string => !!line));

  // De-duplicated: two revisions of the same document are two nodes with one
  // title, and a chip list that repeats "Sprint review · revision" twice says
  // nothing the first one did not. (The renderer keys these chips by label.)
  const inputs = [...new Set(authorized?.inputs
    ? authorized.inputs.map((link) => link.label)
    : upstream.map((source) => source.title))];
  const sourceRows = authorized?.sources
    ? authorized.sources.map((link) => linkRow(link, nodesById))
    : upstream.map((source) => referenceRow(source, timezone));
  const seenSources = new Set<string>();
  const sources = sourceRows.filter((row) => !seenSources.has(row.id) && seenSources.add(row.id));
  const derivedWorkItem = upstream.find((source) => source.kind === 'task' || source.kind === 'project');
  const workItem = authorized?.workItem
    ? linkRow(authorized.workItem, nodesById)
    : (derivedWorkItem ? referenceRow(derivedWorkItem, timezone) : undefined);

  const sections: WorkActivityPaneSections = {
    ...(inputs.length > 0 ? { inputs } : {}),
    ...(input.tools && input.tools.length > 0 ? { tools: [...input.tools] } : {}),
    ...(sources.length > 0 ? { sources } : {}),
    ...(workItem ? { workItem } : {}),
    ...(node.description ? { description: node.description } : {}),
  };

  const pending = input.artifact?.pending;
  const latestReady = input.artifact?.revisions[input.artifact.revisions.length - 1];
  const actions: WorkActivityPaneAction[] = [];
  if (pending?.status === 'failed' && latestReady) {
    actions.push({ id: 'inspect-available', label: `Inspect available ${latestReady.label}` });
  }

  const isProcess = node.kind === 'agent' || node.kind === 'run' || node.kind === 'terminal';
  // Transcript tabs belong to a node that HAS a transcript. Offering them on a
  // meeting whose transcript lives on its own node produced a pane whose Ask
  // tab said "no transcript rows are shared with you" about a transcript that
  // is shared, one card away.
  const isTranscript = !!authorized?.transcript;

  // A badge is an authorized state WORD the source chose — "Ready", "Tests
  // running". Deriving one from `status` put a grey "Ready" on every meeting,
  // document and task in the graph, which says nothing and crowds the card.
  const badge = authorized?.badge;

  // Footers name what a thing IS and who can see it, and only two kinds have
  // one: an artifact ("First draft · 09:27 / Shared") and a live session
  // ("Cloud session · 09:15 / Shared"). Every other card ended up carrying an
  // "Updated 16:47 · Shared" line that the design does not have and that told
  // the reader nothing they had asked for.
  const sessionStarted = timeOfDay(node.startedAt, timezone);
  const footer = authorized?.footer
    ?? (node.kind === 'terminal' && sessionStarted
      ? { label: `Cloud session · ${sessionStarted}`, note: 'Shared' }
      : undefined);

  return {
    ...(lines.length > 0 ? { lines } : {}),
    ...(badge ? { badge } : {}),
    ...(authorized?.excerpt ? { excerpt: authorized.excerpt } : {}),
    ...(authorized?.participants?.length
      ? {
        participants: authorized.participants.map((person) => ({
          id: person.id,
          label: person.label,
          ...(person.avatarUrl ? { avatarUrl: person.avatarUrl } : {}),
        })),
      }
      : {}),
    ...(footer ? { footer } : {}),
    banner: workActivityBanner(node, input.artifact, timezone),
    subtitle: `${workActivityKindLabel(node, input.artifact?.mediaKind)} · ${
      isProcess && isLive(node) ? 'Running' : 'Shared with you'
    }`,
    ...(Object.keys(sections).length > 0 ? { sections } : {}),
    ...(actions.length > 0 ? { actions } : {}),
    ...(isTranscript || authorized?.transcript
      ? {
        transcript: {
          // Verbatim from the server, which already filtered them for this
          // viewer. Nothing is composed here; an absent set stays empty rather
          // than being filled with plausible-looking lines.
          segments: (authorized?.transcript?.segments ?? []).map((segment) => ({
            id: segment.id,
            at: timeOfDay(segment.at, timezone) ?? segment.at,
            speaker: segment.speaker,
            text: segment.text,
            anchorId: segment.id,
          })),
          // Live only when the viewer holds the capability AND the host has a
          // query to call. Either missing and it refuses rather than producing
          // an answer with no grounding behind it.
          ask: authorized?.transcript?.askEnabled && input.askTranscript
            ? {
              enabled: true,
              placeholder: 'Anything for me?',
              onAsk: (question: string) => input.askTranscript!(node.id, question),
            }
            : UNAVAILABLE_ASK,
        },
        ...(authorized?.transcript?.askEnabled && input.askTranscript
          ? {}
          : { note: 'This pane shows the shared work context. Asking this transcript needs a capability this viewer does not hold.' }),
      }
      : {}),
    ...(node.kind === 'terminal'
      ? { note: 'This pane shows the session’s work context. Terminal output depends on an authorized observation capability.' }
      : {}),
  };
}
