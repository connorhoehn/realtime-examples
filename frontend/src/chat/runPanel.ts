// frontend/src/chat/runPanel.ts
//
// A pipeline run beside the chat: where the `run` side panel gets its data,
// and how a run is addressed as a URL.
//
// The panel is the library's (`createRunPanelRenderer` — a condensed,
// read-only run); what the app owns is the LOAD: one GET for the run
// snapshot, one for the pipeline definition, folded into `RunPanelData`
// through realtime-modules' snapshot readers so the steps, the ops, the
// document and the status are the same ones the card in the thread shows.
//
// The panel id is `<pipelineId>:<runId>` — the shape the app already uses
// for `graph` panels — so `?panel=run:call-transcription:run-9` is a link to
// a run, in a conversation when it knows one and beside the Activity feed
// when it does not.

import {
  DEFAULT_PIPELINE_STEP_LABELS,
  DEFAULT_STEP_LABELS,
  detailsFromSnapshot,
  statusFromSnapshot,
  type PipelineRunSnapshot,
  type StepLabelTables,
} from '@connorhoehn/realtime-modules/client/pipelines';
import { channelForLobby } from '@connorhoehn/realtime-modules/call';
import { agentRunResultFromMetadata, sidePanelToSearch, type ChatSidePanelRef } from '@connorhoehn/ui-components/social';
import * as social from '@connorhoehn/ui-components/social';
import type { AgentRunStep } from '@connorhoehn/ui-components/social';
import { APP_PIPELINE_STEP_LABELS } from '../hooks/useAgentRunStatus';

// TODO(uic ≥ 2.239): import `RunPanelData`, `CreateRunPanelRendererOptions`,
// `createRunPanelRenderer`, `parseRunPanelId` and `runPanelId` from
// `@connorhoehn/ui-components/social` once the installed build exports them
// (2.238.0 does not). Until the repin these are the library's shapes, spelled
// here, and the factory is read off the module at runtime.
export interface RunPanelData {
  pipelineId: string;
  runId: string;
  pipelineName?: string;
  command?: string;
  instruction?: string;
  status: 'received' | 'running' | 'awaiting_approval' | 'completed' | 'rejected' | 'failed';
  startedAt?: string;
  completedAt?: string;
  error?: string;
  steps: AgentRunStep[];
  ops?: social.AgentRunOp[];
  document?: { id: string; title?: string; snippet?: string };
  result?: social.AgentRunResult;
  channel?: string;
  messageId?: string;
}

export interface CreateRunPanelRendererOptions {
  load: (panel: ChatSidePanelRef) => Promise<RunPanelData>;
  onOpenFull: (panel: ChatSidePanelRef, data: RunPanelData) => void;
  onOpenChat?: (panel: ChatSidePanelRef, data: RunPanelData) => void;
  onOpenDocument?: (documentId: string) => void;
  onOpenResult?: (result: social.AgentRunResult) => void;
  refreshMs?: number;
  'data-testid'?: string;
}

type CreateRunPanelRenderer = (options: CreateRunPanelRendererOptions) => social.ChatSidePanelRenderer;

/** The library's factory when the installed build has it; null before the repin. */
export function libraryRunPanelRenderer(): CreateRunPanelRenderer | null {
  const fn = (social as unknown as { createRunPanelRenderer?: CreateRunPanelRenderer }).createRunPanelRenderer;
  return typeof fn === 'function' ? fn : null;
}

/** `<pipelineId>:<runId>` — the panel id for a run. */
export function runPanelId(pipelineId: string, runId: string): string {
  return `${pipelineId}:${runId}`;
}

/** The two halves of a run panel id, split at the first `:`; null when either half is missing. */
export function parseRunPanelId(id: string): { pipelineId: string; runId: string } | null {
  const at = id.indexOf(':');
  if (at <= 0 || at === id.length - 1) return null;
  return { pipelineId: id.slice(0, at), runId: id.slice(at + 1) };
}

/** The full pipeline page for a run. */
export function runPagePath(pipelineId: string, runId: string): string {
  return `/pipelines/${encodeURIComponent(pipelineId)}/runs/${encodeURIComponent(runId)}`;
}

/** The run's card, as a side-panel ref. */
export function runPanelRef(pipelineId: string, runId: string): ChatSidePanelRef {
  return { kind: 'run', id: runPanelId(pipelineId, runId) };
}

/**
 * Where a run opens from a link: the conversation it was posted in with the
 * run beside it (and `jump=<messageId>` to land on its card), or — when the
 * conversation is not known — the chat page with no conversation, which
 * shows the Activity feed with the run beside it.
 */
export function runPanelHref(
  pipelineId: string,
  runId: string,
  opts: { channel?: string; messageId?: string; conversationPath?: (channel: string) => string } = {},
): string {
  const search = sidePanelToSearch(runPanelRef(pipelineId, runId));
  if (opts.messageId) search.set('jump', opts.messageId);
  const base = opts.channel && opts.conversationPath ? opts.conversationPath(opts.channel) : '/social/chat';
  return `${base}?${readableSearch(search)}`;
}

/** A query string a person can read: `panel=run:p:r`, not `panel=run%3Ap%3Ar` — `:` is legal there. */
export function readableSearch(search: URLSearchParams): string {
  return search.toString().replace(/%3A/gi, ':');
}

// ---------------------------------------------------------------------------
// Snapshot → RunPanelData
// ---------------------------------------------------------------------------

/** What `GET /api/pipelines/:pipelineId` answers with — only the fields the panel reads. */
export interface RunPanelDefinition {
  id?: string;
  name?: string;
  nodes?: Array<{ id: string; data?: { label?: string } }>;
}

function str(v: unknown): string | undefined {
  return typeof v === 'string' && v ? v : undefined;
}

function obj(v: unknown): Record<string, unknown> | undefined {
  return v && typeof v === 'object' ? (v as Record<string, unknown>) : undefined;
}

/** The trigger's payload wherever the snapshot carries it: `trigger`, `trigger.payload`, `context`, `context.trigger`, the trigger step's output. */
function triggerSources(snap: PipelineRunSnapshot): Record<string, unknown>[] {
  const out: Record<string, unknown>[] = [];
  const trigger = obj(snap.trigger);
  if (trigger) {
    out.push(trigger);
    const payload = obj(trigger.payload);
    if (payload) out.push(payload);
  }
  const context = obj(snap.context);
  if (context) {
    out.push(context);
    const inner = obj(context.trigger);
    if (inner) out.push(inner);
  }
  const steps = snap.steps;
  const triggerStep = Array.isArray(steps)
    ? steps.find((s) => (s.stepId ?? s.nodeId) === 'trigger')
    : obj(steps)?.trigger as { output?: unknown } | undefined;
  const output = obj(triggerStep?.output);
  if (output) out.push(output);
  return out;
}

function firstFrom(sources: Record<string, unknown>[], key: string): string | undefined {
  for (const s of sources) {
    const v = str(s[key]);
    if (v) return v;
  }
  return undefined;
}

/**
 * The conversation a run's card was posted in: the trigger's `chatChannel`
 * when the command carried one, else its call lobby mapped the way the
 * server maps it (`room:x` → `room:x`, `dm:`/`dmg:` → `chat:<lobby>`).
 */
export function channelFromRunSnapshot(snap: PipelineRunSnapshot): string | undefined {
  const sources = triggerSources(snap);
  return firstFrom(sources, 'chatChannel') ?? channelForLobby(firstFrom(sources, 'lobbyName')) ?? undefined;
}

/**
 * The step-label tables the panel reads: the library's defaults under the
 * app's per-pipeline narration, with the definition's own node labels
 * standing in for steps neither table knows — so an unknown pipeline's
 * steps read as the pipeline names them rather than as raw ids.
 */
export function runPanelStepTables(pipelineId: string, definition?: RunPanelDefinition): StepLabelTables {
  const narrated = (id: string) =>
    id in (APP_PIPELINE_STEP_LABELS[pipelineId] ?? {}) || id in (DEFAULT_PIPELINE_STEP_LABELS[pipelineId] ?? {}) || id in DEFAULT_STEP_LABELS;
  const fromDefinition: Record<string, string> = {};
  for (const n of definition?.nodes ?? []) {
    const label = str(n.data?.label);
    if (n.id && label && !narrated(n.id)) fromDefinition[n.id] = label;
  }
  return {
    pipelineStepLabels: {
      ...APP_PIPELINE_STEP_LABELS,
      [pipelineId]: { ...(DEFAULT_PIPELINE_STEP_LABELS[pipelineId] ?? {}), ...fromDefinition, ...(APP_PIPELINE_STEP_LABELS[pipelineId] ?? {}) },
    },
  };
}

/** The panel's data from the run snapshot and the pipeline definition. */
export function runPanelDataFromSnapshot(
  pipelineId: string,
  runId: string,
  snap: PipelineRunSnapshot,
  definition?: RunPanelDefinition,
  command?: string,
): RunPanelData {
  const tables = runPanelStepTables(pipelineId, definition);
  const status = statusFromSnapshot(snap, undefined, pipelineId, tables);
  const details = detailsFromSnapshot(snap, undefined, pipelineId, tables) ?? {};
  const sources = triggerSources(snap);
  const result = status?.result !== undefined ? agentRunResultFromMetadata(status.result) : null;
  const phase = status?.phase ?? 'received';
  const error = details.error ?? (phase === 'failed' ? status?.detail : undefined);
  return {
    pipelineId,
    runId,
    ...(definition?.name ? { pipelineName: definition.name } : {}),
    ...(command ? { command } : {}),
    ...(firstFrom(sources, 'instruction') ? { instruction: firstFrom(sources, 'instruction') } : {}),
    status: phase,
    ...(details.startedAt ? { startedAt: details.startedAt } : {}),
    ...(details.completedAt ? { completedAt: details.completedAt } : {}),
    ...(error ? { error } : {}),
    steps: details.steps ?? [],
    ...(details.ops ? { ops: details.ops } : {}),
    ...(details.document ? { document: details.document } : {}),
    ...(result ? { result } : {}),
    ...(channelFromRunSnapshot(snap) ? { channel: channelFromRunSnapshot(snap) } : {}),
  };
}

// ---------------------------------------------------------------------------
// The loader
// ---------------------------------------------------------------------------

export function runSnapshotUrl(apiBaseUrl: string, pipelineId: string, runId: string): string {
  return `${apiBaseUrl}/api/pipelines/${encodeURIComponent(pipelineId)}/runs/${encodeURIComponent(runId)}`;
}

export function pipelineDefinitionUrl(apiBaseUrl: string, pipelineId: string): string {
  return `${apiBaseUrl}/api/pipelines/${encodeURIComponent(pipelineId)}`;
}

export interface LoadRunPanelOptions {
  apiBaseUrl: string;
  idToken: string | null;
  /** The chat command that starts a pipeline ("/doc"), when the server lists one. */
  commandFor?: (pipelineId: string) => string | undefined;
}

/**
 * The run panel's loader: the snapshot (required — a 404 is the panel's
 * error) and the definition (best effort — a pipeline whose definition
 * cannot be read still shows its run, under its id). Definitions are cached
 * per loader; the snapshot is re-read on every call, which is what the
 * panel's live refresh relies on.
 */
export function loadRunPanel({ apiBaseUrl, idToken, commandFor }: LoadRunPanelOptions): (panel: ChatSidePanelRef) => Promise<RunPanelData> {
  const headers: Record<string, string> = idToken ? { Authorization: `Bearer ${idToken}` } : {};
  const definitions = new Map<string, Promise<RunPanelDefinition | undefined>>();
  const definitionFor = (pipelineId: string) => {
    let p = definitions.get(pipelineId);
    if (!p) {
      p = fetch(pipelineDefinitionUrl(apiBaseUrl, pipelineId), { headers })
        .then(async (res) => (res.ok ? ((await res.json()) as RunPanelDefinition) : undefined))
        .catch(() => undefined);
      definitions.set(pipelineId, p);
    }
    return p;
  };
  return async (panel) => {
    const ref = parseRunPanelId(panel.id);
    if (!ref) throw new Error(`Not a run: "${panel.id}" (expected <pipelineId>:<runId>)`);
    const [snapRes, definition] = await Promise.all([
      fetch(runSnapshotUrl(apiBaseUrl, ref.pipelineId, ref.runId), { headers }),
      definitionFor(ref.pipelineId),
    ]);
    if (!snapRes.ok) throw new Error(snapRes.status === 404 ? 'This run no longer exists' : `Could not load this run (${snapRes.status})`);
    const snap = (await snapRes.json()) as PipelineRunSnapshot;
    return runPanelDataFromSnapshot(ref.pipelineId, ref.runId, snap, definition, commandFor?.(ref.pipelineId));
  };
}

export default loadRunPanel;
