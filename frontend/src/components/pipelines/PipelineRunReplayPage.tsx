// frontend/src/components/pipelines/PipelineRunReplayPage.tsx
//
// Route: /pipelines/:pipelineId/runs/:runId — historical run replay per
// PIPELINES_PLAN.md §18.5.
//
// Same overall frame as the editor, but:
//   - Palette is hidden (read-only mode) — canvas takes its space.
//   - Canvas is passed a readOnly flag (sibling agent may not wire it yet —
//     see TODO below).
//   - Top bar shows breadcrumb + "Run from <date> by <user>" + Re-run + ⋯.
//   - Bottom is a scrubber strip placeholder (Phase 1 stubs, wired in Phase 5).

import {
  useCallback,
  useEffect,
  useMemo,
  useState,
} from 'react';
import { Navigate, useParams } from 'react-router';
import { useNavigateWithIdentity } from '../../utils/devIdentityLink';
import {
  Banner,
  Button,
  Checkbox,
  Chip,
  ConfirmDialog,
  DropdownMenu,
  EmptyState,
  IconButton,
  Inline,
  SectionLabel,
  Stack,
  StatusPill,
  type StatusPillState,
  Tabs,
  type TabItem,
} from '@connorhoehn/ui-components/shared';

import {
  PipelineEditorProvider,
  usePipelineEditor,
} from './context/PipelineEditorContext';
import {
  PipelineRunsProvider,
  usePipelineRuns,
} from './context/PipelineRunsContext';
import { usePipelineRunChannelSubscription } from './context/WebSocketEventAdapter';
import { duplicatePipeline } from './persistence/pipelineStorage';
import { retryFromNode } from '../../api/pipelineRetry';
import { resumeFromStep } from '../../api/pipelineResume';
import RunArtifactStepCard, { hasRunArtifactCard } from './stepOutputs/RunArtifactStepCard';
import { carryDevIdentity } from '../../utils/devIdentityLink';
import { useOptionalIdentity } from '../../contexts/IdentityContext';
import { useRunCost } from './cost/useRunCost';
import { formatUsd } from './cost/llmPricing';
import type { NodeType, PipelineRun, RunStatus } from '../../types/pipeline';
import { useAuthedImageUrl } from '../../hooks/useAuthedAttachmentSrc';
import { formatDate } from './utils/formatTime';
import { downloadJSON } from './utils/fileUtils';
import { mergeRunLevel, pipelineDisplayName, runRequesterLabel } from './runsUtils';
import { usePeopleDirectory } from '../../hooks/usePeopleDirectory';
// The run-detail step timeline lives in ui-components — this page composes it
// rather than owning a copy. The local fork it replaced had drifted: it was
// missing the library's ordering fix (a running step sorted to the Unix epoch
// and rendered above steps that had already finished) and painted its status
// colours as literal hex, so the panel never followed the dark theme.
import {
  StepTree,
  ExecutorLog,
  EventStreamProvider as ExecutorLogEventStreamProvider,
  PipelineEditorServicesProvider,
  refusalNotRetryableReason,
  runRefusal,
  runModelAuth,
  MODEL_AUTH_NOT_RETRYABLE,
} from '@connorhoehn/ui-components/pipelines';

// ---------------------------------------------------------------------------
// Frame class strings — the ex-`pageStyle` / `topBarStyle` CSSProperties
// consts, now Tailwind token classes. Used by both the missing-run fallback
// and the main render below.
// ---------------------------------------------------------------------------

const PAGE_FRAME_CLASS =
  'flex h-0 flex-1 flex-col overflow-hidden rounded-lg border border-border bg-surface-inset text-text-primary';
const TOP_BAR_CLASS =
  'relative z-[5] flex h-11 shrink-0 items-center gap-2.5 border-b border-border bg-surface px-3';

/** Hoisted so <Tabs> gets a stable `items` identity across renders. */
const TAB_ITEMS: TabItem[] = [
  { id: 'steps', label: 'Steps' },
  { id: 'log', label: 'Executor Log' },
];

/** Maps a run status onto <StatusPill>'s fixed state vocabulary + label,
 *  mirroring PipelineRunsPanel.tsx's statusPillInfo. */
function statusPillInfo(s: RunStatus): { state: StatusPillState; label: string } {
  switch (s) {
    case 'completed':
      return { state: 'success', label: 'Completed' };
    case 'rejected':
      return { state: 'error', label: 'Rejected' };
    case 'failed':
      return { state: 'error', label: 'Failed' };
    case 'cancelled':
      return { state: 'neutral', label: 'Cancelled' };
    case 'running':
      return { state: 'info', label: 'Running' };
    case 'pending':
      return { state: 'pending', label: 'Pending' };
    case 'awaiting_approval':
      return { state: 'warning', label: 'Awaiting approval' };
    case 'paused_at_breakpoint':
      return { state: 'warning', label: 'Paused' };
    case 'stuck':
      return { state: 'warning', label: 'Stuck' };
    default:
      return { state: 'neutral', label: s };
  }
}

// The transport scrubber this page was built around is gone: 9361a18e dropped
// `<Scrubber replay={replay} />` on 2026-05-05, the page moved to a Steps /
// Executor Log tab bar, and `replay/` was deleted once nothing had imported it
// for four months.

// ---------------------------------------------------------------------------
// Outer page — route param validation + providers
// ---------------------------------------------------------------------------

export default function PipelineRunReplayPage() {
  const { pipelineId, runId } = useParams<{
    pipelineId: string;
    runId: string;
  }>();

  if (!pipelineId || !runId) {
    return <Navigate to="/pipelines" replace />;
  }

  return (
    <PipelineEditorProvider pipelineId={pipelineId}>
      <PipelineRunsProvider>
        <ReplayFrame pipelineId={pipelineId} runId={runId} />
      </PipelineRunsProvider>
    </PipelineEditorProvider>
  );
}

// ---------------------------------------------------------------------------
// Inner frame — consumes editor + runs context
// ---------------------------------------------------------------------------

interface ReplayFrameProps {
  pipelineId: string;
  runId: string;
}

function ReplayFrame({ pipelineId, runId }: ReplayFrameProps) {
  // "by Frank Davis", not "by dev-frank": the requester through the directory.
  const people = usePeopleDirectory({ includeSelf: true });
  // Hoisted out of the JSX below: this is a hook, and the provider it feeds is
  // rendered conditionally. platform-api's GET /api/images/:id is behind the
  // app's global requireAuth and a bare <img> carries no bearer, so every step
  // thumbnail 401s wherever auth is actually on.
  const getImageUrl = useAuthedImageUrl();
  const navigate = useNavigateWithIdentity();
  // The deck card fetches slide SVGs and the .pptx with the same bearer as
  // every other platform call; both routes answer `private, no-store`.
  //
  // The NON-throwing accessor on purpose. This page renders in three harnesses
  // that mount no IdentityProvider, and `useIdentityContext` throws there — so
  // reaching for it took out the whole replay page (its load-error, resume and
  // executor-log specs all went red) for a token only one optional card reads.
  // No token means no previews and no download offer, which the card already
  // handles; it does not mean no replay page.
  const idToken = useOptionalIdentity()?.idToken ?? null;
  const editor = usePipelineEditor();
  const runs = usePipelineRuns();
  const { definition } = editor;

  // Always fetch from the API so historical step data is available even when
  // the live context has a sparse version of the run (e.g. page opened after
  // events already fired, or WS reconnection lost intermediate step events).
  const [fetchedRun, setFetchedRun] = useState<PipelineRun | null>(null);
  // `getPipelineRun` resolves null ONLY for a real 404 and rejects for
  // transport/5xx/401. Keeping the two apart is the whole point: without it an
  // unreachable API rendered "may have been trimmed from history", which tells
  // the operator their run was garbage-collected when the server is simply
  // down — and offers no way back other than reloading the page.
  const [runFetchError, setRunFetchError] = useState<string | null>(null);
  const [runFetchAttempt, setRunFetchAttempt] = useState(0);
  const retryRunFetch = useCallback(() => setRunFetchAttempt((n) => n + 1), []);
  useEffect(() => {
    let cancelled = false;
    setRunFetchError(null);
    import('../../api/pipelineRuns').then(({ getPipelineRun }) =>
      getPipelineRun(pipelineId, runId).then((r) => {
        if (!cancelled && r) setFetchedRun(r);
      }),
    ).catch((err: unknown) => {
      if (cancelled) return;
      setRunFetchError(err instanceof Error ? err.message : String(err));
    });
    return () => { cancelled = true; };
  }, [pipelineId, runId, runFetchAttempt]);

  const run: PipelineRun | undefined = useMemo(() => {
    const live = runs.runs[runId];
    const fetched = fetchedRun;
    if (!live && !fetched) return undefined;
    if (!live) return fetched ?? undefined;
    if (!fetched) return live;
    // PER-STEP DEEP MERGE. The two sources have complementary blind spots:
    //   - `fetched` is a point-in-time snapshot from mount — it carries
    //     persistence-only fields (step input, attempts) but its statuses
    //     FREEZE at fetch time, so with events flowing it goes stale.
    //   - `live` is the event-folded fresh state — statuses, streamed slots
    //     (agentLive, vision), and outputs arrive here first, but it can
    //     miss steps whose events fired before the WS subscribed.
    // The old all-or-nothing rule ("more steps wins") let the stale snapshot
    // pin a completed step at 'running' forever (the live agent badge never
    // cleared). Union the steps instead: fetched as the base, live fields
    // overlaid, and a status-rank guard so a stale snapshot can never
    // REGRESS a step's progress in either direction.
    const rank = (s: string | undefined): number =>
      s === 'completed' || s === 'failed' || s === 'skipped' ? 3
      : s === 'running' ? 2
      : s === 'pending' ? 1
      : 0;
    const steps = { ...fetched.steps };
    for (const [sid, ls] of Object.entries(live.steps)) {
      const fs = steps[sid];
      if (!fs) {
        steps[sid] = ls;
        continue;
      }
      const merged = { ...fs, ...ls };
      if (rank(fs.status) > rank(ls.status)) merged.status = fs.status;
      // Spread semantics keep fetched-only fields (input, attempts) since
      // live folds simply don't set them; output present on either side
      // survives because absent keys don't clobber.
      steps[sid] = merged;
    }
    // Run-level status is monotonic too: the live side is seeded from the
    // runs LIST on a reload, and a list row can still say "running" after the
    // run record says completed — that stale row used to win, so the header
    // read Running after every reload of a finished run.
    return { ...fetched, ...mergeRunLevel(fetched, live), steps };
  }, [runs.runs, runId, fetchedRun]);

  usePipelineRunChannelSubscription(runId);

  // Freshness net for the merge above. Two jobs:
  //  - while the run is non-terminal, re-poll the API every few seconds so a
  //    page that missed events (opened mid-run, WS blip) still converges;
  //  - on the terminal flip, do ONE reconciliation fetch so the rendered
  //    view is the persisted truth (step outputs, durations) rather than
  //    only what happened to stream.
  const runStatus = run?.status;
  useEffect(() => {
    if (!runStatus) return;
    const doFetch = () => {
      import('../../api/pipelineRuns').then(({ getPipelineRun }) => {
        getPipelineRun(pipelineId, runId).then((r) => {
          if (r) setFetchedRun(r);
        });
      });
    };
    const terminal = runStatus === 'completed' || runStatus === 'failed' || runStatus === 'cancelled';
    if (terminal) {
      doFetch();
      return;
    }
    const t = setInterval(doFetch, 4000);
    return () => clearInterval(t);
  }, [runStatus, pipelineId, runId]);

  const runCost = useRunCost(run ?? null);

  // ── Node data map — carries full config for each node ────────────────
  const nodeDataMap = useMemo<Record<string, { type: NodeType; data: Record<string, unknown> }>>(() => {
    const map: Record<string, { type: NodeType; data: Record<string, unknown> }> = {};
    if (!definition) return map;
    for (const node of definition.nodes) {
      map[node.id] = { type: node.data.type as NodeType, data: node.data as unknown as Record<string, unknown> };
    }
    return map;
  }, [definition]);

  // ── Tab state (hub#2225: Steps | Executor Log) ──────────────────────
  const [activeTab, setActiveTab] = useState<'steps' | 'log'>('steps');

  // hub#2225: ExecutorLog forwards step-row clicks here so the canvas can
  // highlight the node. The replay page currently renders a StepTree (no
  // canvas), so we accept the stepId, switch to the Steps tab, and stash it
  // for any future StepTree highlight wiring. TODO: when the read-only canvas
  // lands, feed the highlighted step into its `currentStepIds` prop.
  const [, setHighlightedStepId] = useState<string | null>(null);
  const handleExecutorLogStepClick = useCallback((stepId: string) => {
    setHighlightedStepId(stepId);
    setActiveTab('steps');
  }, []);

  // What a step produced, for `StepTree`'s `renderStepDetail` slot (2.353.0).
  //
  // Looks the step back up in THIS app's `run.steps` rather than using the
  // one StepTree hands over: StepTree types its steps against ui-components'
  // own `StepExecution`, which does not know this deployment's agent-loop
  // output shapes (same library-union boundary as `nodeDataMap` below the
  // tree). The stepId is the same key in both maps, so the lookup is exact.
  const renderStepArtifact = useCallback((_step: unknown, stepId: string) => {
    const own = run?.steps?.[stepId];
    // `renderStepDetail` tests the returned NODE, and an element whose own
    // render returns null is not null — returning the card unconditionally
    // gave every step in the tree an empty detail wrapper.
    if (!own || !hasRunArtifactCard(own, nodeDataMap)) return null;
    return (
      <RunArtifactStepCard
        step={own}
        nodeDataMap={nodeDataMap}
        idToken={idToken}
        onOpenDocument={(documentId) =>
          navigate(carryDevIdentity(`/documents/${encodeURIComponent(documentId)}`, window.location.search))}
      />
    );
  }, [run, nodeDataMap, idToken, navigate]);

  // ── Retry from step — modal state (hub#1288) ────────────────────────
  interface RetryModalState { nodeId: string; skippedNodes: string[]; snapshotInput: boolean; }
  const [retryModal, setRetryModal] = useState<RetryModalState | null>(null);
  const [retryError, setRetryError] = useState<string | null>(null);
  const [retryInFlight, setRetryInFlight] = useState(false);
  const failedNodeId = run?.status === 'failed' ? run.error?.nodeId : undefined;
  // A refusal (constraint-not-met, forbidden, revision-conflict,
  // invalid-request) decided on inputs the run already holds; retrying or
  // resuming re-checks the same recorded proposal and refuses again. No
  // retry, no resume — the message, verbatim, and "start a new run".
  const refusal = runRefusal(run);
  // The model could not sign in: terminal too, but the request was fine.
  const modelAuth = runModelAuth(run);

  const openRetryModal = useCallback((nodeId: string) => {
    if (!run) return;
    const skippedNodes = Object.entries(run.steps)
      .filter(([id, s]) => id !== nodeId && s.status === 'completed')
      .map(([id]) => id);
    setRetryModal({ nodeId, skippedNodes, snapshotInput: false });
    setRetryError(null);
  }, [run]);

  const confirmRetry = useCallback(async () => {
    if (!retryModal || !run) return;
    setRetryError(null);
    setRetryInFlight(true);
    try {
      const resp = await retryFromNode(
        pipelineId, run.id, retryModal.nodeId,
        undefined, retryModal.snapshotInput || undefined,
      );
      setRetryModal(null);
      navigate(`/pipelines/${pipelineId}/runs/${resp.newRunId}`);
    } catch (err) {
      setRetryError(err instanceof Error ? err.message : String(err));
      setRetryInFlight(false);
    }
  }, [retryModal, run, pipelineId, navigate]);

  // ── Resume from here (hub#2223) ──────────────────────────────────────
  // Distinct from retry-from-node: resume re-enters the SAME run via
  // PipelineModule.resumeFromStep, preserving accumulated context. Only
  // surfaced for failed runs.
  const [resumeInFlight, setResumeInFlight] = useState<string | null>(null);
  const [resumeError, setResumeError] = useState<string | null>(null);
  const [resumeToast, setResumeToast] = useState<string | null>(null);

  const handleResumeFromHere = useCallback(async (nodeId: string) => {
    if (!run) return;
    setResumeError(null);
    setResumeInFlight(nodeId);
    try {
      const resp = await resumeFromStep(pipelineId, run.id, nodeId);
      setResumeToast(
        `Resumed from ${nodeId.slice(0, 10)}${nodeId.length > 10 ? '…' : ''} (replay #${resp.replayAttempts})`,
      );
      // Auto-dismiss the toast after a short window so it doesn't linger.
      setTimeout(() => setResumeToast(null), 4000);
      // Stay on the same run-detail page — the resumed-from-step event
      // will live-update replayAttempts via the context reducer.
      navigate(`/pipelines/${pipelineId}/runs/${run.id}`);
    } catch (err) {
      setResumeError(err instanceof Error ? err.message : String(err));
    } finally {
      setResumeInFlight(null);
    }
  }, [run, pipelineId, navigate]);

  // ── Re-run ───────────────────────────────────────────────────────────
  // A failed re-run used to be console-only: the operator clicked Re-run,
  // nothing navigated, and nothing on screen said why. Surface it the same
  // way resume failures already are.
  const [reRunError, setReRunError] = useState<string | null>(null);
  const handleReRun = useCallback(async () => {
    setReRunError(null);
    if (!run) {
      // No known run — still allow a fresh run with an empty payload.
      try {
        const newRunId = await runs.triggerRun(pipelineId);
        navigate(`/pipelines/${pipelineId}/runs/${newRunId}`);
      } catch (err) {
        setReRunError(err instanceof Error ? err.message : String(err));
      }
      return;
    }
    try {
      const newRunId = await runs.triggerRun(
        pipelineId,
        run.triggeredBy.payload,
      );
      navigate(`/pipelines/${pipelineId}/runs/${newRunId}`);
    } catch (err) {
      setReRunError(err instanceof Error ? err.message : String(err));
    }
  }, [run, runs, pipelineId, navigate]);

  // ── Menu handlers ────────────────────────────────────────────────────
  const handleCopyRunId = async () => {
    try {
      await navigator.clipboard?.writeText(runId);
    } catch {
      // ignore — clipboard may not be available
    }
  };

  const handleExportRun = () => {
    if (!run) return;
    const json = JSON.stringify(run, null, 2);
    downloadJSON(`run-${runId}.json`, json);
  };

  const handleOpenAsNewDraft = () => {
    if (!definition) return;
    const clone = duplicatePipeline(
      definition.id,
      `${definition.name} (from run)`,
    );
    if (clone) navigate(`/pipelines/${clone.id}`);
  };

  // ── Missing-run fallback ─────────────────────────────────────────────
  if (!run) {
    const loadFailed = runFetchError !== null;
    return (
      <div className={PAGE_FRAME_CLASS} data-testid={loadFailed ? 'pipeline-replay-error' : 'pipeline-replay-missing'}>
        <div className={TOP_BAR_CLASS}>
          <IconButton
            onClick={() => navigate(`/pipelines/${pipelineId}`)}
            aria-label="Back to pipeline"
            title="Back to pipeline"
          >
            ←
          </IconButton>
          <div className="text-[13px] font-semibold text-text-primary">
            {definition?.name ?? 'Pipeline'}
          </div>
        </div>
        <div className="flex flex-1 flex-col items-center justify-center gap-3.5 p-8 text-center">
          {loadFailed ? (
            <EmptyState
              icon="⚠️"
              testId="replay-load-error"
              title="Couldn&apos;t load this run"
              description={
                <Stack gap="xs" align="center">
                  <span>The pipeline API is unreachable. The run has not necessarily been deleted.</span>
                  <span data-testid="replay-load-error-detail" className="font-mono text-xs text-danger-fg">
                    {runFetchError}
                  </span>
                </Stack>
              }
              action={
                <Inline gap="sm">
                  <Button onClick={retryRunFetch} data-testid="replay-retry">
                    Retry
                  </Button>
                  <Button variant="secondary" onClick={() => navigate(`/pipelines/${pipelineId}`)}>
                    Back to pipeline
                  </Button>
                </Inline>
              }
            />
          ) : (
            <EmptyState
              icon="🔍"
              title="Run not available"
              body="It may have been trimmed from history."
              actionLabel="Back to pipeline"
              onAction={() => navigate(`/pipelines/${pipelineId}`)}
            />
          )}
        </div>
      </div>
    );
  }

  const statusPill = statusPillInfo(run.status);
  const triggeredByLabel = runRequesterLabel(run.triggeredBy, people);
  const costLabel = formatUsd(runCost);

  return (
    <div className={PAGE_FRAME_CLASS} data-testid="pipeline-replay">
      {/* ── Top bar ───────────────────────────────────────────────── */}
      <div className={TOP_BAR_CLASS}>
        <IconButton
          onClick={() => navigate(`/pipelines/${pipelineId}`)}
          aria-label="Back to pipeline"
          title="Back to pipeline"
        >
          ←
        </IconButton>

        <div
          className="max-w-[220px] overflow-hidden text-ellipsis whitespace-nowrap text-[13px] font-bold text-text-primary"
          title={pipelineDisplayName(definition?.name, pipelineId)}
        >
          {pipelineDisplayName(definition?.name, pipelineId)}
        </div>

        <span className="text-xs text-text-tertiary">·</span>

        <div
          className="overflow-hidden text-ellipsis whitespace-nowrap text-xs text-text-secondary"
          data-testid="replay-subtitle"
        >
          Run from {formatDate(run.startedAt)} by {triggeredByLabel}
        </div>

        <span className="text-xs text-text-tertiary" data-testid="replay-cost">
          · {costLabel}
        </span>

        <StatusPill state={statusPill.state} label={statusPill.label} />

        {run.status === 'failed' && run.error?.errorCategory ? (
          <Chip
            tone="danger"
            title={run.error.message || 'Error details unavailable'}
          >
            {modelAuth ? 'Model sign-in' : run.error.errorCategory}
          </Chip>
        ) : null}

        <div className="flex-1" />

        {/* Hub#1288: Retry-from-failed-step. Only shown for failed runs that
            have a known failing nodeId — and never for a refused run. */}
        {(refusal || modelAuth) && (
          <Chip tone="neutral" title={refusal ? refusalNotRetryableReason(refusal) : MODEL_AUTH_NOT_RETRYABLE} data-testid="refused-not-retryable">
            Not retryable
          </Chip>
        )}
        {failedNodeId && !refusal && !modelAuth && (
          <Button
            onClick={() => openRetryModal(failedNodeId)}
            disabled={retryInFlight}
            data-testid="retry-from-failed-step-button"
            title={`Retry from "${failedNodeId}" with the original upstream context`}
          >
            ↻ Retry from failure
          </Button>
        )}

        <Button
          onClick={handleReRun}
          data-testid="rerun-button"
          title="Re-run with the original trigger payload"
        >
          ↻ Re-run
        </Button>

        <DropdownMenu
          trigger="⋯"
          triggerLabel="More actions"
          triggerTestId="replay-overflow-btn"
          align="end"
          sections={[{
            items: [
              { label: 'Copy runId', onSelect: handleCopyRunId },
              { label: 'Export run JSON', onSelect: handleExportRun },
              { label: 'Open as new draft', onSelect: handleOpenAsNewDraft },
            ],
          }]}
        />
      </div>

      {/* ── Retry-from-step confirmation modal (hub#1288) ───────────── */}
      <ConfirmDialog
        open={retryModal !== null}
        onConfirm={confirmRetry}
        onCancel={() => { if (!retryInFlight) setRetryModal(null); }}
        title="Retry from step"
        confirmLabel={retryInFlight ? 'Starting…' : 'Confirm retry'}
        confirmDisabled={retryInFlight}
      >
        {retryModal && (
          <Stack gap="sm">
            <div className="text-[13px] text-text-secondary">
              A new run will start from{' '}
              <code className="rounded-[3px] bg-surface-inset px-1 py-px text-xs">
                {retryModal.nodeId.slice(0, 12)}{retryModal.nodeId.length > 12 ? '…' : ''}
              </code>
              {' '}using the original upstream context.
            </div>
            {retryModal.skippedNodes.length > 0 && (
              <div>
                <SectionLabel as="div" className="mb-1.5">
                  Steps that will be skipped ({retryModal.skippedNodes.length})
                </SectionLabel>
                <Inline gap="xs" className="max-h-20 overflow-y-auto">
                  {retryModal.skippedNodes.map((id) => (
                    <Chip key={id} mono size="xs">
                      {id.slice(0, 10)}
                    </Chip>
                  ))}
                </Inline>
              </div>
            )}
            <label className="flex cursor-pointer items-center gap-2 text-[13px] text-text-secondary">
              <Checkbox
                checked={retryModal.snapshotInput}
                onChange={(checked) => setRetryModal((m) => m ? { ...m, snapshotInput: checked } : m)}
              />
              Use persisted input snapshot
            </label>
            {retryError && (
              <div
                data-testid="retry-modal-error"
                className="rounded-md border border-danger-border bg-danger-bg px-3 py-2 text-xs text-danger-fg"
              >
                {retryError}
              </div>
            )}
          </Stack>
        )}
      </ConfirmDialog>
      {/* ── Threaded step detail — fills workspace ─────────────────── */}
      <div className="flex min-h-0 flex-1 flex-col">
        <div className="flex-1 overflow-auto bg-surface py-5 px-7">
          {/* Run summary header */}
          <div className="mb-5 flex items-center gap-3">
            <h3 className="m-0 text-[15px] font-bold text-text-primary">
              Steps ({Object.keys(run.steps).length})
            </h3>
            <span className="text-xs text-text-tertiary">
              {run.startedAt ? new Date(run.startedAt).toLocaleTimeString() : ''} — {run.completedAt ? new Date(run.completedAt).toLocaleTimeString() : 'in progress'}
            </span>
            {run.durationMs != null && (
              <span className="ml-auto text-xs text-text-secondary">
                Total: {run.durationMs < 1000 ? `${run.durationMs}ms` : `${(run.durationMs / 1000).toFixed(1)}s`}
              </span>
            )}
          </div>

          {retryError && (
            <div className="mb-4">
              <Banner title="Retry failed:">{retryError}</Banner>
            </div>
          )}

          {resumeError && (
            <div className="mb-4">
              <Banner title="Resume failed:" data-testid="resume-error-banner">{resumeError}</Banner>
            </div>
          )}

          {reRunError && (
            <div className="mb-4">
              <Banner title="Re-run failed:" data-testid="rerun-error-banner">{reRunError}</Banner>
            </div>
          )}

          {/* hub#2223: replay history strip — surfaces when the run has
              been resumed at least once. */}
          {(run.replayAttempts ?? 0) > 0 && (
            <div className="mb-4">
              <Banner
                title="Resumed from a previous failure"
                data-testid="resume-history-banner"
              >
                <Stack gap="xs">
                  <div>
                    {run.error?.nodeId && run.error.nodeId !== 'unknown' && (
                      <>Originally failed at <code>{run.error.nodeId.slice(0, 12)}</code> — </>
                    )}
                    Resumed {run.replayAttempts} time{run.replayAttempts === 1 ? '' : 's'}.
                    {run.resumeHistory && run.resumeHistory.length > 0 && (
                      <>
                        {' '}Most recent: from{' '}
                        <code>{run.resumeHistory[run.resumeHistory.length - 1].fromNodeId.slice(0, 12)}</code>
                        {' '}at {formatDate(run.resumeHistory[run.resumeHistory.length - 1].at)}.
                      </>
                    )}
                  </div>
                  {run.resumeHistory && run.resumeHistory.length > 1 && (
                    <ol
                      className="m-0 list-decimal pl-[18px] text-[11px] leading-relaxed text-text-tertiary"
                      data-testid="resume-history-timeline"
                    >
                      {run.resumeHistory.map((h, i) => (
                        <li key={`${h.fromNodeId}-${h.at}-${i}`}>
                          from <code>{h.fromNodeId.slice(0, 12)}</code> at {formatDate(h.at)}
                        </li>
                      ))}
                    </ol>
                  )}
                </Stack>
              </Banner>
            </div>
          )}

          {resumeToast && (
            <div className="mb-4">
              <Banner title="Resumed" data-testid="resume-toast">{resumeToast}</Banner>
            </div>
          )}

          {run.error && (
            <div className="mb-4" data-testid={refusal ? 'refused-banner' : undefined}>
              <Banner title={refusal ? `Refused (${refusal.code}):` : modelAuth ? 'Model sign-in failed:' : 'Run failed:'} layout={refusal || modelAuth ? 'stacked' : 'inline'}>
                {run.error.message}
                {run.error.nodeId && run.error.nodeId !== 'unknown' && (
                  <span className="ml-2 text-[11px] text-danger-fg">
                    at node {run.error.nodeId.slice(0, 8)}
                  </span>
                )}
                {refusal && (
                  <span className="mt-2 block text-xs text-text-secondary" data-testid="refused-reason">
                    {refusalNotRetryableReason(refusal)}
                  </span>
                )}
                {modelAuth && (
                  <span className="mt-2 block text-xs text-text-secondary" data-testid="model-auth-reason">
                    {MODEL_AUTH_NOT_RETRYABLE}
                  </span>
                )}
                {run.status === 'failed' && !refusal && !modelAuth && run.error.nodeId && run.error.nodeId !== 'unknown' && (
                  <div className="mt-2">
                    <Button
                      onClick={() => handleResumeFromHere(run.error!.nodeId)}
                      disabled={resumeInFlight !== null}
                      data-testid="resume-from-here-button"
                      title={`Resume this run from "${run.error.nodeId}" using its accumulated upstream context`}
                    >
                      {resumeInFlight === run.error.nodeId ? 'Resuming…' : '↻ Resume from here'}
                    </Button>
                  </div>
                )}
              </Banner>
            </div>
          )}

          {/* hub#2225: Steps timeline vs Executor Log audit trail. `Tabs`
              (ui-components 2.350.0) grew `getItemTestId`, so the e2e specs'
              `run-replay-tab-steps` / `run-replay-tab-log` ids and
              `aria-selected` survive the switch off the hand-rolled bar.
              2.352.0 added `data-testid` on the tablist itself, so
              `run-replay-tabs` moved onto the component and the wrapper
              `Stack` that existed only to carry that id is gone.
              `className="flex"` restores the full-width bottom rule the
              variant's `inline-flex` would shrink to the labels. */}
          <Tabs
            items={TAB_ITEMS}
            value={activeTab}
            onValueChange={(id) => setActiveTab(id as 'steps' | 'log')}
            aria-label="Run detail view"
            className="mb-3 flex"
            data-testid="run-replay-tabs"
            getItemTestId={(item) => `run-replay-tab-${item.id}`}
          />

          {activeTab === 'steps' ? (
            /* Threaded step list with fork nesting. The services provider is
               here only so steps that produced images can resolve an imageId
               to a URL — that is a host concern, and without it the library
               omits the thumbnails rather than guessing at our API layout. */
            <PipelineEditorServicesProvider services={{ getImageUrl }}>
              <StepTree
                steps={run.steps}
                // Library-union boundary (see PaletteRail): StepTree types its
                // node map against ui-components' NodeType, which does not
                // include this deployment's registered agent-loop kinds.
                nodeDataMap={nodeDataMap as unknown as Parameters<typeof StepTree>[0]['nodeDataMap']}
                edges={definition?.edges}
                onRetryFromStep={refusal ? undefined : openRetryModal}
                onResumeFromStep={run.status === 'failed' && !refusal ? handleResumeFromHere : undefined}
                /* What each step produced — the deck, meeting and agenda
                   cards, in the row of the step that made them.
                   `renderStepDetail` (2.353.0) puts them under the step's
                   summary and outside its disclosure, so they are visible
                   without expanding. They used to be a run-level section
                   above this tree, which put step 4's output above step 1.
                   No `onOpenRoom`: this app has no route that OPENS a room
                   by slug — `/rooms/:slug/admin` is an admin surface, not
                   the room — and the meeting card draws no button without
                   one, on purpose. An offer that lands on a 404 is worse
                   than no offer. */
                renderStepDetail={renderStepArtifact}
              />
            </PipelineEditorServicesProvider>
          ) : (
            /* ExecutorLog calls ui-components' OWN useEventStreamContext
               internally (a separate context object from this app's local
               EventStreamContext, which is what PipelinesDomainProvider
               wraps the app in) — so it needs its own provider here or it
               throws "useEventStreamContext must be used within an
               EventStreamProvider" the moment this tab mounts. No
               channelTransport: this is a historical replay, not a live
               run, so there is no gateway channel to open here — the log
               is served by ExecutorLog's own REST audit-log fetch, and
               subscribeToRun/etc. simply no-op (matches the provider's
               documented backendless/test usage). */
            <div className="flex h-[60vh] min-h-[400px] flex-col">
              <ExecutorLogEventStreamProvider>
                <ExecutorLog
                  pipelineId={pipelineId}
                  runId={runId}
                  onStepClick={handleExecutorLogStepClick}
                />
              </ExecutorLogEventStreamProvider>
            </div>
          )}
        </div>
      </div>

    </div>
  );
}
