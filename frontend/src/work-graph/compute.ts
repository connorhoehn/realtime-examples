// frontend/src/work-graph/compute.ts
//
// A work-graph node that IS an agent-loop run, as the compute pane needs it.
//
// ## Where the run id comes from
//
// A viewer's node id is opaque — `wg_node_<sha256>` — and deliberately so: it
// carries no source identifier, which is what stops a reader deriving one
// resource's address from another's. So the host cannot look at a node and
// know which run it is.
//
// The authorized answer is the action exchange the canvas already uses. A
// pipeline node the viewer holds `view-run` on resolves to
// `/pipelines/<pipelineId>/runs/<runId>`, and THAT is where the run id is read
// from. Nothing is guessed, and a viewer who does not hold the capability gets
// no run id and no pane body — which is the correct outcome, not a degraded
// one.
//
// ## What the pane may say
//
// Every field below is copied from `GET /api/agent-loops/:runId` and its tail.
// Where the loop reports nothing — no cost, no work item, no workspace — the
// field is OMITTED rather than filled with a zero or a placeholder: the pane
// renders "not recorded" honestly, and a `$0.0000` on a run that simply never
// reported a cost would be a lie the reader cannot tell apart from a cheap run.

import type {
  WorkComputeArtifact,
  WorkComputeDetail,
  WorkComputeEvent,
  WorkComputeStatus,
  WorkComputeStep,
  WorkComputeTerminalLine,
} from '@connorhoehn/ui-components/graph';
import type { AgentLoopView } from '../hooks/useAgentLoop';
import type { ViewerWorkNode } from './contracts';

export type {
  WorkComputeArtifact,
  WorkComputeDetail,
  WorkComputeEvent,
  WorkComputeStatus,
  WorkComputeStep,
  WorkComputeTerminalLine,
};

/** Node kinds a compute session can be behind. Anything else is never probed. */
const COMPUTE_KINDS: ReadonlySet<ViewerWorkNode['kind']> = new Set(['run', 'agent', 'terminal']);

/**
 * Whether this node could be an agent-loop run for THIS viewer.
 *
 * Both halves matter. The kind says the node is a process; `view-run` says the
 * server already decided this viewer may read it. Probing without the second
 * would be the client asking a question it has been told the answer to.
 */
export function isComputeNode(node: ViewerWorkNode | undefined): boolean {
  return !!node && COMPUTE_KINDS.has(node.kind) && node.capabilities.includes('view-run');
}

/**
 * The run id inside an authorized run route.
 *
 * The path is the server's own, already validated as root-relative by
 * `parseWorkGraphActionResponse`. This only reads it; a path in any other
 * shape yields null rather than a best guess at which segment is the run.
 */
export function agentLoopRunIdFromPath(path: string): string | null {
  return agentLoopRouteFromPath(path)?.runId ?? null;
}

/**
 * The pipeline id inside that same authorized route, mirroring platform-api's
 * `src/chat/agentLoopPlanner.ts::CHAT_AGENT_LOOP_PIPELINE_ID`.
 *
 * A pipeline run node's `view-run` exchange always resolves to
 * `/pipelines/<pipelineId>/runs/<runId>` — `DynamoSourceActionAdapter`
 * (platform-api `src/work-graph/runtime.ts`) reads the run's own row and
 * refuses the exchange when it has no `pipelineId`, so this is the run's real
 * pipeline, not a guess from the node's title or kind.
 */
export const CHAT_AGENT_LOOP_PIPELINE_ID = 'chat-agent-loop';

/**
 * Whether the authorized run route names an agent-loop run — the only kind
 * `GET /api/agent-loops/:runId` has anything to say about. A seeded pipeline
 * run (for example the "Generate presentation" run) resolves to a route just
 * as authoritatively, with a different pipeline id, and must render its
 * ordinary run pane instead of a 404 against the agent-loops API.
 */
export function isAgentLoopRoute(path: string): boolean {
  return agentLoopRouteFromPath(path)?.pipelineId === CHAT_AGENT_LOOP_PIPELINE_ID;
}

function agentLoopRouteFromPath(path: string): { pipelineId: string; runId: string } | null {
  const match = /^\/pipelines\/([^/]+)\/runs\/([^/?#]+)$/.exec(path);
  if (!match) return null;
  try {
    const pipelineId = decodeURIComponent(match[1]);
    const runId = decodeURIComponent(match[2]);
    return pipelineId.length > 0 && runId.length > 0 ? { pipelineId, runId } : null;
  } catch {
    return null;
  }
}

/** The run page the `↗` opens — the same route the exchange handed back. */
export function agentLoopRunPath(view: AgentLoopView): string {
  return `/pipelines/${encodeURIComponent(view.pipelineId)}/runs/${encodeURIComponent(view.runId)}`;
}

/** `'agentcore-microvm'` once a devbox session exists; `'local'` until then. */
export function computeRuntimeOf(view: AgentLoopView): WorkComputeDetail['runtime'] {
  return view.lab.sessionId ? 'agentcore-microvm' : 'local';
}

/**
 * The task this session is doing, in the run's own words.
 *
 * The running step's title, else the first step the plan produced, else the
 * box's name. The summary route carries no free-text instruction, so nothing
 * here is composed — each candidate is a title the planner actually wrote.
 */
export function computeTaskTitle(view: AgentLoopView): string {
  const running = view.steps.find((step) => step.status === 'running' || step.status === 'in_progress');
  return running?.title ?? view.steps[0]?.title ?? view.plan.steps[0]?.title ?? view.label ?? view.runId;
}

/** Which tail frames are which glyph. A frame with no glyph is plain text. */
const EVENT_GLYPH: Record<WorkComputeEvent['kind'], WorkComputeTerminalLine['glyph']> = {
  command: 'prompt',
  tool: 'step',
  iteration: 'step',
  status: 'step',
  result: 'done',
  text: 'text',
  error: 'text',
};

/** How many tail lines the pre-shell digest shows. */
export const TERMINAL_PREVIEW_LINES = 8;

/**
 * The dark digest block above the Shell button.
 *
 * It opens with the session's own prompt line — `$ <task>` — and then the last
 * few frames off the tail. It is a DIGEST, not a terminal: one line per frame,
 * first line only, so a tool result that printed forty lines does not push the
 * rest of the session out of the block.
 */
export function computeTerminalPreview(
  view: AgentLoopView,
  events: readonly WorkComputeEvent[],
  running: boolean,
): WorkComputeDetail['terminalPreview'] {
  const lines: WorkComputeTerminalLine[] = [{ glyph: 'prompt', text: computeTaskTitle(view) }];
  for (const event of events.slice(-TERMINAL_PREVIEW_LINES)) {
    const text = event.text.split('\n')[0]!.trim();
    if (!text) continue;
    lines.push({ glyph: EVENT_GLYPH[event.kind] ?? 'text', text });
  }
  // A session with no frames yet still shows what it was asked, plus the plan
  // steps that have not started — `○` against each, which is the truth.
  if (lines.length === 1) {
    for (const step of view.steps.slice(0, TERMINAL_PREVIEW_LINES)) {
      lines.push({ glyph: step.status === 'pending' ? 'pending' : 'step', text: step.title });
    }
  }
  return { lines, running };
}

/** Working states, for the backdrop and the blinking cursor. */
export function isComputeWorking(status: WorkComputeStatus): boolean {
  return status === 'planning' || status === 'starting' || status === 'running';
}

export interface ComputeDetailInput {
  view: AgentLoopView;
  status: WorkComputeStatus;
  steps: readonly WorkComputeStep[];
  events: readonly WorkComputeEvent[];
  /** The person whose activity this graph is — the run's requester. */
  owner: { id: string; name: string; avatarUrl?: string };
  /** True when the reader is not that person. */
  shared: boolean;
  /** Already formatted in the host's timezone by the caller. */
  startedAtLabel?: string;
  notice?: string;
  shellUrl?: string;
  onOpenShell?: () => void;
  onOpenInNew?: () => void;
  onOpenLab?: () => void;
  onDownload?: (fileId: string, name: string) => void;
}

/**
 * The whole session, assembled. Pure: every argument is already resolved and
 * authorized, and nothing here fetches, polls or formats a clock.
 */
export function buildWorkComputeDetail(input: ComputeDetailInput): WorkComputeDetail {
  const { view } = input;
  const artifacts: WorkComputeArtifact[] = (view.artifacts ?? []).map((file) => ({
    id: file.id,
    name: file.name,
    ...(file.sizeBytes !== undefined ? { sizeBytes: file.sizeBytes } : {}),
    ...(file.updatedAt ? { updatedAt: file.updatedAt } : {}),
    ...(input.onDownload
      ? { onDownload: () => input.onDownload!(file.id, file.name) }
      : {}),
  }));

  return {
    label: view.label ?? view.runId,
    runtime: computeRuntimeOf(view),
    ...(view.project ? { project: view.project } : {}),
    status: input.status,
    owner: input.owner,
    shared: input.shared,
    task: {
      title: computeTaskTitle(view),
      ...(input.startedAtLabel ? { startedAt: input.startedAtLabel } : {}),
      ...(view.elapsedMs !== undefined ? { elapsedMs: view.elapsedMs } : {}),
      environment: view.environment ?? 'local:agent',
    },
    metrics: {
      model: view.model,
      // Omitted, never zeroed: a run that recorded no cost did not cost $0.
      ...(view.costUsd !== undefined ? { costUsd: view.costUsd } : {}),
      contextTokens: view.contextTokens,
      ...(view.contextBudgetTokens ? { contextBudgetTokens: view.contextBudgetTokens } : {}),
    },
    terminalPreview: computeTerminalPreview(view, input.events, isComputeWorking(input.status)),
    progress: [...input.steps],
    artifacts,
    ...(view.workItem
      ? {
        workItem: {
          key: view.workItem.key,
          status: view.workItem.status,
          title: view.workItem.title,
          tags: view.workItem.tags,
        },
      }
      : {}),
    events: [...input.events],
    ...(view.lab.sessionId
      ? {
        shell: {
          sessionId: view.lab.sessionId,
          ...(input.shellUrl ? { shellUrl: input.shellUrl } : {}),
        },
      }
      : {}),
    ...(input.notice ? { notice: input.notice } : {}),
    ...(input.onOpenShell && view.lab.sessionId ? { onOpenShell: input.onOpenShell } : {}),
    ...(input.onOpenInNew ? { onOpenInNew: input.onOpenInNew } : {}),
    ...(input.onOpenLab ? { onOpenLab: input.onOpenLab } : {}),
  };
}
