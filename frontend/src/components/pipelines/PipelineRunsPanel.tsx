// frontend/src/components/pipelines/PipelineRunsPanel.tsx
//
// Side panel showing pipeline run history. Fetches from the backend API on mount
// and subscribes to WebSocket events for live status updates. Toggled from the
// "Runs" button in the PipelineEditorPage top bar.

import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { ReactNode } from 'react';
import { useNavigateWithIdentity } from '../../utils/devIdentityLink';
import { clsx, type ClassValue } from 'clsx';
import { twMerge } from 'tailwind-merge';
import {
  Button,
  Card,
  Checkbox,
  Disclosure,
  EmptyState,
  IconButton,
  Inline,
  SectionLabel,
  Stack,
  StatusPill,
  Tabs,
  TabPanel,
  type StatusPillState,
} from '@connorhoehn/ui-components/shared';
import { InlinePanel } from '@connorhoehn/ui-components';
import {
  ImageLineageGraph,
  JudgmentResultViewer,
  VisionResultViewer,
  type JudgmentResult,
  type VisionResult,
} from '@connorhoehn/ui-components/pipelines';
import { listPipelineRuns, getRunImageLineage, type ImageLineageEntry } from '../../api/pipelineRuns';
import { useEventStream } from './context/EventStreamContext';
import type { WildcardEvent } from './context/EventStreamContext';
import type { PipelineRun, RunStatus } from '../../types/pipeline';
import { formatDuration } from './utils/formatTime';
import { runRequesterLabel } from './runsUtils';
import { usePeopleDirectory } from '../../hooks/usePeopleDirectory';
import { classifyStepOutput } from './utils/classifyStepOutput';
import { useAuthedImageUrl } from '../../hooks/useAuthedAttachmentSrc';

// ---------------------------------------------------------------------------
// Props
// ---------------------------------------------------------------------------

interface PipelineRunsPanelProps {
  pipelineId: string;
  onClose: () => void;
}

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

/** Local `cn` — this file has no shared classname-merge util (per-file, not
 * a new cross-app dependency); `clsx` + `tailwind-merge` are already direct
 * deps (ui-components uses the same pair internally). */
function cn(...inputs: ClassValue[]) {
  return twMerge(clsx(inputs));
}

function formatCost(usd?: number): string {
  if (usd == null || usd === 0) return '--';
  if (usd < 0.001) return '<$0.001';
  if (usd < 0.01) return `$${usd.toFixed(4)}`;
  if (usd < 1) return `$${usd.toFixed(3)}`;
  return `$${usd.toFixed(2)}`;
}

/** Tailwind token classname for a cost figure — green/yellow/orange/red by
 * magnitude. Returns a `text-*` utility, never a literal colour. */
function costColorClass(usd?: number): string {
  if (usd == null || usd === 0) return 'text-text-tertiary';
  if (usd < 0.01) return 'text-success-fg';
  if (usd < 0.10) return 'text-warning-fg';
  if (usd < 1.00) return 'text-caution-fg';
  return 'text-danger-fg';
}

function relativeTime(iso: string): string {
  const d = Date.now() - new Date(iso).getTime();
  if (d < 60_000) return 'just now';
  if (d < 3_600_000) return `${Math.floor(d / 60_000)}m ago`;
  if (d < 86_400_000) return `${Math.floor(d / 3_600_000)}h ago`;
  if (d < 259_200_000) return `${Math.floor(d / 86_400_000)}d ago`;
  return new Date(iso).toLocaleDateString();
}

/** Maps a run/step status onto <StatusPill>'s fixed state vocabulary + label. */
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
      return { state: 'warning', label: 'Awaiting' };
    case 'stuck':
      return { state: 'warning', label: 'Stuck' };
    default:
      return { state: 'neutral', label: s };
  }
}


// ---------------------------------------------------------------------------
// Component
// ---------------------------------------------------------------------------

export default function PipelineRunsPanel({ pipelineId, onClose }: PipelineRunsPanelProps) {
  const people = usePeopleDirectory({ includeSelf: true });
  // platform-api's GET /api/images/:id sits under the app's global
  // `requireAuth`, and a bare <img> sends no bearer — so every thumbnail here
  // is a 401 in any deployment that authenticates. It looks fine locally only
  // because dev runs SKIP_AUTH=true. ui-components states the contract it
  // cannot keep on its own: "the URL must work with a bare <img> tag", which
  // makes resolving it the host's job.
  const getImageUrl = useAuthedImageUrl();

  const navigate = useNavigateWithIdentity();
  const [runs, setRuns] = useState<PipelineRun[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [selectedRunId, setSelectedRunId] = useState<string | null>(null);
  const [detailTab, setDetailTab] = useState<'details' | 'lineage'>('details');
  const [lineageEntries, setLineageEntries] = useState<ImageLineageEntry[]>([]);
  const [lineageLoading, setLineageLoading] = useState(false);
  const [compareMode, setCompareMode] = useState(false);
  const [comparePair, setComparePair] = useState<string[]>([]);
  const fetchedRef = useRef<string | null>(null);

  // Fetch runs from API
  const fetchRuns = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const response = await listPipelineRuns(pipelineId, { limit: 50 });
      setRuns(response.runs);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to load runs');
    } finally {
      setLoading(false);
    }
  }, [pipelineId]);

  // Fetch on mount and when pipelineId changes
  useEffect(() => {
    if (fetchedRef.current !== pipelineId) {
      fetchedRef.current = pipelineId;
      void fetchRuns();
    }
  }, [pipelineId, fetchRuns]);

  // Subscribe to WebSocket events for live updates
  useEventStream('*', useCallback((env: unknown) => {
    const { eventType, payload } = env as WildcardEvent;
    if (!payload || typeof payload !== 'object') return;
    const p = payload as { runId?: string; pipelineId?: string } & Record<string, unknown>;

    // Only handle events for this pipeline
    if (p.pipelineId && p.pipelineId !== pipelineId) return;

    switch (eventType) {
      case 'pipeline.run.started': {
        const ev = payload as {
          runId: string;
          pipelineId: string;
          triggeredBy: PipelineRun['triggeredBy'];
          at: string;
        };
        if (ev.pipelineId !== pipelineId) return;
        const newRun: PipelineRun = {
          id: ev.runId,
          pipelineId: ev.pipelineId,
          pipelineVersion: 0,
          status: 'running',
          triggeredBy: ev.triggeredBy,
          ownerNodeId: 'local',
          startedAt: ev.at,
          currentStepIds: [],
          steps: {},
          context: {},
        };
        setRuns((prev) => [newRun, ...prev.filter((r) => r.id !== ev.runId)]);
        break;
      }
      case 'pipeline.run.completed': {
        const ev = payload as { runId: string; at: string; durationMs: number };
        setRuns((prev) =>
          prev.map((r) =>
            r.id === ev.runId
              ? { ...r, status: 'completed' as RunStatus, completedAt: ev.at, durationMs: ev.durationMs }
              : r,
          ),
        );
        break;
      }
      case 'pipeline.run.failed': {
        const ev = payload as { runId: string; at: string; error: PipelineRun['error'] };
        setRuns((prev) =>
          prev.map((r) =>
            r.id === ev.runId
              ? { ...r, status: 'failed' as RunStatus, completedAt: ev.at, error: ev.error }
              : r,
          ),
        );
        break;
      }
      case 'pipeline.run.cancelled': {
        const ev = payload as { runId: string; at: string };
        setRuns((prev) =>
          prev.map((r) =>
            r.id === ev.runId
              ? { ...r, status: 'cancelled' as RunStatus, completedAt: ev.at }
              : r,
          ),
        );
        break;
      }
      default:
        break;
    }
  }, [pipelineId]));

  // Wave 11.5: copy-to-clipboard state for vision result JSON in detail view
  const [copyLabel, setCopyLabel] = useState<string>('📋 Copy JSON');
  const handleCopyOutput = useCallback((output: Record<string, unknown>) => {
    void navigator.clipboard.writeText(JSON.stringify(output, null, 2)).then(() => {
      setCopyLabel('Copied!');
      setTimeout(() => setCopyLabel('📋 Copy JSON'), 1000);
    });
  }, []);

  // Wave 11.6: aggregate cost across all runs
  const totalCostUsd = useMemo(() => {
    return runs.reduce((sum, run) => {
      // Sum vision step costs from steps map
      const visionStepCost = Object.values(run.steps).reduce((s, step) => {
        const v = step.vision;
        return s + (typeof v?.costUsd === 'number' ? v.costUsd : 0);
      }, 0);
      // Also include estimatedCostUsd from the run itself if set
      const runCost = typeof run.estimatedCostUsd === 'number' ? run.estimatedCostUsd : 0;
      return sum + (visionStepCost > 0 ? visionStepCost : runCost);
    }, 0);
  }, [runs]);

  // Detail view for a selected run
  const selectedRun = useMemo(
    () => runs.find((r) => r.id === selectedRunId) ?? null,
    [runs, selectedRunId],
  );

  // Detect whether the selected run has any image-producing steps.
  // Steps with an images[] array or a single imageId output qualify.
  const selectedRunHasImages = useMemo(() => {
    if (!selectedRun) return false;
    return Object.values(selectedRun.steps).some((step) => {
      const output = step.output as Record<string, unknown> | undefined;
      if (!output) return false;
      if (Array.isArray(output['images']) && (output['images'] as unknown[]).length > 0) return true;
      if (typeof output['imageId'] === 'string' && output['imageId']) return true;
      return false;
    });
  }, [selectedRun]);

  // Tab items for the detail overlay — Lineage tab only shown when the run
  // has image-producing steps.
  const detailTabItems = useMemo(
    () => [
      { id: 'details' as const, label: 'Details' },
      ...(selectedRunHasImages ? [{ id: 'lineage' as const, label: 'Lineage' }] : []),
    ],
    [selectedRunHasImages],
  );

  // Fetch lineage when the lineage tab is activated for a run.
  useEffect(() => {
    if (detailTab !== 'lineage' || !selectedRunId) return;
    setLineageLoading(true);
    void getRunImageLineage(pipelineId, selectedRunId).then((entries) => {
      setLineageEntries(entries);
      setLineageLoading(false);
    });
  }, [detailTab, selectedRunId, pipelineId]);

  // Reset tab to 'details' when a different run is selected.
  useEffect(() => {
    setDetailTab('details');
    setLineageEntries([]);
  }, [selectedRunId]);

  // Compare selection helpers
  const toggleCompareSelection = useCallback((runId: string) => {
    setComparePair((prev) => {
      if (prev.includes(runId)) return prev.filter((id) => id !== runId);
      if (prev.length >= 2) return [prev[1], runId];
      return [...prev, runId];
    });
  }, []);

  const handleCompare = useCallback(() => {
    if (comparePair.length !== 2) return;
    const [a, b] = comparePair;
    navigate(`/pipelines/${pipelineId}/compare?a=${a}&b=${b}`);
  }, [comparePair, navigate, pipelineId]);

  // ---- Render ----

  return (
    // Host (PipelineEditorPage's right sidebar) already draws its own
    // border-l/bg-surface chrome around this slot, so `border-l-0` here
    // avoids doubling that rule right at this panel's left edge — everything
    // else about InlinePanel's "fills a reserved sidebar slot" treatment
    // still applies.
    <InlinePanel data-testid="pipeline-runs-panel" className="relative flex-1 border-l-0">
      <Inline as="div" justify="between" align="center" gap="sm" className="shrink-0 border-b border-border px-4 py-3">
        <span className="text-sm font-bold text-text-primary">Run History</span>
        <Inline gap="sm" align="center">
          <Button
            type="button"
            variant={compareMode ? 'primary' : 'secondary'}
            size="sm"
            onClick={() => {
              setCompareMode(!compareMode);
              if (compareMode) setComparePair([]);
            }}
            data-testid="runs-panel-compare-toggle"
          >
            Compare
          </Button>
          <IconButton aria-label="Close runs panel" variant="ghost" size="sm" onClick={onClose}>
            x
          </IconButton>
        </Inline>
      </Inline>

      {/* Compare action bar — visible when in compare mode */}
      {compareMode && (
        <Inline
          as="div"
          justify="between"
          align="center"
          gap="sm"
          className="shrink-0 border-b border-border bg-surface-inset px-4 py-2"
          data-testid="runs-panel-compare-bar"
        >
          <span className="text-[11px] text-text-secondary">{comparePair.length}/2 selected</span>
          <Button
            type="button"
            variant={comparePair.length === 2 ? 'primary' : 'secondary'}
            size="sm"
            disabled={comparePair.length !== 2}
            onClick={handleCompare}
            data-testid="runs-panel-compare-action"
          >
            Compare
          </Button>
        </Inline>
      )}

      <div className="relative flex-1 min-h-0">
        {/* Run detail overlay */}
        {selectedRun && (
          <div className="absolute inset-0 z-[2] flex flex-col overflow-hidden bg-surface">
            <Inline gap="sm" align="center" className="shrink-0 border-b border-border px-4 py-2.5">
              <Button
                type="button"
                variant="link"
                onClick={() => setSelectedRunId(null)}
                className="h-auto p-0 text-[13px]"
              >
                &larr; Back
              </Button>
              <span className="font-mono text-xs text-text-tertiary">
                {selectedRun.id.slice(0, 12)}
              </span>
            </Inline>

            {/* Tab bar — Lineage tab only shown when the run has image-producing steps */}
            <Tabs
              items={detailTabItems}
              value={detailTab}
              onValueChange={(id) => setDetailTab(id as 'details' | 'lineage')}
              variant="underline"
              size="sm"
              aria-label="Run detail tabs"
              className="shrink-0"
            />

            {/* Lineage tab content */}
            <TabPanel id="lineage" when={detailTab} className="relative min-h-0 flex-1">
              {lineageLoading ? (
                <div className="flex h-full items-center justify-center">
                  <EmptyState size="sm" title="Loading lineage..." />
                </div>
              ) : lineageEntries.length === 0 ? (
                <div className="flex h-full items-center justify-center">
                  <EmptyState size="sm" title="No image artifacts for this run." />
                </div>
              ) : (
                <ImageLineageGraph entries={lineageEntries} />
              )}
            </TabPanel>

            {/* Details tab content */}
            <TabPanel id="details" when={detailTab} className="flex-1 overflow-y-auto p-4">
              <Stack gap="md">
                <DetailRow label="Status">
                  <StatusPill {...statusPillInfo(selectedRun.status)} />
                </DetailRow>
                <DetailRow label="Started">
                  {new Date(selectedRun.startedAt).toLocaleString()}
                </DetailRow>
                {selectedRun.completedAt && (
                  <DetailRow label="Completed">
                    {new Date(selectedRun.completedAt).toLocaleString()}
                  </DetailRow>
                )}
                <DetailRow label="Duration">
                  {formatDuration(selectedRun.durationMs)}
                </DetailRow>
                <DetailRow label="Triggered by">
                  {runRequesterLabel(selectedRun.triggeredBy, people)}
                </DetailRow>
                <DetailRow label="Trigger type">
                  {selectedRun.triggeredBy.triggerType}
                </DetailRow>
                {selectedRun.estimatedCostUsd != null && selectedRun.estimatedCostUsd > 0 && (
                  <DetailRow label="Est. Cost">
                    <span className={cn('font-semibold', costColorClass(selectedRun.estimatedCostUsd))}>
                      {formatCost(selectedRun.estimatedCostUsd)}
                    </span>
                    {selectedRun.estimatedCostUsd > 1.0 && (
                      <StatusPill state="warning" label="Budget Warning" size="sm" className="ml-1.5" />
                    )}
                  </DetailRow>
                )}
                {selectedRun.tokenUsage && Object.keys(selectedRun.tokenUsage).length > 0 && (
                  <div className="mt-2">
                    <SectionLabel as="div" className="mb-1.5">Cost Breakdown</SectionLabel>
                    {Object.entries(selectedRun.tokenUsage).map(([model, usage]) => (
                      <Inline key={model} align="center" gap="sm" className="py-[3px] text-[11px]">
                        <span className="min-w-[100px] font-mono text-text-secondary">
                          {model}
                        </span>
                        <span className="text-text-tertiary">
                          {usage.tokensIn.toLocaleString()} in / {usage.tokensOut.toLocaleString()} out
                        </span>
                      </Inline>
                    ))}
                  </div>
                )}
                {selectedRun.error && (
                  <div className="mt-2">
                    <SectionLabel as="div" className="mb-1 text-danger-fg">Error</SectionLabel>
                    <Card padding="none" className="rounded-md border-none bg-danger-bg px-2.5 py-2 text-xs text-danger-fg font-mono whitespace-pre-wrap break-words">
                      {selectedRun.error.message}
                      {selectedRun.error.nodeId && (
                        <div className="mt-1 text-[11px] text-danger-fg">
                          at node: {selectedRun.error.nodeId}
                        </div>
                      )}
                    </Card>
                  </div>
                )}
                {/* View full run detail page */}
                <Button
                  type="button"
                  variant="primary"
                  fullWidth
                  onClick={() => navigate(`/pipelines/${pipelineId}/runs/${selectedRun.id}`)}
                  data-testid="runs-panel-replay-btn"
                  className="mt-3"
                >
                  View Full Run
                </Button>
                {/* Steps summary */}
                {Object.keys(selectedRun.steps).length > 0 && (
                  <div className="mt-2">
                    <SectionLabel as="div" className="mb-1.5">
                      Steps ({Object.keys(selectedRun.steps).length})
                    </SectionLabel>
                    {Object.entries(selectedRun.steps).map(([stepId, step]) => {
                      const badge = statusPillInfo(step.status as RunStatus);
                      const output = step.output as Record<string, unknown> | undefined;
                      const llmResponse = output?.response as string | undefined;
                      return (
                        <div key={stepId} className="mb-2">
                          <Inline align="center" gap="sm" className="py-1 text-xs">
                            <StatusPill {...badge} size="sm" />
                            <span className="font-mono text-[11px] text-text-secondary">
                              {stepId.slice(0, 10)}
                            </span>
                            {step.durationMs != null && (
                              <span className="ml-auto text-[11px] text-text-tertiary">
                                {formatDuration(step.durationMs)}
                              </span>
                            )}
                          </Inline>
                          {/* Produced images grid — surfaces crop / adjust /
                              save artifacts from scatter-arm steps directly
                              in the history panel (matches StepThread). */}
                          {step.images && step.images.length > 0 && (
                            <Card padding="none" className="mt-1 flex flex-wrap gap-1.5 rounded-md border-border bg-surface-inset px-2 py-1.5">
                              {step.images.map((img) => (
                                <img
                                  key={img.imageId}
                                  src={getImageUrl(img.imageId)}
                                  alt={`Produced ${img.imageId}`}
                                  loading="lazy"
                                  title={img.bbox
                                    ? `${img.imageId} — [${img.bbox.x},${img.bbox.y} ${img.bbox.width}×${img.bbox.height}]`
                                    : `${img.imageId} — ${img.width}×${img.height}`}
                                  className="block h-[72px] w-24 rounded border border-border bg-surface object-cover"
                                />
                              ))}
                            </Card>
                          )}
                          {llmResponse && (
                            <Card padding="none" className="mt-1 max-h-40 overflow-y-auto rounded-md border-border bg-surface-inset px-2.5 py-2 text-xs leading-[1.5] text-text-primary whitespace-pre-wrap break-words">
                              {llmResponse}
                            </Card>
                          )}
                          {(() => {
                            if (!output || llmResponse) return null;
                            const kind = classifyStepOutput(output);
                            if (kind === 'judgment') {
                              return (
                                <div className="mt-1">
                                  <JudgmentResultViewer
                                    result={output as unknown as JudgmentResult}
                                    showRawText
                                  />
                                </div>
                              );
                            }
                            if (kind === 'vision') {
                              // Adapt our backend's VisionResult (which
                              // carries an `imageId` ref to the
                              // pipeline-images blob store) to the
                              // ui-components viewer's shape (which
                              // expects an `imageUrl`). Bytes are served
                              // from `GET /api/images/:imageId` by
                              // platform-api. The viewer also surfaces
                              // any `extracted` JSON keys it knows
                              // about (caption, tags, …) so structured
                              // output shows up alongside the freeform
                              // analysis when extract-mode pipelines run.
                              const visionLike = output as Record<string, unknown>;
                              const imageId = typeof visionLike.imageId === 'string' ? visionLike.imageId : null;
                              const extracted = (visionLike.extracted ?? {}) as Record<string, unknown>;
                              const adapted: VisionResult = {
                                ...(extracted as Record<string, unknown>),
                                ...(typeof visionLike.caption === 'string' ? { caption: visionLike.caption } : {}),
                                ...(typeof visionLike.rawModelText === 'string' ? { rawModelText: visionLike.rawModelText } : {}),
                                ...(imageId ? { imageUrl: getImageUrl(imageId) } : {}),
                              } as VisionResult;
                              return (
                                <div className="mt-1">
                                  {/* Wave 11.5: copy JSON button */}
                                  <Button
                                    type="button"
                                    variant="secondary"
                                    size="sm"
                                    onClick={() => handleCopyOutput(output)}
                                    className="mb-1 block"
                                  >
                                    {copyLabel}
                                  </Button>
                                  <VisionResultViewer
                                    result={adapted}
                                    showRawText={false}
                                  />
                                </div>
                              );
                            }
                            if (Object.keys(output).length === 0) return null;
                            return (
                              <Card padding="none" className="mt-1 max-h-[120px] overflow-y-auto rounded-md border-border bg-surface-inset px-2.5 py-1.5 font-mono text-[11px] text-text-secondary whitespace-pre-wrap break-words">
                                {JSON.stringify(output, null, 2)}
                              </Card>
                            );
                          })()}
                        </div>
                      );
                    })}
                  </div>
                )}
                {/* Raw JSON for debugging */}
                <div className="mt-3">
                  <Disclosure
                    data-testid="runs-panel-raw-json"
                    summary="Raw snapshot JSON"
                    summaryClassName="text-[11px] text-text-tertiary"
                    bodyClassName="border-t-0 p-0"
                  >
                    <Card padding="none" className="max-h-[300px] overflow-auto rounded-md border-border bg-surface-inset px-2.5 py-2 text-[10px] whitespace-pre-wrap break-all">
                      {JSON.stringify(selectedRun, null, 2)}
                    </Card>
                  </Disclosure>
                </div>
              </Stack>
            </TabPanel>
          </div>
        )}

        {/* Run list */}
        {loading && runs.length === 0 && (
          <EmptyState size="sm" title="Loading runs..." />
        )}

        {error && (
          <EmptyState
            size="sm"
            icon="⚠️"
            title={error}
            actionLabel="Retry"
            onAction={() => void fetchRuns()}
          />
        )}

        {!loading && !error && runs.length === 0 && (
          <EmptyState
            size="sm"
            title="No runs yet"
            description="Trigger this pipeline to see history here."
          />
        )}

        {runs.length > 0 && (
          <>
            {/* Wave 11.6: aggregate cost + run count header */}
            <Inline gap="xs" align="center" className="border-b border-border px-4 py-1.5 text-[11px] text-text-tertiary">
              <span>{runs.length} run{runs.length !== 1 ? 's' : ''}</span>
              {totalCostUsd > 0 && (
                <>
                  <span>·</span>
                  <span className={cn('font-semibold', costColorClass(totalCostUsd))}>
                    {formatCost(totalCostUsd)} total
                  </span>
                </>
              )}
            </Inline>
          </>
        )}
        {runs.length > 0 && (
          <ul className="m-0 flex-1 list-none overflow-y-auto p-0">
            {runs.map((run) => {
              const badge = statusPillInfo(run.status);
              const isCompareSelected = comparePair.includes(run.id);
              return (
                <li
                  key={run.id}
                  data-testid={`runs-panel-row-${run.id}`}
                  onClick={() => {
                    if (compareMode) {
                      toggleCompareSelection(run.id);
                    } else {
                      setSelectedRunId(run.id);
                    }
                  }}
                  className={cn(
                    'cursor-pointer border-b border-border px-4 py-2.5 transition-colors hover:bg-surface-hover',
                    isCompareSelected && 'bg-info-bg',
                  )}
                >
                  <Inline align="center" gap="sm">
                    {compareMode && (
                      <Checkbox
                        checked={isCompareSelected}
                        onChange={() => toggleCompareSelection(run.id)}
                        onClick={(e) => e.stopPropagation()}
                        data-testid={`runs-panel-compare-check-${run.id}`}
                        aria-label={`Select run ${run.id.slice(0, 8)} for comparison`}
                        className="shrink-0"
                      />
                    )}
                    <StatusPill {...badge} size="sm" />
                    <span className="font-mono text-xs text-text-secondary">
                      {run.id.slice(0, 8)}
                    </span>
                    <span className="ml-auto text-[11px] text-text-tertiary">
                      {relativeTime(run.startedAt)}
                    </span>
                  </Inline>
                  <Inline align="center" gap="sm" className="mt-1 text-[11px] text-text-tertiary">
                    <span>{formatDuration(run.durationMs)}</span>
                    {run.estimatedCostUsd != null && run.estimatedCostUsd > 0 && (
                      <span
                        className={cn('font-mono font-semibold', costColorClass(run.estimatedCostUsd))}
                        title={`Estimated cost: ${formatCost(run.estimatedCostUsd)}`}
                      >
                        {formatCost(run.estimatedCostUsd)}
                      </span>
                    )}
                    {run.estimatedCostUsd != null && run.estimatedCostUsd > 1.0 && (
                      <StatusPill state="warning" label="High Cost" size="sm" />
                    )}
                    <span className="ml-auto">{runRequesterLabel(run.triggeredBy, people)}</span>
                  </Inline>
                  {run.error && (
                    <div className="mt-1 overflow-hidden text-ellipsis whitespace-nowrap text-[11px] text-danger-fg">
                      {run.error.message}
                    </div>
                  )}
                </li>
              );
            })}
          </ul>
        )}
      </div>
    </InlinePanel>
  );
}

// ---------------------------------------------------------------------------
// Detail row helper
// ---------------------------------------------------------------------------

function DetailRow({ label, children }: { label: string; children: ReactNode }) {
  return (
    <Inline align="baseline" gap="sm">
      <SectionLabel className="min-w-[80px] normal-case tracking-normal text-[11px]">{label}</SectionLabel>
      <span className="text-[13px] text-text-primary">{children}</span>
    </Inline>
  );
}
