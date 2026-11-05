import { useRef, useState } from 'react';
import {
  Button,
  Chip,
  Checkbox,
  ConfirmDialog,
  IconButton,
  Inline,
  StatusPill,
  Table,
  TableBody,
  TableHead,
  TableRow,
  TableTd,
  TableTh,
  type CheckboxProps,
  type StatusPillState,
} from '@connorhoehn/ui-components/shared';
import type { ErrorCategory, PipelineRun, RunStatus } from '../../types/pipeline';
import { formatDuration } from './utils/formatTime';
import { statusChipVariant, errorCategoryTone } from './utils/statusColors';
import { countTotalRetries } from './runsUtils';
import { forceFail } from '../../api/pipelineRetry';
import { runRefusal } from '@connorhoehn/ui-components/pipelines';

/** `CheckboxModifiers` itself isn't part of the package's public barrel —
 * only `CheckboxProps` is — so it's recovered structurally from the
 * `onChange` signature rather than duplicated by hand. */
type CheckboxChangeModifiers = Parameters<CheckboxProps['onChange']>[1];

const ERROR_CATEGORY_SHORT: Record<ErrorCategory, string> = {
  LLMError: 'LLM',
  TimeoutError: 'Timeout',
  NetworkError: 'Network',
  ValidationError: 'Validation',
  RegistryConflict: 'Conflict',
  Refused: 'Refused',
  ModelAuth: 'Model sign-in',
  UnknownError: 'Unknown',
};

function relativeTime(iso: string): string {
  const d = Date.now() - new Date(iso).getTime();
  if (d < 60_000) return 'just now';
  if (d < 3_600_000) return `${Math.floor(d / 60_000)}m ago`;
  if (d < 86_400_000) return `${Math.floor(d / 3_600_000)}h ago`;
  if (d < 259_200_000) return `${Math.floor(d / 86_400_000)}d ago`;
  return new Date(iso).toLocaleDateString();
}

/** Maps a run status onto <StatusPill>'s fixed state vocabulary — mirrors
 * PipelineRunsPanel's `statusPillInfo` / PipelineRunDiff's `runStatusVariant`
 * mapping (including `pending`). The visible label still comes from
 * `statusChipVariant`, which already carries the copy ("Awaiting approval"
 * etc.) — this only supplies the color/state axis StatusPill needs. */
function runStatusVariant(s: RunStatus): StatusPillState {
  switch (s) {
    case 'completed':            return 'success';
    case 'rejected':              return 'error';
    case 'failed':                return 'error';
    case 'cancelled':             return 'neutral';
    case 'awaiting_approval':     return 'warning';
    case 'paused_at_breakpoint':  return 'warning';
    case 'stuck':                 return 'warning';
    case 'running':               return 'info';
    case 'pending':               return 'pending';
    default:                      return 'neutral';
  }
}

export interface RunsTableProps {
  filtered: PipelineRun[];
  selected: Set<string>;
  /** Called with the new full selection set after any selection change. */
  onSelectionChange: (next: Set<string>) => void;
  costByRunId: Record<string, string>;
  pipelineId: string;
  onNavigate: (path: string) => void;
  onOpenRetryModal: (run: PipelineRun) => void;
}

export default function RunsTable({
  filtered,
  selected,
  onSelectionChange,
  costByRunId,
  pipelineId,
  onNavigate,
  onOpenRetryModal,
}: RunsTableProps) {
  const lastClickedIdx = useRef<number | null>(null);
  const [forceFailError, setForceFailError] = useState<{ runId: string; message: string } | null>(null);
  // Hold the whole run, not just the id: the confirm needs its pipelineId to
  // fire the call, and its short id to say which run it is about to interrupt.
  const [pendingForceFail, setPendingForceFail] = useState<PipelineRun | null>(null);

  const runForceFail = async (run: PipelineRun) => {
    setPendingForceFail(null);
    setForceFailError(null);
    try {
      await forceFail(run.pipelineId, run.id);
    } catch (err) {
      setForceFailError({
        runId: run.id,
        message: err instanceof Error ? err.message : String(err),
      });
    }
  };

  const allSelected = filtered.length > 0 && filtered.every((r) => selected.has(r.id));
  const someSelected = !allSelected && filtered.some((r) => selected.has(r.id));

  const toggleHeaderCheckbox = () => {
    const next = new Set(selected);
    if (allSelected) {
      for (const r of filtered) next.delete(r.id);
    } else {
      for (const r of filtered) next.add(r.id);
    }
    onSelectionChange(next);
  };

  const handleRowCheckbox = (runId: string, rowIndex: number, modifiers: CheckboxChangeModifiers) => {
    const next = new Set(selected);
    const turnOn = !next.has(runId);
    if (modifiers.shiftKey && lastClickedIdx.current != null) {
      const lo = Math.min(lastClickedIdx.current, rowIndex);
      const hi = Math.max(lastClickedIdx.current, rowIndex);
      for (let i = lo; i <= hi; i++) {
        const r = filtered[i];
        if (!r) continue;
        if (turnOn) next.add(r.id);
        else next.delete(r.id);
      }
    } else if (turnOn) {
      next.add(runId);
    } else {
      next.delete(runId);
    }
    lastClickedIdx.current = rowIndex;
    onSelectionChange(next);
  };

  return (
    <>
      {forceFailError && (
        <Inline
          as="div"
          justify="between"
          align="start"
          gap="sm"
          role="alert"
          data-testid="force-fail-error"
          className="mb-2 rounded-md border border-warning-border bg-warning-bg px-3.5 py-2.5 text-[13px] text-warning-fg"
        >
          <span>
            <strong>Force-fail failed</strong> for run{' '}
            <code className="font-mono">{forceFailError.runId.slice(0, 8)}</code>:{' '}
            {forceFailError.message}
          </span>
          <IconButton
            aria-label="Dismiss force-fail error"
            data-testid="force-fail-error-dismiss"
            variant="ghost"
            size="sm"
            onClick={() => setForceFailError(null)}
          >
            ×
          </IconButton>
        </Inline>
      )}
      <Table className="border border-border rounded-lg bg-surface text-[13px]">
        <TableHead>
          <TableRow>
            <TableTh scope="col" className="w-6 px-3 py-2">
              <Checkbox
                data-testid="runs-select-all"
                aria-label="Select all visible runs"
                checked={allSelected}
                indeterminate={someSelected}
                onChange={toggleHeaderCheckbox}
              />
            </TableTh>
            {['Started', 'Status', 'Duration', 'Retries', 'Cost', 'Triggered by', 'Run ID', ''].map((h, i) => (
              <TableTh key={`${h}-${i}`} scope="col" className="px-3 py-2">
                {h}
              </TableTh>
            ))}
          </TableRow>
        </TableHead>
        <TableBody>
          {filtered.map((r, idx) => {
            const { label: statusLabel } = statusChipVariant(r.status);
            // Two ways a run reads as stuck, and they must stay OR'd. The status
            // itself is the newer signal (`RunStatus` now models `stuck`); the
            // `running` + `stuckAt` pair is what a run looks like when only the
            // timestamp has been folded in. Gating on `running` alone silently
            // removed both the badge and the force-fail button the moment the
            // status flipped — the operator's only escape hatch, gone.
            const isStuck = r.status === 'stuck' || (r.status === 'running' && !!r.stuckAt);
            const isSelected = selected.has(r.id);
            const retries = countTotalRetries(r);
            return (
              <TableRow
                key={r.id}
                data-testid={`run-card-${r.id}`}
                clickable
                className={isSelected ? 'bg-surface-hover' : undefined}
                onClick={() => onNavigate(`/pipelines/${pipelineId}/runs/${r.id}`)}
              >
                <TableTd className="w-6 px-3 py-2.5" onClick={(e) => e.stopPropagation()}>
                  <Checkbox
                    data-testid={`run-select-${r.id}`}
                    checked={isSelected}
                    onChange={(_checked, modifiers) => handleRowCheckbox(r.id, idx, modifiers)}
                    aria-label={`Select run ${r.id.slice(0, 8)}`}
                  />
                  {/* There used to be a SECOND checkbox here — the Compare
                      picker — rendered `opacity: 0; pointer-events: none` with
                      `tabIndex={-1}`. Its comment claimed it was "hidden but
                      keyboard-reachable"; it was reachable by nothing, so the
                      page's "⇄ Compare (0/2)" button could never be armed and
                      Compare was dead for every human who ever opened this page.
                      Compare now runs off THIS checkbox, via the bulk action
                      bar, at exactly two selected runs. */}
                </TableTd>
                <TableTd className="px-3 py-2.5 text-xs text-text-primary">
                  {relativeTime(r.startedAt)}
                </TableTd>
                <TableTd className="px-3 py-2.5 text-xs">
                  <StatusPill state={runStatusVariant(r.status)} label={statusLabel} size="sm" />
                  {/* The status pill already reads "Stuck" once the status has
                      flipped — only badge the run while the pill still says
                      "Running". */}
                  {isStuck && r.status !== 'stuck' && r.stuckAt && (
                    <Chip
                      tone="warning"
                      size="xs"
                      data-testid={`run-stuck-badge-${r.id}`}
                      title={`No pipeline events since ${new Date(r.stuckAt).toLocaleTimeString()}`}
                      className="ml-1.5"
                    >
                      Stuck
                    </Chip>
                  )}
                  {/* A rejected run is terminal but NOT a failure — name the
                      person who rejected it so the list explains itself. */}
                  {r.status === 'rejected' && r.rejection && (
                    <Chip
                      tone="danger"
                      size="xs"
                      data-testid={`run-rejected-by-${r.id}`}
                      title={
                        r.rejection.comment
                          ? `Rejected by ${r.rejection.userId}: ${r.rejection.comment}`
                          : `Rejected by ${r.rejection.userId}`
                      }
                      className="ml-1.5"
                    >
                      by {r.rejection.userId}
                    </Chip>
                  )}
                  {r.status === 'failed' && r.error?.errorCategory && (
                    <Chip
                      tone={errorCategoryTone(r.error.errorCategory)}
                      size="xs"
                      data-testid={`run-error-category-${r.id}`}
                      title={r.error.message}
                      className="ml-1.5"
                    >
                      {ERROR_CATEGORY_SHORT[r.error.errorCategory] ?? r.error.errorCategory}
                    </Chip>
                  )}
                </TableTd>
                <TableTd className="px-3 py-2.5 text-xs font-mono">
                  {formatDuration(r.durationMs)}
                </TableTd>
                {/* Hub#1287: total retries across all steps. */}
                <TableTd
                  className={`px-3 py-2.5 text-xs font-mono ${retries > 0 ? 'text-text-primary' : 'text-text-tertiary'}`}
                  data-testid={`run-retries-${r.id}`}
                  title={retries > 0 ? `${retries} retry attempts across this run` : 'No retries — every step succeeded on first attempt'}
                >
                  {retries > 0 ? `×${retries}` : '—'}
                </TableTd>
                <TableTd
                  className="px-3 py-2.5 text-xs font-mono"
                  data-testid={`run-cost-${r.id}`}
                >
                  {costByRunId[r.id] ?? '—'}
                </TableTd>
                <TableTd className="px-3 py-2.5 text-xs">
                  {r.triggeredBy.userId ?? r.triggeredBy.triggerType}
                </TableTd>
                <TableTd className="px-3 py-2.5 text-[11px] font-mono text-text-tertiary">
                  {r.id.slice(0, 8)}
                </TableTd>
                <TableTd className="px-3 py-2.5 text-right" onClick={(e) => e.stopPropagation()}>
                  {/* Hub#1285: Force-fail affordance for stuck runs. */}
                  {isStuck && (
                    <Button
                      type="button"
                      variant="ghost"
                      size="sm"
                      data-testid={`force-fail-${r.id}`}
                      onClick={(e) => {
                        e.stopPropagation();
                        setPendingForceFail(r);
                      }}
                      title="Force-fail this stuck run so you can retry from the stuck step"
                      className="mr-2 border-warning-border text-warning-fg"
                    >
                      ⚡ Force-fail
                    </Button>
                  )}
                  {/* Hub#1288: Retry-from-failed-step affordance — not for a
                      refused run, which would refuse the same way. */}
                  {r.status === 'failed' && r.error?.nodeId && r.error.nodeId !== 'unknown' && !runRefusal(r) && (
                    <Button
                      type="button"
                      variant="ghost"
                      size="sm"
                      data-testid={`retry-from-failed-step-${r.id}`}
                      onClick={(e) => { e.stopPropagation(); onOpenRetryModal(r); }}
                      title={`Retry from "${r.error.nodeId}" with the original upstream context`}
                      className="mr-2 border-caution-border text-caution-fg"
                    >
                      ↻ Retry from failed
                    </Button>
                  )}
                  <span className="text-xs text-primary">View →</span>
                </TableTd>
              </TableRow>
            );
          })}
        </TableBody>
      </Table>

      {/* Replaces a native confirm(): that dialog was origin-branded, unthemed,
          froze the tab, and had one line to explain an irreversible-looking
          action. 'caution' rather than 'destructive' because nothing already
          completed is discarded — the run is interrupted and stays retryable.
          Cancel is rendered first, so the modal's autofocus lands there. */}
      <ConfirmDialog
        open={pendingForceFail !== null}
        tone="caution"
        title={
          pendingForceFail
            ? `Force-fail stuck run ${pendingForceFail.id.slice(0, 8)}?`
            : undefined
        }
        body="The run is interrupted and marked failed. Completed steps keep their results, so you can retry from the step it is stuck on."
        confirmLabel="Force-fail run"
        cancelLabel="Leave it running"
        onConfirm={() => { if (pendingForceFail) void runForceFail(pendingForceFail); }}
        onCancel={() => setPendingForceFail(null)}
      />
    </>
  );
}
