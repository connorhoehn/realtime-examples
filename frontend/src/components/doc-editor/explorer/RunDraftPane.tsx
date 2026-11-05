// frontend/src/components/doc-editor/explorer/RunDraftPane.tsx
//
// Pane 4 of the Documents view (PLAN §1.6, WS-F): the document's run draft,
// from "No draft" through a live run with Stop. The library `RunDraftPanel`
// draws it; everything it says comes from the platform:
//
//   draft       `useRunDraft` — `document-run-drafts` rows, live from the
//               id-only `doc:run_draft_updated` signal. Save is an idempotent
//               PUT keyed by the draft id; Dispatch is the draft's own
//               dispatch route (idempotent under `run-draft:<draftId>`), and
//               concurrent presses share one request.
//   workflows   `usePipelineCatalog` — the published pipelines, as `/workflow`
//               lists them.
//   estimate    `useRunEstimate` — min–max over the pipeline's own completed
//               runs. No runs → "No prior runs"; runs with no recorded token
//               use → "Cost not recorded". Never a number the runs did not
//               produce (PLAN §4 risk 2).
//   access      `GET /api/documents/:id/lifecycle/write-policy` (lifecycle lock ∧ grant),
//               with the lifecycle's real Reopen when an approval locked it.
//               The dispatch route's own 403 is still shown verbatim (risk 7).
//   live run    `usePipelineRunStatus` for the dispatched run id (the
//               `pipeline:run:<runId>` frames), Stop through the run-control
//               cancel route that forwards to whichever replica holds the run.
//
// Model and budget (platform-api 740d942 / 56ce600): a draft's `model` and
// `contextBudgetTokens` become the run's `runOverrides`, which every AGENT
// step honours (the budget only ever lowers a step's own cap). So:
//   - With agent steps, the Model select is live: "Set by the pipeline" sends
//     no override, Haiku/Sonnet/Opus send one, and the estimate is repriced
//     at the chosen model.
//   - Without agent steps nothing would read an override: the select stays
//     disabled with that reason, as does the budget.
//
// The explorer mounts this through `useRunDraftPanel` (one entry in the side
// column's `panels`); the composer's Prepare run opens it with
// `aside.open(RUN_DRAFT_PANEL_ID)`.

import { useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore, type ReactNode } from 'react';
import { useNavigate } from 'react-router';
import {
  AgentTaskCard,
  RunDraftPanel,
  type AccessNoticeProps,
  type ContextColumnPanel,
  type RunDraftStatus,
  type RunEstimate as PanelEstimate,
  type RunDraftSourceItem,
} from '@connorhoehn/ui-components/shared';
import {
  Banner,
  Button,
  Chip,
  FileKindMark,
  FormField,
  Inline,
  Stack,
  Textarea,
  type AgentTaskStatus,
  type SelectOption,
} from '@connorhoehn/ui-components/shared';
import { KIND_MARK } from '@connorhoehn/ui-components/pipelines';
import {
  useRunDraft,
  useRunEstimate,
  type RunDraft,
  type RunDraftPhase,
  type RunEstimate,
  type UseRunDraftResult,
  useLinkedDocumentWork,
} from '@connorhoehn/realtime-modules/client/documents';
import {
  usePipelineCatalog,
  usePipelineRunStatus,
  type PipelineRunStatus,
  type PipelineRunTransport,
} from '@connorhoehn/realtime-modules/client/pipelines';
import { useWebSocketContextOptional } from '../../../contexts/WebSocketContext';
import { APP_PIPELINE_STEP_LABELS } from '../../../hooks/useAgentRunStatus';
import { useDocumentLifecycle } from '../../../hooks/useDocumentLifecycle';
import { useModelUnavailable } from '../../../hooks/useApiHealth';
import { PLATFORM_API_URL } from '../../../utils/platformApi';
import { useCarryDevIdentity } from '../../../utils/devIdentityLink';
import { runPagePath } from '../../../chat/runPanel';
import { runDraftEntry } from './workbenchEntries';
import { RESTRICTED_LINK_TITLE, linkKindOf } from '../brief/useBriefSections';

export const RUN_DRAFT_PANEL_ID = 'run-draft';

// ---------------------------------------------------------------------------
// Which document has a live draft run — so the workbench shows ONE task card.
// ---------------------------------------------------------------------------

const liveRuns = new Map<string, string>();
const liveListeners = new Set<() => void>();

function setRunDraftLive(documentId: string, runId: string | null): void {
  if ((liveRuns.get(documentId) ?? null) === runId) return;
  if (runId) liveRuns.set(documentId, runId);
  else liveRuns.delete(documentId);
  for (const fn of liveListeners) fn();
}

function subscribeLive(fn: () => void): () => void {
  liveListeners.add(fn);
  return () => { liveListeners.delete(fn); };
}

/** The run id of this document's live draft run, while the Run draft pane shows it; else null. */
export function useRunDraftLiveRun(documentId: string | null | undefined): string | null {
  return useSyncExternalStore(subscribeLive, () => (documentId ? liveRuns.get(documentId) ?? null : null), () => null);
}

// ---------------------------------------------------------------------------
// Pure mappings (exported for tests)
// ---------------------------------------------------------------------------

/** Run phases that are still going. */
const LIVE_PHASES = new Set<PipelineRunStatus['phase']>(['received', 'running', 'awaiting_approval']);

/** The priced aliases (platform-api `llm-pricing.ts` families). */
export const PRICED_MODELS = ['haiku', 'sonnet', 'opus'] as const;
export type PricedModel = (typeof PRICED_MODELS)[number];
const MODEL_LABEL: Record<PricedModel, string> = { haiku: 'Haiku', sonnet: 'Sonnet', opus: 'Opus' };

/**
 * USD per million INPUT tokens, per family — platform-api `llm-pricing.ts`
 * (`claude-3-*` rows via FAMILY_PRICING), which that file flags as unverified
 * list prices. The budget is a context (input) budget, so the input rate is
 * the one it spends. Only feeds the "≈ $x" line under the token budget.
 */
export const INPUT_USD_PER_MTOK: Record<PricedModel, number> = { haiku: 0.25, sonnet: 3, opus: 15 };

function asPriced(model: string | undefined): PricedModel | undefined {
  const m = model?.toLowerCase();
  return PRICED_MODELS.find((p) => m?.includes(p));
}

interface DefinitionNode { data?: { type?: string; model?: string } }

/** What the pipeline's own steps say about model and budget. */
export function pipelineModelFacts(entry: Readonly<Record<string, unknown>> | undefined): { model?: PricedModel; agentSteps: number } {
  const raw = entry?.nodes;
  const nodes = Array.isArray(raw) ? (raw as DefinitionNode[]) : [];
  const models = new Set<PricedModel>();
  let agentSteps = 0;
  for (const n of nodes) {
    if (n.data?.type === 'agent') agentSteps += 1;
    const m = asPriced(n.data?.model);
    if (m) models.add(m);
  }
  return { ...(models.size === 1 ? { model: [...models][0]! } : {}), agentSteps };
}

/** The panel's estimate rows from the hook's read. */
export function estimateRows(
  est: { estimate: RunEstimate | null; loading: boolean; error?: string | undefined; noPriorRuns: boolean },
): { cost: PanelEstimate; duration: PanelEstimate; sampleSize: number } {
  if (est.loading && !est.estimate) return { cost: { kind: 'loading' }, duration: { kind: 'loading' }, sampleSize: 0 };
  if (est.error && !est.estimate) {
    const none: PanelEstimate = { kind: 'none', reason: 'Estimate unavailable' };
    return { cost: none, duration: none, sampleSize: 0 };
  }
  const e = est.estimate;
  if (!e) {
    const none: PanelEstimate = { kind: 'none', reason: 'No prior runs' };
    return { cost: none, duration: none, sampleSize: 0 };
  }
  return {
    cost: e.costUsd ? { kind: 'range', low: e.costUsd.low, high: e.costUsd.high, unit: 'usd' } : { kind: 'none', reason: 'Cost not recorded' },
    duration: e.durationMs ? { kind: 'range', low: e.durationMs.low, high: e.durationMs.high, unit: 'ms' } : { kind: 'none', reason: 'Duration not recorded' },
    sampleSize: e.basis.runs,
  };
}

/** A dispatched run as the card shows it. `cancelled` = the rollup or this tab saw it stopped. */
export function taskStatusOf(run: PipelineRunStatus | undefined, cancelled: boolean): AgentTaskStatus {
  if (cancelled) return 'stopped';
  if (!run || run.phase === 'received') return 'queued';
  if (run.phase === 'running') return 'running';
  if (run.phase === 'awaiting_approval') return 'awaiting';
  if (run.phase === 'completed') return 'done';
  return 'failed';
}

const PANEL_STATUS_OF_TASK: Record<AgentTaskStatus, RunDraftStatus> = {
  queued: 'running', running: 'running', paused: 'running', awaiting: 'running',
  done: 'completed', failed: 'failed', stopped: 'stopped',
};

/** The panel header's state. */
export function panelStatusOf(phase: RunDraftPhase, dirty: boolean, task: AgentTaskStatus | null): RunDraftStatus {
  if (phase === 'dispatched') return PANEL_STATUS_OF_TASK[task ?? 'queued'];
  if (phase === 'dispatching') return 'dispatching';
  if (phase === 'draft' || phase === 'unconfirmed') return dirty ? 'unsaved' : 'saved';
  return dirty ? 'unsaved' : 'no-draft';
}

interface DraftForm {
  pipelineId: string;
  instruction: string;
  budget: number | null;
  /** '' = no override; the steps' own models. */
  model: PricedModel | '';
  hints: string;
}

function formOf(draft: RunDraft | null): DraftForm {
  return {
    pipelineId: draft?.pipelineId ?? '',
    instruction: draft?.instruction ?? '',
    budget: draft?.contextBudgetTokens ?? null,
    model: asPriced(draft?.model) ?? '',
    hints: (draft?.hints ?? []).join('\n'),
  };
}

function hintsOf(text: string): string[] {
  return text.split('\n').map((h) => h.trim()).filter(Boolean);
}

function sameForm(a: DraftForm, b: DraftForm): boolean {
  return a.pipelineId === b.pipelineId && a.instruction.trim() === b.instruction.trim() && a.budget === b.budget && a.model === b.model
    && hintsOf(a.hints).join('\n') === hintsOf(b.hints).join('\n');
}

function relative(iso: string | undefined): string | null {
  const t = iso ? Date.parse(iso) : NaN;
  if (!Number.isFinite(t)) return null;
  const m = Math.floor((Date.now() - t) / 60_000);
  if (m < 1) return 'Started just now';
  if (m < 60) return `Started ${m}m ago`;
  const h = Math.floor(m / 60);
  return h < 24 ? `Started ${h}h ago` : `Started ${Math.floor(h / 24)}d ago`;
}

function useTransport(): PipelineRunTransport | null {
  const socket = useWebSocketContextOptional();
  // `null`, not `undefined`: undefined makes the library reach for its own
  // GatewaySocketProvider, which this app does not mount.
  return useMemo<PipelineRunTransport | null>(
    () => (socket ? { send: socket.sendMessage as PipelineRunTransport['send'], onMessage: socket.onMessage as PipelineRunTransport['onMessage'] } : null),
    [socket],
  );
}

/** `canWrite` from the write-policy route; `undefined` while unread or unreachable (the dispatch route decides). */
function useWritePolicy(documentId: string, idToken: string | null): boolean | undefined {
  const [canWrite, setCanWrite] = useState<boolean | undefined>(undefined);
  useEffect(() => {
    setCanWrite(undefined);
    if (!idToken) return;
    const ctl = new AbortController();
    fetch(`${PLATFORM_API_URL}/api/documents/${encodeURIComponent(documentId)}/lifecycle/write-policy`, {
      headers: { Authorization: `Bearer ${idToken}` },
      signal: ctl.signal,
    })
      .then((res) => (res.ok ? res.json() : null))
      .then((body: { canWrite?: unknown } | null) => { if (body && typeof body.canWrite === 'boolean') setCanWrite(body.canWrite); })
      .catch(() => { /* unknown: the dispatch route's own answer is shown */ });
    return () => ctl.abort();
  }, [documentId, idToken]);
  return canWrite;
}

// ---------------------------------------------------------------------------
// The pane
// ---------------------------------------------------------------------------

export interface RunDraftPaneProps {
  documentId: string;
  idToken: string | null;
  /** The draft, from `useRunDraftPanel` (the strip's badge reads the same instance). */
  run: UseRunDraftResult;
  /** The dispatched run's status, when there is one. */
  runStatus: PipelineRunStatus | undefined;
  /** Where the pane says the work is for ("For this document"). */
  targetLabel?: string;
  /** The documents the viewer's list holds — the titles the draft's sources are shown by. */
  documents?: ReadonlyArray<SourceDocument>;
  /** Opens a source document. */
  onOpenSource?: (documentId: string) => void;
}

/** What a source chip needs from a listed document. */
export interface SourceDocument { id: string; title?: string; type?: string }

/**
 * The draft's document sources as the viewer may see them: a readable one by
 * its title, and one they cannot read (refused behind their own token, or not
 * in their list) as a neutral "Restricted item" — the same rule the Brief's
 * linked items follow. Exported for tests.
 */
export function sourceItemsOf(
  sources: RunDraft['sources'],
  byId: ReadonlyMap<string, SourceDocument>,
  restricted: ReadonlySet<string>,
  onOpen?: (documentId: string) => void,
): RunDraftSourceItem[] {
  return (sources ?? []).filter((s) => s.kind === 'document').map((s) => {
    const doc = byId.get(s.id);
    if (!doc || restricted.has(s.id)) return { id: s.id, title: RESTRICTED_LINK_TITLE, restricted: true };
    return {
      id: s.id,
      title: doc.title || 'Untitled',
      mark: <FileKindMark kind={linkKindOf(doc)} size="sm" />,
      ...(onOpen ? { onOpen: () => onOpen(s.id) } : {}),
    };
  });
}

export function RunDraftPane({ documentId, idToken, run, runStatus, targetLabel = 'For this document', documents, onOpenSource }: RunDraftPaneProps) {
  const modelUnavailable = useModelUnavailable();
  const navigate = useNavigate();
  const withIdentity = useCarryDevIdentity();
  const transport = useTransport();
  const catalog = usePipelineCatalog({ apiBaseUrl: PLATFORM_API_URL, idToken, transport });
  const { draft, phase } = run;

  // The draft's sources, each read-checked behind the viewer's own token.
  const sourceIds = useMemo(() => (draft?.sources ?? []).filter((s) => s.kind === 'document').map((s) => s.id), [draft?.sources]);
  const { restricted } = useLinkedDocumentWork(sourceIds, { apiBaseUrl: PLATFORM_API_URL, idToken, transport });
  const byId = useMemo(() => new Map((documents ?? []).map((d) => [d.id, d])), [documents]);
  const sourceItems = useMemo(() => sourceItemsOf(draft?.sources, byId, restricted, onOpenSource), [draft?.sources, byId, restricted, onOpenSource]);

  // The form starts from the saved draft and follows it whenever a newer
  // revision arrives (this tab's save, or another editor's).
  const [form, setForm] = useState<DraftForm>(() => formOf(draft));
  const seen = useRef<string>(`${draft?.draftId ?? ''}:${draft?.revision ?? 0}`);
  useEffect(() => {
    const key = `${draft?.draftId ?? ''}:${draft?.revision ?? 0}`;
    if (key === seen.current) return;
    seen.current = key;
    setForm(formOf(draft));
  }, [draft]);
  const editable = phase === 'none' || phase === 'draft' || phase === 'unconfirmed' || phase === 'cancelled';
  const saved = phase === 'draft' || phase === 'unconfirmed' ? formOf(draft) : formOf(null);
  const dirty = editable && !sameForm(form, saved);

  const published = useMemo(() => catalog.entries.filter((e) => e.status === 'published'), [catalog.entries]);
  const entry = catalog.entries.find((e) => e.id === form.pipelineId);
  const facts = pipelineModelFacts(entry);
  const overridable = facts.agentSteps > 0;
  const chosenModel = overridable && form.model ? form.model : undefined;
  const estimate = useRunEstimate(form.pipelineId || null, chosenModel ?? facts.model ?? null, { apiBaseUrl: PLATFORM_API_URL, idToken, transport });
  const rows = estimateRows(estimate);

  const canWrite = useWritePolicy(documentId, idToken);
  const lifecycle = useDocumentLifecycle({ documentId: canWrite === false ? documentId : null, idToken });

  const [actionError, setActionError] = useState<string | null>(null);
  const [stopped, setStopped] = useState<string | null>(null);
  useEffect(() => { setActionError(null); }, [draft?.draftId, draft?.revision]);

  // The dispatched run: the card's status, and whether Stop has landed. The
  // rollup (live on `pipeline:all`) is what knows a run was cancelled — the
  // run frames report a cancel as a failure.
  const runId = phase === 'dispatched' ? draft?.runId : undefined;
  const rollupStatus = runId ? catalog.entries.find((e) => e.id === draft?.pipelineId)?.rollup?.recent.find((r) => r.runId === runId)?.status : undefined;
  const cancelled = !!runId && (rollupStatus === 'cancelled' || (stopped === runId && runStatus?.phase === 'failed'));
  const task = runId ? taskStatusOf(runStatus, cancelled) : null;
  const status = panelStatusOf(phase, dirty, task);

  const save = useCallback(async () => {
    setActionError(null);
    try {
      const hints = hintsOf(form.hints);
      await run.save({
        pipelineId: form.pipelineId,
        instruction: form.instruction.trim(),
        ...(form.budget != null && overridable ? { contextBudgetTokens: form.budget } : {}),
        ...(chosenModel ? { model: chosenModel } : {}),
        ...(hints.length ? { hints } : {}),
        ...(draft?.sources?.length ? { sources: draft.sources } : {}),
      });
    } catch (err) {
      setActionError(err instanceof Error ? err.message : String(err));
    }
  }, [run, form, overridable, chosenModel, draft?.sources]);

  const dispatch = useCallback(async () => {
    setActionError(null);
    try {
      await run.dispatch();
    } catch (err) {
      setActionError(err instanceof Error ? err.message : String(err));
    }
  }, [run]);

  const stop = useCallback(async () => {
    setActionError(null);
    try {
      await run.stop('Stopped from the Run draft pane');
      if (runId) setStopped(runId);
    } catch (err) {
      setActionError(err instanceof Error ? err.message : String(err));
    }
  }, [run, runId]);

  // ── Access ───────────────────────────────────────────────────────────────
  let access: AccessNoticeProps | null = null;
  if (canWrite === false) {
    if (lifecycle.status === 'approved') {
      access = {
        tone: 'warning',
        title: 'Approved — read only',
        body: 'Work cannot be dispatched on an approved document until it is reopened.',
        action: lifecycle.can('reopen') ? { label: 'Reopen', onClick: () => { void lifecycle.transition('reopen'); } } : null,
      };
    } else if (lifecycle.status === 'finalized') {
      access = { tone: 'info', title: 'Finalized', body: 'This document is final; no work can be dispatched on it.' };
    } else {
      access = { tone: 'warning', title: 'Edit access required', body: 'You can view this item but not dispatch work on it.' };
    }
  }

  // ── Reasons ──────────────────────────────────────────────────────────────
  const saveDisabledReason = !editable ? undefined
    : canWrite === false ? 'You cannot change drafts on this document.'
      : !form.pipelineId ? 'Choose a workflow.'
        : !form.instruction.trim() ? 'Say what the agent should do (Advanced settings), or use Prepare run in the composer.'
          : undefined;
  const dispatchDisabledReason = phase === 'dispatching' ? undefined
    : phase === 'none' || phase === 'cancelled' ? 'Save the draft first.'
      : dirty ? 'Save your changes first.'
        : canWrite === false ? 'You do not have edit access to dispatch work here.'
          : entry && entry.status !== 'published' ? 'Publish this workflow before dispatching it.'
            : estimate.loading ? 'Reading the estimate…'
              : undefined;

  const error = actionError ?? run.conflict ?? (phase === 'unconfirmed'
    ? 'Dispatch not confirmed after 60 s. Dispatch again: if the first one started, the platform replays that run instead of starting another.'
    : null);

  // ── Fields ───────────────────────────────────────────────────────────────
  const workflowOptions: SelectOption[] = useMemo(() => {
    const opts = published.map((e) => ({ value: e.id, label: e.name || e.id }));
    if (form.pipelineId && !opts.some((o) => o.value === form.pipelineId)) {
      opts.unshift({ value: form.pipelineId, label: entry ? `${entry.name || entry.id} (${entry.status})` : form.pipelineId });
    }
    return opts;
  }, [published, form.pipelineId, entry]);
  const modelOptions: SelectOption[] = [{ value: '', label: 'Set by the pipeline' }, ...PRICED_MODELS.map((m) => ({ value: m, label: MODEL_LABEL[m] }))];
  const locked = !editable || canWrite === false;

  const live = runId ? (
    <AgentTaskCard
      title={entry?.name || draft?.pipelineId || 'Run'}
      status={task ?? 'queued'}
      {...(draft?.instruction ? { description: draft.instruction } : {})}
      {...(cancelled
        ? { phase: 'Stopped before it finished' }
        : runStatus?.stepLabel || runStatus?.detail ? { phase: runStatus.stepLabel ?? runStatus.detail } : {})}
      {...(relative(draft?.dispatchedAt) ? { startedLabel: relative(draft?.dispatchedAt)! } : {})}
      actions={(
        <>
          <Button size="sm" variant="secondary" onClick={() => navigate(withIdentity(runPagePath(draft!.pipelineId, runId)))} data-testid="run-draft-open-run">Open run</Button>
          {(task === 'queued' || task === 'running' || task === 'awaiting') && (
            <Button size="sm" variant="ghost" onClick={() => { void stop(); }} disabled={run.busy === 'stop'} data-testid="run-draft-stop">
              {run.busy === 'stop' ? 'Stopping…' : 'Stop'}
            </Button>
          )}
        </>
      )}
      data-testid="run-draft-task-card"
    />
  ) : undefined;

  const advanced: ReactNode = (
    <Stack gap="sm">
      <FormField label="Instruction" hint="What the agent is asked to do. Prepare run in the composer fills this in.">
        {(wiring) => <Textarea
          {...wiring}
          value={form.instruction}
          onChange={(e) => setForm((f) => ({ ...f, instruction: e.target.value }))}
          autoResize
          minRows={3}
          maxLength={4000}
          disabled={locked}
          data-testid="run-draft-instruction"
        />}
      </FormField>
      <FormField label="Hints" hint="One per line. Passed to the run with the instruction.">
        {(wiring) => <Textarea
          {...wiring}
          value={form.hints}
          onChange={(e) => setForm((f) => ({ ...f, hints: e.target.value }))}
          autoResize
          minRows={2}
          disabled={locked}
          data-testid="run-draft-hints"
        />}
      </FormField>
      {draft?.sources && draft.sources.length > 0 && (
        <Inline gap="xs" wrap data-testid="run-draft-sources">
          {draft.sources.map((s) => <Chip key={`${s.kind}:${s.id}`} size="xs" tone="neutral">{`${s.kind}: ${s.id}`}</Chip>)}
        </Inline>
      )}
    </Stack>
  );

  const priced = chosenModel ?? facts.model;
  return (
    <RunDraftPanel
      status={status}
      sources={sourceItems}
      target={form.pipelineId
        ? {
            mark: <FileKindMark kind={KIND_MARK[entry?.kind ?? 'workflow'] ?? 'workflow'} size="lg" variant="glyph" />,
            title: entry?.name || form.pipelineId,
            subtitle: targetLabel,
          }
        : null}
      fields={[
        {
          id: 'agent',
          label: 'Agent',
          value: form.pipelineId,
          options: workflowOptions,
          placeholder: catalog.loading ? 'Loading workflows…' : 'Choose a workflow',
          onChange: (value) => setForm((f) => ({ ...f, pipelineId: value })),
          ...(locked ? { disabledReason: !editable ? 'Dispatched — start a new draft to change it.' : 'Edit access required.' } : {}),
        },
        {
          id: 'model',
          label: 'Model',
          value: overridable ? form.model : (facts.model ?? ''),
          options: modelOptions,
          onChange: (value) => setForm((f) => ({ ...f, model: asPriced(value) ?? '' })),
          ...(!form.pipelineId ? { disabledReason: 'Choose a workflow first.' }
            : !overridable ? { disabledReason: facts.model ? 'Set by its steps — no agent step to override.' : 'It has no agent step, so it picks its own model.' }
              : locked ? { disabledReason: !editable ? 'Dispatched — start a new draft to change it.' : 'Edit access required.' } : {}),
        },
      ]}
      {...(form.pipelineId ? { cost: rows.cost, duration: rows.duration, confidence: estimate.loading && !estimate.estimate ? null : { sampleSize: rows.sampleSize } } : {})}
      budget={form.pipelineId
        ? {
            tokens: overridable ? form.budget : null,
            onChange: (tokens) => setForm((f) => ({ ...f, budget: tokens })),
            ...(priced ? { usdPerMillionTokens: INPUT_USD_PER_MTOK[priced], priceLabel: MODEL_LABEL[priced] } : {}),
            ...(facts.agentSteps === 0 ? { disabledReason: 'No agent step to budget.' } : locked ? { disabledReason: 'Edit access required.' } : {}),
          }
        : null}
      advanced={advanced}
      access={access}
      onSave={() => { void save(); }}
      {...(saveDisabledReason ? { saveDisabledReason } : {})}
      saving={run.busy === 'save'}
      onDispatch={() => { void dispatch(); }}
      {...(dispatchDisabledReason ? { dispatchDisabledReason } : {})}
      error={error}
      {...(live ? { live } : {})}
      {...(modelUnavailable ? { footnote: <Banner variant="warning" data-testid="run-draft-model-unavailable">{modelUnavailable}</Banner> } : {})}
      data-testid="run-draft-pane"
    />
  );
}

// ---------------------------------------------------------------------------
// The side column's panel
// ---------------------------------------------------------------------------

export interface UseRunDraftPanelInput {
  documentId: string | null | undefined;
  idToken: string | null;
  /** Register the pane even with no draft (a work item in the Status view). */
  always?: boolean;
  /** Where the pane says the work is for: "For this work item" on a tracked item. */
  targetLabel?: string;
  /** The viewer's listed documents, for the source chips' titles. */
  documents?: ReadonlyArray<SourceDocument>;
  onOpenSource?: (documentId: string) => void;
}

/**
 * The Run draft panel for the explorer's side column: `[]` without a document.
 * The draft and the run status live here, not in the pane, so the folded
 * strip's badge (an unsent draft, a dispatch in flight, a live run) is right
 * while the pane is not showing.
 */
export function useRunDraftPanel({ documentId, idToken, always = false, targetLabel, documents, onOpenSource }: UseRunDraftPanelInput): ContextColumnPanel[] {
  const transport = useTransport();
  const run = useRunDraft(documentId, { apiBaseUrl: PLATFORM_API_URL, idToken, transport, enabled: !!documentId });
  const runId = run.phase === 'dispatched' ? run.draft?.runId : undefined;
  const pipelineId = run.draft?.pipelineId;
  const refs = useMemo(() => (runId && pipelineId ? [{ runId, pipelineId }] : []), [runId, pipelineId]);
  const statusFor = usePipelineRunStatus(refs, { apiBaseUrl: PLATFORM_API_URL, idToken, transport, pipelineStepLabels: APP_PIPELINE_STEP_LABELS });
  const runStatus = runId ? statusFor(runId) : undefined;
  const runLive = !!runId && (!runStatus || LIVE_PHASES.has(runStatus.phase));

  useEffect(() => {
    if (!documentId) return undefined;
    setRunDraftLive(documentId, runLive ? runId! : null);
    return () => setRunDraftLive(documentId, null);
  }, [documentId, runLive, runId]);

  // Only where there is something to show: a draft or a run, or a work item
  // (`always`, the Status view). A plain file gets the pane once Prepare run
  // saves a draft — the composer's `aside.open` then finds it registered.
  if (!documentId || (!always && run.phase === 'none')) return [];
  return [{
    ...runDraftEntry({ phase: run.phase, runLive }),
    id: RUN_DRAFT_PANEL_ID,
    content: <RunDraftPane key={documentId} documentId={documentId} idToken={idToken} run={run} runStatus={runStatus} {...(targetLabel ? { targetLabel } : {})} {...(documents ? { documents } : {})} {...(onOpenSource ? { onOpenSource } : {})} />,
  }];
}
