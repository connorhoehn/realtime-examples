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
import { workPauseLabel } from '@connorhoehn/ui-components/graph';
import type { ViewerWorkActivityDetail } from '@connorhoehn/realtime-modules/work-graph';
import type { ViewerWorkEdge, ViewerWorkNode } from './contracts';
import { deckHeadingSubtitle } from '../components/doc-editor/presentationDocument';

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
  // A shared meeting IS its transcript as far as a reader is concerned: that is
  // what they can open, and what the pane shows.
  meeting: 'Meeting transcript',
  transcript: 'Meeting transcript',
  task: 'Work item',
};

/**
 * The agent behind a run, as the server named it.
 *
 * The contract has no field for it — the name arrives inside an authorized
 * body line ("Presentation agent · 3 tools"), which is the only place it is
 * said. Taking the clause before the separator is reading that line, not
 * inventing a name: with no line, the pane falls back to the node's own title
 * rather than guessing.
 */
export function workActivityAgentName(
  node: ViewerWorkNode,
  authorized: AuthorizedPaneDetail | undefined,
): string {
  const line = authorized?.lines?.find((candidate) => / agent\b/i.test(candidate));
  const name = line?.split('·')[0]?.trim();
  // A run titled "<pipeline> · <instruction>" is run by the pipeline: the
  // banner said "Presentation edit · Make this bullet name who owns the
  // rollback, briefly finished" — the whole title again, with a verb.
  const pipeline = node.title.includes(' · ') ? node.title.split(' · ')[0]?.trim() : undefined;
  return name || pipeline || node.title;
}

/**
 * "08:30–09:00" where an authorized line says one — leading the line (a
 * meeting's own "08:30–09:00 · 30 min") or as a clause after a separator (a
 * transcript's "Planning sync · 08:30–09:00", which names its meeting's span).
 */
function authorizedTimeRange(lines: readonly string[] | undefined): string | undefined {
  for (const line of lines ?? []) {
    const match = /(?:^|·\s*)(\d{1,2}:\d{2}\s*[–-]\s*\d{1,2}:\d{2})/.exec(line.trim());
    if (match) return match[1].replace(/\s*[–-]\s*/, '–');
  }
  return undefined;
}

/**
 * When a transcript's lines were spoken: first to last segment. The fallback
 * when no meeting span was disclosed — never the node's own time, which for a
 * transcript is when it became READY (after the call), and read as "from
 * 09:02" above lines stamped 08:42–08:53.
 */
function spokenTimeRange(
  segments: readonly { at?: string }[] | undefined,
  timezone: string,
): string | undefined {
  const times = (segments ?? [])
    .map((segment) => segment.at)
    .filter((at): at is string => !!at && Number.isFinite(Date.parse(at)))
    .sort((left, right) => Date.parse(left) - Date.parse(right));
  const from = timeOfDay(times[0], timezone);
  const to = timeOfDay(times[times.length - 1], timezone);
  if (!from || !to) return undefined;
  return from === to ? from : `${from}–${to}`;
}

/**
 * "Yours" / "Shared with you", or nothing.
 *
 * Both halves are facts the host holds: whose activity this is, and whether the
 * server disclosed the node beyond its bare existence. An existence-only row
 * has not been shared with the reader in any useful sense — they have been told
 * it is there — so it gets no clause rather than a claim about access it does
 * not have. An undefined owner means the host did not say, and a pane must not
 * decide that on its behalf.
 */
export function sharingClause(
  node: ViewerWorkNode,
  ownedByViewer: boolean | undefined,
): string | undefined {
  if (ownedByViewer === undefined) return undefined;
  if (ownedByViewer) return 'Yours';
  return node.disclosure === 'existence' ? undefined : 'Shared with you';
}

function isRunNode(node: ViewerWorkNode): boolean {
  return node.kind === 'agent' || node.kind === 'run';
}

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

/**
 * The time a card or row names for a node. A transcript or meeting says when
 * the call ran (its authorized span, else when its lines were spoken); every
 * other node says its own projected time.
 */
function nodeTimeRange(
  node: ViewerWorkNode,
  authorized: AuthorizedPaneDetail | undefined,
  timezone: string,
): string | null {
  if (node.kind === 'transcript' || node.kind === 'meeting') {
    return authorizedTimeRange(authorized?.lines)
      ?? spokenTimeRange(authorized?.transcript?.segments, timezone)
      ?? workActivityTimeRange(node, timezone);
  }
  return workActivityTimeRange(node, timezone);
}

function referenceRow(
  node: ViewerWorkNode,
  timezone: string,
  mediaKind?: 'presentation' | 'document' | 'image',
  authorized?: AuthorizedPaneDetail,
): WorkActivityReference {
  const parts = [workActivityKindLabel(node, mediaKind), nodeTimeRange(node, authorized, timezone), node.description]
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
/** "Shared with you · from 09:04" for a reader someone shared with; "From 09:04" for the owner. */
function fallbackLine(range: string | null | undefined, sharedWithReader: boolean): string {
  if (range) return sharedWithReader ? `Shared with you · ${range}` : range.charAt(0).toUpperCase() + range.slice(1);
  return sharedWithReader ? 'Shared work context' : 'Your work context';
}

export function workActivityBanner(
  node: ViewerWorkNode,
  artifact: ArtifactState | undefined,
  timezone: string,
  authorized?: AuthorizedPaneDetail,
  /** The failed step a stopped one was waiting on, named by its title. */
  stoppedBy?: string,
  /**
   * Whether the reader owns this activity (see `sharingClause`). The banner
   * said "Shared with you" on the owner's own graph — "#general · Yours" over
   * "Shared with you · from 09:04" (loop 24, the seeded conversation node).
   */
  ownedByViewer?: boolean,
): WorkActivityBanner {
  const sharedWithReader = sharingClause(node, ownedByViewer) === 'Shared with you';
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
  // A process is named by WHAT IS RUNNING IT, not by the node's own row label:
  // "Presentation agent failed" tells a reader who to ask; "Generate
  // presentation failed" repeats the title above it.
  const isRun = node.kind === 'agent' || node.kind === 'run';
  if (isRun) {
    const agent = workActivityAgentName(node, authorized);
    if (node.status === 'error') {
      return {
        tone: 'error',
        title: `${agent} failed`,
        // The failure the source reported, never a stack or a guess.
        ...(authorized?.summary ? { description: authorized.summary } : {}),
      };
    }
    // A finished run says so. Without this it fell through to the generic
    // banner — "Pipeline run" over "Presentation agent · 2 tools" — and the
    // pane was the one place that did not say whether the run had finished.
    if (node.status === 'completed') {
      const ended = timeOfDay(node.endedAt ?? node.updatedAt, timezone);
      // The card's line ("Presentation agent · 2 tools") is printed below the
      // banner already; the banner adds what it did and when it finished.
      const said = authorized?.summary;
      return {
        tone: 'success',
        title: `${agent} finished`,
        ...(said || ended ? { description: [said, ended ? `Finished ${ended}` : undefined].filter(Boolean).join(' · ') } : {}),
      };
    }
    if (isLive(node)) {
      // NFR #126: "Revise deck paused at write" / "… needs approval" — the
      // library's words for why, lower-cased into the sentence.
      const paused = workPauseLabel(node.status, authorized?.pause);
      return {
        tone: 'info',
        title: `${agent} ${paused ? paused.charAt(0).toLowerCase() + paused.slice(1) : node.status === 'waiting' ? 'waiting' : 'running'}`,
        // What it is doing — not when its session started, which the reader
        // did not ask and which the design does not show here.
        ...(authorized?.summary ? { description: authorized.summary } : {}),
      };
    }
  }
  // A step the run never reached: the card says "stopped", so the pane has
  // to as well — and why, when the graph shows it: the step it was waiting on
  // failed. Live, three such steps opened on "Shared work context".
  if (node.status === 'stopped') {
    const blocker = stoppedBy;
    return {
      tone: 'info',
      title: `${node.title} stopped`,
      description: authorized?.summary
        ?? (blocker ? `Not run — ${blocker} failed first` : 'Stopped before it finished'),
    };
  }
  if (node.status === 'error') {
    return {
      tone: 'error',
      title: `${node.title} failed`,
      ...(authorized?.summary ?? node.description
        ? { description: authorized?.summary ?? node.description }
        : {}),
    };
  }
  if (isLive(node)) {
    const started = timeOfDay(node.startedAt, timezone);
    // "Tests running in cloud terminal": the authorized state word, then where.
    const title = authorized?.badge
      ? `${authorized.badge} in ${node.title.toLowerCase()}`
      : `${node.title} ${node.status === 'waiting' ? 'waiting' : 'running'}`;
    return {
      tone: 'info',
      title,
      ...(started ? { description: `Session started ${started}${sharedWithReader ? ' · Shared with you' : ''}` } : {}),
    };
  }
  if (node.kind === 'transcript' || node.kind === 'meeting') {
    const range = nodeTimeRange(node, authorized, timezone);
    const speakers = authorized?.participants?.length;
    return {
      tone: 'success',
      title: 'Transcript ready',
      description: [node.title, range, speakers ? `${speakers} speakers` : undefined]
        .filter(Boolean).join(' · '),
    };
  }
  if (latestReady) {
    // Not the node's title under it: the pane's header already says it, and
    // "v4 ready / audit-e2e-1790150600" under "audit-e2e-1790150600" read twice.
    return { tone: 'success', title: `${latestReady.label} ready` };
  }
  // What the card itself says under the title ("Release plan · rev 6 ·
  // 09:08") is the one fact this pane has to add. The node's description is
  // NOT repeated here: the pane prints it as its own paragraph right below,
  // and a work item read "Gateway · Coverage checks" twice.
  const said = authorized?.lines?.find((line) => !!line && line !== node.description);
  // Failing that, the time its card shows ("from 22:19" on #general): live,
  // that card's pane said only "Shared work context".
  const range = said || node.description ? null : nodeTimeRange(node, authorized, timezone);
  return {
    tone: 'info',
    title: node.title,
    ...(said
      ? { description: said }
      : node.description ? {} : { description: fallbackLine(range, sharedWithReader) }),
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
  /**
   * Whether the reader is the person whose activity this is.
   *
   * The sharing clause used to be the literal "Shared with you" on every pane,
   * which is false on your OWN graph — where you are reading what you shared,
   * not what someone shared with you. Undefined means the host did not say, and
   * then the clause is omitted rather than guessed.
   */
  ownedByViewer?: boolean;
  artifact?: ArtifactState;
  authorized?: AuthorizedPaneDetail;
  /**
   * Host-owned transcript query. Given, and with the viewer holding the
   * capability, Ask is live; absent, the pane says so rather than answering.
   */
  askTranscript?(nodeId: string, question: string): Promise<WorkActivityAskAnswer>;
  /** The artifact a downstream node carries, for "Inspect available v2". */
  artifactOf?(nodeId: string): ArtifactState | undefined;
  /**
   * How the reader SEES the graph, which is not how the sources declared it.
   * `reversed` names the edges whose arrow was turned around; `folded` names
   * the revision nodes that were merged into what they edit. A pane that
   * ignores either lists a node's consumers as its inputs, and lists rows the
   * canvas deliberately does not draw.
   */
  reversedEdgeIds?: ReadonlySet<string>;
  foldedNodeIds?: ReadonlySet<string>;
  /** The authorized detail of another node, for a pane that surfaces it. */
  detailOf?(nodeId: string): AuthorizedPaneDetail | undefined;
  /** Opens a node through the host's authorized action exchange. */
  onOpenNode?(nodeId: string): void;
  /** Stops a live run through the same exchange (the run's own cancel route). */
  onStopRun?(nodeId: string): void;
  /** Opens one revision of an artifact at full size, through the same exchange. */
  onOpenPreview?(nodeId: string, revisionId: string, anchorId?: string): void;
  /**
   * Takes the reader to the recording this transcript came from, with a
   * question already drafted and the answer bound back to this conversation.
   */
  onAskTranscript?(nodeId: string, question: string): void;
}

/**
 * A first question, made only of the transcript's own words.
 *
 * The reader can rewrite it before anything is asked — that is the whole point
 * of drafting rather than asking. Nothing here is invented: the speakers are
 * the speakers the server disclosed and the subject is the opening line, so a
 * transcript about something else produces a question about that instead.
 */
export function draftTranscriptQuestion(
  transcript: { segments?: readonly { speaker: string; text: string }[] } | undefined,
): string {
  const segments = transcript?.segments ?? [];
  const speakers = [...new Set(segments.map((segment) => segment.speaker.trim()).filter(Boolean))].slice(0, 3);
  const who = speakers.length === 0
    ? null
    : speakers.length === 1
      ? speakers[0]
      : `${speakers.slice(0, -1).join(', ')} and ${speakers[speakers.length - 1]}`;
  const opening = (segments[0]?.text ?? '').trim().replace(/[.!?\s]+$/, '');
  const subject = opening ? opening.charAt(0).toLowerCase() + opening.slice(1) : null;
  if (!subject) return who ? `What did ${who} decide?` : 'What was decided here?';
  return who ? `What did ${who} decide about ${subject}?` : `What was decided about ${subject}?`;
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
  const reversed = input.reversedEdgeIds ?? new Set<string>();
  const folded = input.foldedNodeIds ?? new Set<string>();
  // The arrow as DRAWN. A `derived-from` edge is declared consumer → source and
  // drawn source → consumer, so reading `toId` blindly listed the run that
  // consumed a document as one of that document's own inputs.
  const neighbours = (wanted: 'upstream' | 'downstream') => edges
    .map((edge) => {
      const [from, to] = reversed.has(edge.id) ? [edge.toId, edge.fromId] : [edge.fromId, edge.toId];
      if (wanted === 'upstream' && to === node.id) return from;
      if (wanted === 'downstream' && from === node.id) return to;
      return undefined;
    })
    .filter((id): id is string => !!id && !folded.has(id))
    .map((id) => nodesById.get(id))
    .filter((candidate): candidate is ViewerWorkNode => !!candidate);
  const upstream = neighbours('upstream');

  const authorized = input.authorized;
  const range = nodeTimeRange(node, input.authorized, timezone);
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

  // Which sections this KIND has, per the design: a run says what it was
  // given, an artifact says what it was made from, and a document or a task
  // says neither — it just is. Where the server sends a list it is used
  // exactly, and never augmented from the graph.
  //
  // De-duplicated by label because the renderer keys these chips by it: two
  // revisions of one document are two nodes with one title, and repeating the
  // chip says nothing the first one did not.
  const inputLabels = authorized?.inputs
    ? authorized.inputs.map((link) => link.label)
    : (isRunNode(node) ? upstream.map((source) => source.title) : []);
  const inputs = [...new Set(inputLabels)];
  const sourceRows = authorized?.sources
    ? authorized.sources.map((link) => linkRow(link, nodesById))
    // Not when the server already listed them as INPUTS: the same two rows
    // under two headings on one pane is the pane saying it twice.
    : (!authorized?.inputs && (input.artifact || isRunNode(node))
      ? upstream.map((source) => referenceRow(source, timezone, undefined, input.detailOf?.(source.id)))
      : []);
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
    actions.push({
      id: 'inspect-available',
      label: `Inspect available ${latestReady.label}`,
      selection: { kind: 'node', id: node.id, revisionId: latestReady.id },
    });
  }

  // A run's own pane offers the same way out: the revision that IS available,
  // whatever happened to the one being generated. The artifact is found by the
  // `produced` edge, so this only ever points at something the run made.
  if (isRunNode(node)) {
    const produced = edges
      .filter((edge) => edge.fromId === node.id && edge.relation === 'produced')
      .map((edge) => ({ id: edge.toId, artifact: input.artifactOf?.(edge.toId) }))
      .find((candidate) => !!candidate.artifact);
    const ready = produced?.artifact?.revisions[produced.artifact.revisions.length - 1];
    if (produced && ready) {
      actions.push({
        id: 'inspect-available',
        label: `Inspect available ${ready.label}`,
        selection: { kind: 'node', id: produced.id, revisionId: ready.id },
      });
    }
    // The revision THIS run wrote — named by the server on the run's work
    // item (the deck it edited, `meta` = the revision id), and offered only
    // when that revision is one the viewer can see in the deck's own list.
    // Not the head: another save may have landed since, and "open the deck
    // this edit wrote" must land on what the edit wrote.
    const edited = authorized?.workItem;
    const editedArtifact = edited?.meta ? input.artifactOf?.(edited.nodeId) : undefined;
    const written = edited?.meta
      ? editedArtifact?.revisions.find((revision) => revision.id === edited.meta || revision.label === edited.meta)
      : undefined;
    if (edited && written) {
      actions.push({
        id: 'open-written-revision',
        label: `Open ${editedArtifact?.mediaKind === 'presentation' || !editedArtifact?.mediaKind ? 'presentation' : 'document'} at ${written.label}`,
        selection: { kind: 'node', id: edited.nodeId, revisionId: written.id },
      });
    }
    // Every run and step opens its run page (the server answers the route,
    // /pipelines/<pipelineId>/runs/<runId>) — not only a failed one: a
    // finished composer edit is exactly where a reader wants to see the steps.
    // Only where the viewer actually holds the capability to look at the run.
    if (node.capabilities.includes('view-run') && input.onOpenNode) {
      const open = input.onOpenNode;
      actions.push({ id: 'inspect-run', label: 'Open run', onSelect: () => open(node.id) });
    }
    // A run still going can be stopped from here: the same capability that
    // lets the viewer look at it names the run's route, and the cancel goes
    // to that route — whichever replica holds the run applies it (NFR #120).
    if (isRunNode(node) && isLive(node) && node.capabilities.includes('view-run') && input.onStopRun) {
      const stop = input.onStopRun;
      actions.push({ id: 'stop-run', label: 'Stop run', onSelect: () => stop(node.id) });
    }
  }

  // A plain document — one with no artifact inspector, which carries its own
  // "Open presentation" — is opened through the same authorized exchange as
  // every other drilldown, so a refused open is the server's answer.
  if (node.kind === 'document' && !input.artifact && input.onOpenNode
    && node.capabilities.includes('view-document')) {
    const openDocument = input.onOpenNode;
    const target = node.id;
    actions.push({ id: 'open-document', label: 'Open document', onSelect: () => openDocument(target) });
  }

  // What a stopped step was waiting on: walk its inputs — the server's list,
  // else the drawn edges — through any other stopped steps to the one that
  // failed. A chain of three stopped steps all name the same failure.
  let stoppedBy: string | undefined;
  if (node.status === 'stopped') {
    const upstreamOf = (id: string): string[] => {
      const listed = (id === node.id ? authorized : input.detailOf?.(id))?.inputs?.map((link) => link.nodeId);
      return listed ?? edges
        .map((edge) => (reversed.has(edge.id) ? [edge.toId, edge.fromId] : [edge.fromId, edge.toId]))
        .filter(([, to]) => to === id)
        .map(([from]) => from);
    };
    // Everything upstream, through failed and stopped nodes alike, so the
    // failures can be told apart: a loop's own run is an input of every step
    // AND failed, but only because one of its steps did. The failure to name
    // is the one no other failure depends on — the most downstream one.
    const closure = (from: string): Set<string> => {
      const seen = new Set<string>();
      const queue = upstreamOf(from);
      while (queue.length > 0 && seen.size < 64) {
        const id = queue.shift()!;
        if (seen.has(id) || id === node.id) continue;
        seen.add(id);
        const status = nodesById.get(id)?.status;
        if (status === 'error' || status === 'stopped') queue.push(...upstreamOf(id));
      }
      return seen;
    };
    const failures = [...closure(node.id)].filter((id) => nodesById.get(id)?.status === 'error');
    const causes = failures.filter((id) => !failures.some((other) => other !== id && closure(other).has(id)));
    const cause = causes[0] ?? failures[0];
    if (cause) stoppedBy = nodesById.get(cause)?.title;
  }

  // A conversation opens through the same exchange: the server answers with
  // the route, or refuses.
  if (node.kind === 'conversation' && input.onOpenNode && node.capabilities.includes('join-conversation')) {
    const openConversation = input.onOpenNode;
    const target = node.id;
    actions.push({ id: 'open-conversation', label: 'Open conversation', onSelect: () => openConversation(target) });
  }

  const isProcess = isRunNode(node) || node.kind === 'terminal';
  // For the subtitle only when it adds a name: a step with no agent line is
  // named by its own title, and "Save the new revision · Save the new
  // revision · Shared with you" said it twice under a header that said it.
  const agentName = isRunNode(node)
    ? (workActivityAgentName(node, authorized) === node.title ? undefined : workActivityAgentName(node, authorized))
    : undefined;
  /**
   * The transcript this pane can show.
   *
   * A meeting's own detail carries none — the transcript is a separate node it
   * feeds — but the meeting pane is where a reader looks for it, so it
   * surfaces the transcript of the node downstream of it. The transcript
   * node's own pane still shows it too; both are the same authorized rows.
   */
  const transcriptDetail = authorized?.transcript
    ?? neighbours('downstream')
      .filter((candidate) => candidate.kind === 'transcript')
      .map((candidate) => input.detailOf?.(candidate.id)?.transcript)
      .find((candidate) => !!candidate);
  const isTranscript = !!transcriptDetail;
  const transcriptNode = authorized?.transcript
    ? node
    : neighbours('downstream').find((candidate) => candidate.kind === 'transcript');
  const transcriptNodeId = transcriptNode?.id ?? node.id;

  // The recording this transcript came from, opened in the Recordings tab.
  // The destination is not built here: the authorized exchange answers with
  // the route, so a viewer who may read the transcript but not the recording
  // is refused by the server rather than by a guess in the UI.
  if (isTranscript && input.onOpenNode && transcriptNode?.capabilities.includes('view-transcript')) {
    const openRecording = input.onOpenNode;
    const recordingTarget = transcriptNode.id;
    actions.push({
      id: 'open-recording',
      label: 'Open in Recordings',
      onSelect: () => openRecording(recordingTarget),
    });
    // Ask lands in the same place, with the question already written and the
    // answer addressed back to the conversation this pane was opened beside.
    if (input.onAskTranscript) {
      const ask = input.onAskTranscript;
      const question = draftTranscriptQuestion(transcriptDetail);
      // Not plain "Ask": this pane already has an Ask TAB, which answers in
      // place. This one leaves for the recording, and the label has to say so
      // or the two are indistinguishable in the same sticky row.
      actions.push({
        id: 'ask-transcript',
        label: 'Ask in the recording',
        onSelect: () => ask(recordingTarget, question),
      });
    }
  }

  // A badge is an authorized state WORD the source chose — "Ready", "Tests
  // running". Deriving one from `status` put a grey "Ready" on every meeting,
  // document and task in the graph, which says nothing and crowds the card.
  //
  // One narrow exception: a meeting the `meeting-scheduled` lifecycle
  // projected but that has not started has status `idle` and no
  // `startedAt` — the room exists and is waiting for its attendees. That is
  // a fact the client already knows from the shape of the node, not a guess
  // about server-side progress, so it gets the honest word "Scheduled"
  // rather than sitting blank next to every other meeting card.
  const badge = authorized?.badge
    ?? (node.kind === 'meeting' && node.status === 'idle' && !node.startedAt ? 'Scheduled' : undefined);

  // Footers name what a thing IS and who can see it, and only two kinds have
  // one: an artifact ("First draft · 09:27 / Shared") and a live session
  // ("Cloud session · 09:15 / Shared"). Every other card ended up carrying an
  // "Updated 16:47 · Shared" line that the design does not have and that told
  // the reader nothing they had asked for.
  const sessionStarted = timeOfDay(node.startedAt, timezone);
  const sharing = sharingClause(node, input.ownedByViewer);
  const footer = authorized?.footer
    ?? (node.kind === 'terminal' && sessionStarted
      ? { label: `Cloud session · ${sessionStarted}`, ...(sharing ? { note: sharing } : {}) }
      : undefined);

  return {
    ...(lines.length > 0 ? { lines } : {}),
    ...(badge ? { badge } : {}),
    // Why a waiting run waits (NFR #126); the card turns it into its chip.
    ...(authorized?.pause ? { pause: authorized.pause } : {}),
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
    banner: workActivityBanner(node, input.artifact, timezone, authorized, stoppedBy, input.ownedByViewer),
    // A run is named by its agent; everything else by what kind of thing it is.
    subtitle: [
      agentName ?? workActivityKindLabel(node, input.artifact?.mediaKind),
      // "Titled “Audit E2E”": the deck's own heading, which the server sends
      // only when it differs from the document title (NFR #93).
      deckHeadingSubtitle(node.title, authorized?.artifact?.heading),
      // The banner says "waiting"; the subtitle must not say "Running".
      isProcess && isLive(node) ? (node.status === 'waiting' ? workPauseLabel(node.status, authorized?.pause) ?? 'Waiting' : 'Running')
        : node.status === 'error' ? 'Failed'
          : node.status === 'stopped' ? 'Stopped'
            : sharingClause(node, input.ownedByViewer),
    ].filter((part): part is string => !!part).join(' · '),
    ...(Object.keys(sections).length > 0 ? { sections } : {}),
    ...(actions.length > 0 ? { actions } : {}),
    ...(isTranscript || authorized?.transcript
      ? {
        transcript: {
          // Verbatim from the server, which already filtered them for this
          // viewer. Nothing is composed here; an absent set stays empty rather
          // than being filled with plausible-looking lines.
          segments: (transcriptDetail?.segments ?? []).map((segment) => ({
            id: segment.id,
            at: timeOfDay(segment.at, timezone) ?? segment.at,
            speaker: segment.speaker,
            text: segment.text,
            anchorId: segment.id,
          })),
          // Live only when the viewer holds the capability AND the host has a
          // query to call. Either missing and it refuses rather than producing
          // an answer with no grounding behind it.
          ask: transcriptDetail?.askEnabled && input.askTranscript
            ? {
              enabled: true,
              placeholder: 'Anything for me?',
              // Asked of the node that HAS the transcript, which on a meeting
              // pane is the transcript one card downstream.
              onAsk: (question: string) => input.askTranscript!(transcriptNodeId, question),
            }
            : UNAVAILABLE_ASK,
        },
        ...(transcriptDetail?.askEnabled && input.askTranscript
          ? {}
          : { note: 'This pane shows the shared work context. Asking this transcript needs a capability this viewer does not hold.' }),
      }
      : {}),
    // Said only to a reader who CANNOT look: telling someone who holds the
    // capability that output "depends on a capability" is noise.
    ...(node.kind === 'terminal' && !node.capabilities.includes('observe-terminal')
      ? { note: 'This pane shows the session’s work context. Terminal output needs an observation capability this viewer does not hold.' }
      : {}),
  };
}
