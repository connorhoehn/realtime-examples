// frontend/src/components/pipelines/PendingApprovalsPage.tsx
//
// Cross-pipeline pending-approvals surface (PIPELINES_PLAN.md §18.20).
// Route: `/pipelines/approvals`.
//
// Lists every run currently blocked on an approval node (driven by the
// `pipeline.approval.requested` / `pipeline.approval.recorded` event stream;
// see `usePendingApprovalsState`). Approvers can approve / reject inline with
// an optional comment, or jump to the originating pipeline's canvas.
//
// Loading: 3 skeleton cards while the dashboard endpoint is in flight.
// Error:   red banner with retry.
// Empty:   friendly empty-state once load resolves with zero approvals.
//
// Migrated to ui-components composites + Tailwind token classes (repo
// CLAUDE.md frontend rule): PageHeader (title + pending-count Chip badge),
// Card (per-approval shell), Chip (approver pills), Textarea, Button, and
// InlineAlert (submit/load error banners — the built-in dismiss X has no
// data-testid of its own, so the Retry/Dismiss actions stay explicit
// Buttons inside the alert body to keep every existing data-testid).

import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useNavigateWithIdentity } from '../../utils/devIdentityLink';
import { usePipelineRuns } from './context/PipelineRunsContext';
import {
  usePendingApprovalsState,
  type PendingApproval,
} from './hooks/usePendingApprovals';
import { loadPipeline } from './persistence/pipelineStorage';
import { getPipelineRun } from '../../api/pipelineRuns';
import { PLATFORM_API_URL } from '../../utils/platformApi';
import {
  Button,
  Card,
  Chip,
  EmptyState,
  InlineAlert,
  PageHeader,
  SkeletonCard,
  Textarea,
} from '@connorhoehn/ui-components/shared';
import type { Approver, PipelineDefinition } from '../../types/pipeline';
import { platformAuthHeaders } from '../../api/platformAuth';

/** Values longer than this are wrapped in a collapsible <details>. Picked
 *  to comfortably show ~4-6 lines of plain text inline before clipping. */
const LONG_VALUE_THRESHOLD = 300;

/** Heuristic: looks like markdown / code (header, bold, fenced block). */
function looksMarkdown(value: string): boolean {
  return /\n#|\*\*|```/.test(value);
}

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

/** Human-readable elapsed time relative to now. */
function formatElapsed(iso: string): string {
  const then = new Date(iso).getTime();
  if (!Number.isFinite(then) || then <= 0) return '—';
  const sec = Math.floor((Date.now() - then) / 1000);
  if (sec < 10) return 'just now';
  if (sec < 60) return `${sec}s ago`;
  const min = Math.floor(sec / 60);
  if (min < 60) return `${min}m ago`;
  const hr = Math.floor(min / 60);
  if (hr < 24) return `${hr}h ago`;
  return `${Math.floor(hr / 24)}d ago`;
}

/** Last 6 chars of a runId — matches §18.20's runId tail convention. */
function runIdTail(id: string): string {
  return id.length <= 6 ? id : id.slice(-6);
}

/** Compact approver display: emoji + value. */
function ApproverChip({ approver, idx }: { approver: Approver; idx: number }) {
  const icon = approver.type === 'role' ? '🎖' : '👤';
  return (
    <Chip key={`${approver.type}:${approver.value}:${idx}`} tone="info" size="sm">
      <span aria-hidden>{icon}</span> {approver.value}
    </Chip>
  );
}

// ---------------------------------------------------------------------------
// Card
// ---------------------------------------------------------------------------

interface ApprovalCardData extends PendingApproval {
  pipelineName: string;
  runContext?: Record<string, unknown>;
  runSteps?: RunStepsData;
}

interface CardProps {
  row: ApprovalCardData;
  onSubmit: (decision: 'approve' | 'reject', comment: string) => void;
  onOpenPipeline: () => void;
}

interface RunStepsData {
  [stepId: string]: {
    /** Free-form per-node output. LLM nodes use `{ response, tokensIn, tokensOut }`. */
    output?: Record<string, unknown>;
    /** Pipeline node type (when known). Used to identify LLM steps. */
    type?: string;
    /** ISO timestamp the step completed — used to find the most recent LLM step. */
    completedAt?: string;
  };
}

/** Pull out the most recently-completed LLM step's response, if any. */
function findLatestLlmResponse(
  steps: RunStepsData | undefined,
): { stepId: string; response: string } | null {
  if (!steps) return null;
  let best: { stepId: string; response: string; key: string } | null = null;
  for (const [stepId, step] of Object.entries(steps)) {
    const out = step?.output;
    if (!out || typeof out !== 'object') continue;
    const response = (out as { response?: unknown }).response;
    if (typeof response !== 'string' || !response.trim()) continue;
    const isLlm = step.type === 'llm' || 'tokensIn' in (out as Record<string, unknown>);
    if (!isLlm) continue;
    // Pick the row with the latest completedAt; fall back to insertion order
    // (Object.entries preserves it) when timestamps are absent.
    const key = step.completedAt ?? '';
    if (!best || key >= best.key) {
      best = { stepId, response, key };
    }
  }
  return best ? { stepId: best.stepId, response: best.response } : null;
}

const CONTEXT_SKIP_KEYS = new Set([
  'steps', 'response', 'tokensIn', 'tokensOut',
  'result', 'ok', 'simulated', 'notificationId',
  'actionType', 'config',
]);

function extractReviewContext(
  ctx: Record<string, unknown> | undefined,
  steps?: RunStepsData,
  latestLlmStepId?: string,
): Array<{ label: string; value: string }> {
  const items: Array<{ label: string; value: string }> = [];
  const seen = new Set<string>();

  if (ctx) {
    for (const [key, val] of Object.entries(ctx)) {
      if (CONTEXT_SKIP_KEYS.has(key) || val == null || val === '') continue;
      if (typeof val === 'string') {
        if (seen.has(val)) continue;
        seen.add(val);
        items.push({ label: key, value: val });
      } else if (typeof val === 'object') {
        const serialized = JSON.stringify(val, null, 2);
        if (seen.has(serialized)) continue;
        seen.add(serialized);
        items.push({ label: key, value: serialized });
      }
    }
  }

  if (items.length === 0 && steps) {
    for (const [stepId, step] of Object.entries(steps)) {
      if (stepId === latestLlmStepId) continue;
      const out = step.output;
      if (!out) continue;
      for (const [key, val] of Object.entries(out)) {
        if (CONTEXT_SKIP_KEYS.has(key) || val == null || val === '') continue;
        if (typeof val === 'string' && val.trim()) {
          if (seen.has(val)) continue;
          seen.add(val);
          items.push({ label: key, value: val });
        }
      }
    }
  }

  return items;
}

/**
 * Parse a string that may contain fenced code blocks (```lang\n...\n```)
 * into segments of plain text and code. Renders code in a styled block.
 */
function renderWithCodeBlocks(text: string): React.ReactNode[] {
  const parts: React.ReactNode[] = [];
  const regex = /```[\w]*\n?([\s\S]*?)```/g;
  let lastIndex = 0;
  let match: RegExpExecArray | null;
  let key = 0;
  while ((match = regex.exec(text)) !== null) {
    if (match.index > lastIndex) {
      parts.push(<span key={key++}>{text.slice(lastIndex, match.index).trim()}</span>);
    }
    parts.push(
      <code
        key={key++}
        className="block bg-surface-inset border border-border rounded px-2.5 py-1.5 my-1 font-mono text-xs whitespace-pre-wrap break-words"
      >
        {match[1].trim()}
      </code>,
    );
    lastIndex = match.index + match[0].length;
  }
  if (lastIndex < text.length) {
    const tail = text.slice(lastIndex).trim();
    if (tail) parts.push(<span key={key++}>{tail}</span>);
  }
  return parts;
}

/**
 * Render a single review value. For long strings (>LONG_VALUE_THRESHOLD)
 * the value is wrapped in a `<details>` (default open) so approvers can
 * collapse it once they've skimmed. Markdown code fences are rendered as
 * styled code blocks.
 */
function ReviewValue({ value }: { value: string }) {
  const hasCodeBlocks = /```/.test(value);
  const monospace = !hasCodeBlocks && looksMarkdown(value);
  const valueClassName = `m-0 text-xs leading-relaxed text-text-primary whitespace-pre-wrap break-words max-h-[320px] overflow-auto ${
    monospace ? 'font-mono' : 'font-[inherit]'
  }`;

  const content = hasCodeBlocks ? (
    <div className={valueClassName}>{renderWithCodeBlocks(value)}</div>
  ) : (
    <pre className={valueClassName}>{value}</pre>
  );

  if (value.length > LONG_VALUE_THRESHOLD) {
    return (
      <details open>
        <summary className="text-[11px] font-medium text-text-secondary cursor-pointer mb-1">
          {`Show / collapse (${value.length} chars)`}
        </summary>
        {content}
      </details>
    );
  }
  return content;
}

function ApprovalCard({ row, onSubmit, onOpenPipeline }: CardProps) {
  const [comment, setComment] = useState('');

  const submit = useCallback(
    (decision: 'approve' | 'reject') => {
      onSubmit(decision, comment.trim());
      setComment('');
    },
    [comment, onSubmit],
  );

  const required = row.requiredCount ?? 1;
  const recorded = row.recordedCount ?? 0;
  const latestLlm = useMemo(() => findLatestLlmResponse(row.runSteps), [row.runSteps]);
  const reviewItems = useMemo(() => extractReviewContext(row.runContext, row.runSteps, latestLlm?.stepId), [row.runContext, row.runSteps, latestLlm]);

  return (
    <Card data-testid={`approval-card-${row.runId}`} padding="md" className="flex flex-col gap-3">
      <div className="flex items-center justify-between gap-3">
        <div className="flex items-center gap-2.5 min-w-0">
          <span className="text-lg" aria-hidden>✋</span>
          <div className="min-w-0">
            <Button
              type="button"
              variant="link"
              onClick={onOpenPipeline}
              data-testid={`open-pipeline-${row.pipelineId}`}
              title={row.pipelineName}
              className="block max-w-full truncate text-left text-sm font-semibold text-text-primary"
            >
              {row.pipelineName}
            </Button>
            <div className="font-mono text-[11px] text-text-tertiary">
              {row.stepName ? `${row.stepName} · ` : ''}run #{runIdTail(row.runId)}
              {row.requestedBy ? ` · requested by ${row.requestedBy}` : ''}
              {row.triggerType ? ` · ${row.triggerType}` : ''}
            </div>
          </div>
        </div>
        <span className="text-xs text-text-tertiary whitespace-nowrap">{formatElapsed(row.requestedAt)}</span>
      </div>

      {row.message ? (
        <div data-testid={`approval-message-${row.runId}`} className="text-[13px] text-text-secondary bg-surface-inset px-3 py-2 rounded-md leading-relaxed box-border">
          {row.message}
        </div>
      ) : null}

      {/* Highlight the latest LLM step's response — most likely the thing
          the approver actually wants to read. Renders ABOVE the generic
          context block so it's the first thing in eyeline. */}
      {latestLlm ? (
        <div
          data-testid={`approval-latest-llm-${row.runId}`}
          className="flex flex-col gap-1.5 px-3 py-2.5 bg-surface rounded-md border border-primary"
        >
          <div className="text-[11px] font-bold text-text-primary uppercase tracking-wide">
            Latest LLM step · {latestLlm.stepId.slice(0, 8)}
          </div>
          <ReviewValue value={latestLlm.response} />
        </div>
      ) : null}

      {/* What this gate is actually gating: the output of every step wired
          directly into it, resolved to node NAMES. Without this the approver
          had nothing but uuids and a banner saying no reviewable output
          existed. */}
      {row.upstream && row.upstream.length > 0 ? (
        <div data-testid={`approval-upstream-${row.runId}`} className="flex flex-col gap-1.5 px-3 py-2.5 bg-surface-inset rounded-md border border-border">
          <div className="text-[11px] font-semibold text-text-tertiary uppercase tracking-wide">Awaiting review</div>
          {row.upstream.map((step) => (
            <div key={step.stepId} className="flex flex-col gap-0.5">
              <div className="text-[11px] font-medium text-text-secondary">
                {step.name} · {step.type}
                {step.status ? ` · ${step.status}` : ''}
              </div>
              {step.output === undefined ||
              (typeof step.output === 'object' &&
                step.output !== null &&
                Object.keys(step.output as Record<string, unknown>).length === 0) ? (
                <pre className="m-0 text-xs leading-relaxed text-text-primary whitespace-pre-wrap break-words font-[inherit] max-h-[320px] overflow-auto">(no output)</pre>
              ) : (
                <ReviewValue
                  value={
                    // A step's output is arbitrary JSON, but ReviewValue
                    // renders text. Serialize non-strings rather than
                    // handing it an object — an approver needs to SEE what
                    // they are approving, and `[object Object]` is worse
                    // than no panel at all.
                    typeof step.output === 'string'
                      ? step.output
                      : JSON.stringify(step.output, null, 2)
                  }
                />
              )}
            </div>
          ))}
        </div>
      ) : null}

      <div className="flex flex-col gap-1.5 px-3 py-2.5 bg-surface-inset rounded-md border border-border">
        <div className="text-[11px] font-semibold text-text-tertiary uppercase tracking-wide">
          {reviewItems.length > 0 ? 'Context' : 'Run details'}
        </div>
        {reviewItems.length > 0 ? (
          reviewItems.map(({ label, value }) => (
            <div key={label} className="flex flex-col gap-0.5">
              <div className="text-[11px] font-medium text-text-secondary">{label}</div>
              <ReviewValue value={value} />
            </div>
          ))
        ) : (
          <>
            <div className="flex flex-col gap-0.5">
              <div className="text-[11px] font-medium text-text-secondary">Run</div>
              <pre className="m-0 text-xs leading-relaxed text-text-primary whitespace-pre-wrap break-words font-[inherit] max-h-[320px] overflow-auto">{row.runId}</pre>
            </div>
            <div className="flex flex-col gap-0.5">
              <div className="text-[11px] font-medium text-text-secondary">Step</div>
              <pre className="m-0 text-xs leading-relaxed text-text-primary whitespace-pre-wrap break-words font-[inherit] max-h-[320px] overflow-auto">
                {row.stepName ? `${row.stepName} (${row.stepId})` : row.stepId}
              </pre>
            </div>
            <div className="flex flex-col gap-0.5">
              <div className="text-[11px] font-medium text-text-secondary">Status</div>
              <pre className="m-0 text-xs leading-relaxed text-text-primary whitespace-pre-wrap break-words font-[inherit] max-h-[320px] overflow-auto">
                Awaiting your approval — upstream steps haven't produced reviewable output yet
                (or this approval node runs in parallel with them).
              </pre>
            </div>
          </>
        )}
      </div>

      <div className="flex flex-wrap gap-1.5 items-center">
        <span className="text-[11px] text-text-tertiary mr-1">Approvers:</span>
        {row.approvers.length === 0 ? (
          <span className="text-[11px] text-text-tertiary mr-1">(anyone)</span>
        ) : (
          row.approvers.map((a, i) => <ApproverChip approver={a} idx={i} key={i} />)
        )}
        {required > 1 ? (
          <span className="text-[11px] text-text-tertiary ml-1">({recorded}/{required} approvals)</span>
        ) : null}
      </div>

      <Textarea
        data-testid={`approval-comment-${row.runId}`}
        value={comment}
        onChange={(e) => setComment(e.target.value)}
        placeholder="Optional comment…"
        rows={2}
      />

      <div className="flex gap-2 justify-end">
        <Button data-testid={`reject-${row.runId}`} variant="danger-solid" size="sm" onClick={() => submit('reject')}>
          Reject
        </Button>
        <Button data-testid={`approve-${row.runId}`} variant="success" size="sm" onClick={() => submit('approve')}>
          Approve
        </Button>
      </div>
    </Card>
  );
}

// ---------------------------------------------------------------------------
// Page
// ---------------------------------------------------------------------------

export default function PendingApprovalsPage() {
  const navigate = useNavigateWithIdentity();
  const { approvals, isLoading, error, retry } = usePendingApprovalsState();
  const { resolveApproval, runs: liveRuns } = usePipelineRuns();

  // Optimistically removed (runId, stepId) keys — entries here are filtered
  // out of the rendered list. Cleared once the matching `recorded` event
  // arrives and the hook drops them naturally.
  /**
   * Why the last decision did not reach the server, or null.
   *
   * Survives the navigate() below because this page stays mounted behind the
   * run view in the router, and the banner is the only trace an operator gets
   * that their approval did not land.
   */
  const [submitError, setSubmitError] = useState<string | null>(null);
  const [optimisticRemoved, setOptimisticRemoved] = useState<Set<string>>(
    () => new Set(),
  );

  // When the hook removes an approval (because the `recorded` event arrived),
  // drop the matching optimistic-removal key so the Set doesn't grow without
  // bound. We compare against the live approvals' keys.
  useEffect(() => {
    if (optimisticRemoved.size === 0) return;
    const liveKeys = new Set(approvals.map((a) => `${a.runId}::${a.stepId}`));
    let changed = false;
    const next = new Set(optimisticRemoved);
    for (const key of optimisticRemoved) {
      if (!liveKeys.has(key)) {
        next.delete(key);
        changed = true;
      }
    }
    if (changed) setOptimisticRemoved(next);
  }, [approvals, optimisticRemoved]);

  // Fetch run data from the API for each pending approval so the card
  // can display what's being reviewed (trigger input + LLM responses).
  // Skipped when the queue endpoint already supplied `runContext` / `runSteps`
  // (the new fast path enriched server-side in pipelineTriggers.ts) — the
  // per-row fetch only runs as a fallback for older bridges or event-stream-
  // derived rows that arrive without the enrichment fields.
  const [fetchedRuns, setFetchedRuns] = useState<Record<string, { context?: Record<string, unknown>; steps?: RunStepsData }>>({});
  const fetchedIdsRef = useRef<Set<string>>(new Set());

  useEffect(() => {
    for (const item of approvals) {
      // Server-supplied snapshot? Skip the per-row round-trip.
      if (item.runContext || item.runSteps) continue;
      if (fetchedIdsRef.current.has(item.runId)) continue;
      fetchedIdsRef.current.add(item.runId);
      getPipelineRun(item.pipelineId, item.runId).then((run) => {
        if (!run) return;
        setFetchedRuns((prev) => ({
          ...prev,
          [item.runId]: { context: run.context, steps: run.steps as unknown as RunStepsData },
        }));
      });
    }
  }, [approvals]);

  const rows: ApprovalCardData[] = useMemo(() => {
    const defCache = new Map<string, PipelineDefinition | null>();
    const out: ApprovalCardData[] = [];
    for (const item of approvals) {
      const key = `${item.runId}::${item.stepId}`;
      if (optimisticRemoved.has(key)) continue;

      let def = defCache.get(item.pipelineId);
      if (def === undefined) {
        def = loadPipeline(item.pipelineId);
        defCache.set(item.pipelineId, def);
      }
      // API-supplied name first: it comes from the run's definition SNAPSHOT
      // and is present for every pipeline. `loadPipeline` only knows pipelines
      // this browser has opened in the editor, which is why the queue used to
      // render "Pipeline 4d8bb9fe" for anything built via the API.
      const pipelineName =
        item.pipelineName ??
        def?.name ??
        (item.pipelineId
          ? `Pipeline ${item.pipelineId.slice(0, 8)}`
          : 'Unknown pipeline');
      // Source priority: API-enriched fields → per-row fetched fallback →
      // live PipelineRunsContext.
      const runContext =
        item.runContext ??
        fetchedRuns[item.runId]?.context ??
        liveRuns[item.runId]?.context;
      const runSteps =
        (item.runSteps as RunStepsData | undefined) ??
        fetchedRuns[item.runId]?.steps;
      out.push({ ...item, pipelineName, runContext, runSteps });
    }
    return out;
  }, [approvals, optimisticRemoved, liveRuns, fetchedRuns]);

  const handleSubmit = useCallback(
    (
      pipelineId: string,
      runId: string,
      stepId: string,
      decision: 'approve' | 'reject',
      comment: string,
    ) => {
      // Optimistic local update so the card disappears immediately.
      resolveApproval(runId, stepId, decision, comment || undefined);
      setOptimisticRemoved((prev) => {
        const next = new Set(prev);
        next.add(`${runId}::${stepId}`);
        return next;
      });

      // Authoritative path: POST to /api/pipelines/:runId/approvals.
      // The pre-existing resolveApproval() above was a WebSocket command that
      // the gateway doesn't bridge through to platform-api's PipelineModule —
      // approvals never actually persisted.
      //
      // This used to be fire-and-forget with a console.error, which missed the
      // failures that matter twice over: `fetch` only REJECTS on a network
      // fault, so a 4xx or 5xx from the server went completely unnoticed, and
      // the old comment's reassurance — "the optimistic card snaps back via the
      // next refresh" — could not help someone who was navigated away from the
      // list a line later. A decision on someone else's work is not a thing to
      // lose quietly: this is the human gate on an agent's run.
      void fetch(`${PLATFORM_API_URL}/api/pipelines/${encodeURIComponent(runId)}/approvals`, {
        method: 'POST',
        credentials: 'same-origin',
        headers: platformAuthHeaders({ 'Content-Type': 'application/json' }),
        body: JSON.stringify({ stepId, decision, ...(comment ? { comment } : {}) }),
      })
        .then(async (res) => {
          if (res.ok) return;
          const detail = await res.text().catch(() => '');
          throw new Error(
            `${res.status}${detail ? ` — ${detail.slice(0, 200)}` : ''}`,
          );
        })
        .catch((err: unknown) => {
          console.error('[approvals] POST failed', err);
          // Put the card back: the approval is still pending, whatever the
          // optimistic update said.
          setOptimisticRemoved((prev) => {
            const next = new Set(prev);
            next.delete(`${runId}::${stepId}`);
            return next;
          });
          setSubmitError(
            `That ${decision === 'approve' ? 'approval' : 'rejection'} was not recorded — ${
              err instanceof Error ? err.message : 'the server did not accept it'
            }. The step is still waiting for a decision.`,
          );
        });

      navigate(`/pipelines/${pipelineId}/runs/${runId}`);
    },
    [resolveApproval, navigate],
  );

  const count = rows.length;

  return (
    <div data-testid="pending-approvals-page" className="flex flex-col h-full overflow-hidden bg-surface-inset">
      <PageHeader
        title="Pending approvals"
        badge={
          <Chip data-testid="pending-count" tone={count > 0 ? 'warning' : 'neutral'} size="sm">
            {count}
          </Chip>
        }
      />

      <div className="flex-1 overflow-y-auto p-5">
        {/* A decision that did not reach the server. Above the load error
            because it is about something the operator just did, not about the
            list failing to arrive. */}
        {submitError ? (
          <InlineAlert tone="error" data-testid="approvals-submit-error" className="mb-4">
            <div className="flex items-center justify-between gap-3 text-[13px] font-medium">
              <span>{submitError}</span>
              <Button data-testid="approvals-submit-error-dismiss" variant="secondary" size="sm" onClick={() => setSubmitError(null)}>
                Dismiss
              </Button>
            </div>
          </InlineAlert>
        ) : null}

        {error ? (
          <InlineAlert tone="error" data-testid="approvals-error" className="mb-4">
            <div className="flex items-center justify-between gap-3 text-[13px] font-medium">
              <span>Couldn't load pending approvals. Try again.</span>
              <Button data-testid="approvals-retry" variant="secondary" size="sm" onClick={retry}>
                Retry
              </Button>
            </div>
          </InlineAlert>
        ) : null}

        {isLoading && count === 0 ? (
          <div data-testid="approvals-loading" className="flex flex-col gap-3 max-w-[680px] mx-auto">
            <SkeletonCard height={140} />
            <SkeletonCard height={140} />
            <SkeletonCard height={140} />
          </div>
        ) : count === 0 && !error ? (
          <EmptyState
            icon="✋"
            title="No pending approvals"
            body="When a pipeline reaches an approval step, it'll show up here."
            testId="approvals-empty"
          />
        ) : (
          <div data-testid="approvals-list" className="flex flex-col gap-3 max-w-[680px] mx-auto">
            {rows.map((row) => (
              <ApprovalCard
                key={`${row.runId}:${row.stepId}`}
                row={row}
                onOpenPipeline={() => navigate(`/pipelines/${row.pipelineId}`)}
                onSubmit={(decision, comment) =>
                  handleSubmit(row.pipelineId, row.runId, row.stepId, decision, comment)
                }
              />
            ))}
          </div>
        )}
      </div>
    </div>
  );
}
