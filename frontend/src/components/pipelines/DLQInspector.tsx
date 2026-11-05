// frontend/src/components/pipelines/DLQInspector.tsx
//
// Dead Letter Queue inspector. Lists failed pipeline events with filtering by
// error kind, an expandable detail row per entry, and redrive/purge actions.
// Mounted at /pipelines/dlq; reached from the Pipelines page toolbar.
//
// A failed pipeline run is filed as a `pipeline:run:retrigger` entry whose
// payload names the pipeline, the failed run and the step that threw. Those
// rows get a "Failing step" cell, a link to the failed run, and — after a
// redrive — a toast naming the NEW run once the original records
// `redrivenBy` (the redriven run starts asynchronously, so it is polled).

import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Link, useNavigate } from 'react-router';
import {
  Banner,
  Button,
  Checkbox,
  Chip,
  CodeBlock,
  ConfirmDialog,
  EmptyState,
  LoadingState,
  PageHeader,
  SearchInput,
  Select,
  Table,
  TableBody,
  TableHead,
  TableRow,
  TableTd,
  TableTh,
  Toolbar,
} from '@connorhoehn/ui-components/shared';
import {
  awaitRedrivenBy,
  getRunRedrivenBy,
  listDLQEntries,
  purgeDLQEntries,
  redriveDLQEntries,
  runRetriggerPayload,
} from '../../api/pipelineDLQ';
import type { DLQEntry } from '../../api/pipelineDLQ';
import { useToast } from '@connorhoehn/ui-components/shared';

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

function relativeTime(iso: string): string {
  const t = new Date(iso).getTime();
  if (!Number.isFinite(t)) return 'unknown';
  const d = Date.now() - t;
  if (d < 0) return 'just now';
  if (d < 60_000) return `${Math.floor(d / 1000)}s ago`;
  if (d < 3_600_000) return `${Math.floor(d / 60_000)}m ago`;
  if (d < 86_400_000) return `${Math.floor(d / 3_600_000)}h ago`;
  return `${Math.floor(d / 86_400_000)}d ago`;
}

function truncate(s: string, max: number): string {
  if (s.length <= max) return s;
  return s.slice(0, max) + '...';
}

function prettyJson(value: unknown): string {
  try {
    return JSON.stringify(value ?? null, null, 2);
  } catch {
    return String(value);
  }
}

/** Distinct error kinds from entries, for the filter dropdown. */
function extractErrorKinds(entries: DLQEntry[]): string[] {
  const kinds = new Set<string>();
  for (const e of entries) {
    if (e.errorKind) kinds.add(e.errorKind);
  }
  return Array.from(kinds).sort();
}

function runPath(pipelineId: string, runId: string): string {
  return `/pipelines/${encodeURIComponent(pipelineId)}/runs/${encodeURIComponent(runId)}`;
}

const plural = (n: number) => (n === 1 ? 'entry' : 'entries');

// ---------------------------------------------------------------------------
// Detail row
// ---------------------------------------------------------------------------

function DLQEntryDetail({ entry }: { entry: DLQEntry }) {
  const run = runRetriggerPayload(entry);
  return (
    <div className="flex flex-col gap-3 py-1" data-testid={`dlq-detail-${entry.id}`}>
      <div className="flex flex-col gap-1">
        <span className="text-xs font-semibold uppercase tracking-wide text-text-tertiary">Error</span>
        <p className="m-0 whitespace-pre-wrap break-words font-mono text-xs text-danger-fg" data-testid="dlq-detail-error">
          {run?.error?.message ?? entry.lastError}
        </p>
      </div>
      {run && (
        <div className="flex flex-wrap items-center gap-x-4 gap-y-1 text-xs text-text-secondary">
          <span>
            Pipeline <span className="font-mono text-text-primary">{run.pipelineId}</span>
          </span>
          {run.error?.nodeId && (
            <span>
              Failing step <span className="font-mono text-text-primary">{run.error.nodeId}</span>
            </span>
          )}
          <Link
            to={runPath(run.pipelineId, run.failedRunId)}
            className="font-mono text-accent-fg underline-offset-2 hover:underline"
            data-testid="dlq-detail-run-link"
          >
            Failed run {run.failedRunId}
          </Link>
        </div>
      )}
      <div className="flex flex-col gap-1">
        <span className="text-xs font-semibold uppercase tracking-wide text-text-tertiary">
          {run ? 'Trigger payload' : 'Payload'}
        </span>
        <CodeBlock
          language="json"
          code={prettyJson(run ? run.triggerPayload ?? {} : entry.payload)}
          data-testid="dlq-detail-payload"
          ariaLabel="Trigger payload"
        />
      </div>
      <div className="text-xs text-text-tertiary">
        Entry <span className="font-mono">{entry.id}</span>
      </div>
    </div>
  );
}

// ---------------------------------------------------------------------------
// Component
// ---------------------------------------------------------------------------

export default function DLQInspector() {
  const navigate = useNavigate();
  const { toast } = useToast();

  const [entries, setEntries] = useState<DLQEntry[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [cursor, setCursor] = useState<string | undefined>(undefined);
  const [hasMore, setHasMore] = useState(false);

  // Filter state
  const [filterKind, setFilterKind] = useState<string>('');
  const [filterText, setFilterText] = useState('');

  // Selection state for bulk actions
  const [selected, setSelected] = useState<Set<string>>(new Set());

  // Expanded detail rows
  const [expanded, setExpanded] = useState<Set<string>>(new Set());

  // Purge confirmation modal
  const [purgeTarget, setPurgeTarget] = useState<string[] | null>(null);

  // Auto-refresh interval
  const refreshRef = useRef<ReturnType<typeof setInterval> | null>(null);

  // ── Fetch ─────────────────────────────────────────────────────────────

  const fetchEntries = useCallback(async (append = false) => {
    try {
      if (!append) setLoading(true);
      setError(null);
      const res = await listDLQEntries({
        limit: 100,
        cursor: append ? cursor : undefined,
        errorKind: filterKind || undefined,
      });
      if (append) {
        setEntries((prev) => [...prev, ...res.items]);
      } else {
        setEntries(res.items);
      }
      setCursor(res.nextCursor);
      setHasMore(!!res.nextCursor);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setLoading(false);
    }
  }, [cursor, filterKind]);

  // Initial load + reload on filter change
  useEffect(() => {
    void fetchEntries(false);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [filterKind]);

  // Auto-refresh every 15s
  useEffect(() => {
    refreshRef.current = setInterval(() => {
      void fetchEntries(false);
    }, 15_000);
    return () => {
      if (refreshRef.current) clearInterval(refreshRef.current);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [filterKind]);

  // ── Derived state ─────────────────────────────────────────────────────

  const errorKinds = useMemo(() => extractErrorKinds(entries), [entries]);

  const kindOptions = useMemo(
    () => [{ value: '', label: 'All error kinds' }, ...errorKinds.map((k) => ({ value: k, label: k }))],
    [errorKinds],
  );

  // Client-side text filter (regex on lastError / event type / failing step)
  const filtered = useMemo(() => {
    if (!filterText.trim()) return entries;
    const haystack = (e: DLQEntry) => {
      const run = runRetriggerPayload(e);
      return [e.lastError, e.eventType, run?.pipelineId ?? '', run?.error?.nodeId ?? ''];
    };
    try {
      const re = new RegExp(filterText, 'i');
      return entries.filter((e) => haystack(e).some((s) => re.test(s)));
    } catch {
      // Invalid regex — fall back to substring match
      const lower = filterText.toLowerCase();
      return entries.filter((e) => haystack(e).some((s) => s.toLowerCase().includes(lower)));
    }
  }, [entries, filterText]);

  // Sort oldest first by default
  const sorted = useMemo(() => {
    return [...filtered].sort(
      (a, b) => new Date(a.failedAt).getTime() - new Date(b.failedAt).getTime(),
    );
  }, [filtered]);

  const byId = useMemo(() => new Map(entries.map((e) => [e.id, e])), [entries]);

  const purgeEntries = useMemo(
    () => (purgeTarget ?? []).map((id) => byId.get(id)).filter((e): e is DLQEntry => !!e),
    [purgeTarget, byId],
  );

  // ── Actions ───────────────────────────────────────────────────────────

  const handleRedrive = useCallback(async (ids: string[]) => {
    // When exactly one failed-run entry is being redriven, remember how many
    // redrives its original run already had so the follow-up can spot the
    // one this click starts.
    const runs = ids
      .map((id) => byId.get(id))
      .map((e) => (e ? runRetriggerPayload(e) : null))
      .filter((r): r is NonNullable<typeof r> => r !== null);
    const followUp = runs.length === 1 ? runs[0] : null;
    let priorCount = 0;
    if (followUp) {
      priorCount = (await getRunRedrivenBy(followUp.pipelineId, followUp.failedRunId).catch(() => [])).length;
    }

    try {
      const res = await redriveDLQEntries(ids, { resetAttempts: true });
      const count = res.redriven;
      toast(`Redrove ${count} ${plural(count)}`, { type: count > 0 ? 'success' : 'warning' });
      if (res.failed.length > 0) {
        const detail = res.failed.map((f) => `${f.id} (${f.reason})`).join(', ');
        toast(`${res.failed.length} could not be redriven: ${detail}`, { type: 'error' });
      }
      setSelected(new Set());
      void fetchEntries(false);

      if (followUp && count > 0) {
        const { pipelineId, failedRunId } = followUp;
        void awaitRedrivenBy(pipelineId, failedRunId, priorCount).then((newRunId) => {
          if (!newRunId) return;
          toast(`Redriven — run ${newRunId}`, {
            type: 'success',
            actionLabel: 'Open run',
            onAction: () => navigate(runPath(pipelineId, newRunId)),
          });
        });
      }
    } catch (err) {
      toast(`Redrive failed: ${err instanceof Error ? err.message : String(err)}`, { type: 'error' });
    }
  }, [byId, toast, fetchEntries, navigate]);

  const handlePurgeConfirm = useCallback(async () => {
    if (!purgeTarget) return;
    try {
      const res = await purgeDLQEntries(purgeTarget);
      toast(`Purged ${res.purged} ${plural(res.purged)}`, { type: 'success' });
      setSelected(new Set());
      setPurgeTarget(null);
      void fetchEntries(false);
    } catch (err) {
      toast(`Purge failed: ${err instanceof Error ? err.message : String(err)}`, { type: 'error' });
      setPurgeTarget(null);
    }
  }, [purgeTarget, toast, fetchEntries]);

  const toggleSelect = useCallback((id: string) => {
    setSelected((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  }, []);

  const toggleSelectAll = useCallback(() => {
    if (selected.size === sorted.length) {
      setSelected(new Set());
    } else {
      setSelected(new Set(sorted.map((e) => e.id)));
    }
  }, [selected, sorted]);

  const toggleExpanded = useCallback((id: string) => {
    setExpanded((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  }, []);

  // ── Render ────────────────────────────────────────────────────────────

  const allSelected = sorted.length > 0 && selected.size === sorted.length;
  const COLUMNS = 9;

  return (
    <div data-testid="dlq-page" className="flex h-full flex-col gap-4 overflow-y-auto p-6">
      <PageHeader
        title="Dead Letter Queue"
        description="Pipeline events whose subscribers kept failing. Redrive re-publishes an entry; a failed run is retried as a new run of the same pipeline."
        back={{ label: 'Pipelines', to: '/pipelines' }}
        badge={
          <Chip tone="danger" size="sm" data-testid="dlq-depth-badge">
            {entries.length}
          </Chip>
        }
        actions={
          <Button variant="ghost" size="sm" onClick={() => void fetchEntries(false)} data-testid="dlq-refresh">
            Refresh
          </Button>
        }
      />

      <Toolbar
        aria-label="Dead letter queue filters"
        wrap
        end={
          selected.size > 0 ? (
            <>
              <span className="text-xs text-text-secondary">{selected.size} selected</span>
              <Button
                variant="primary"
                size="sm"
                onClick={() => void handleRedrive(Array.from(selected))}
                data-testid="dlq-bulk-redrive"
              >
                Redrive Selected
              </Button>
              <Button
                variant="danger"
                size="sm"
                onClick={() => setPurgeTarget(Array.from(selected))}
                data-testid="dlq-bulk-purge"
              >
                Purge Selected
              </Button>
            </>
          ) : sorted.length > 0 ? (
            <Button
              variant="primary"
              size="sm"
              onClick={() => void handleRedrive(sorted.map((e) => e.id))}
              data-testid="dlq-redrive-all"
            >
              Redrive All ({sorted.length})
            </Button>
          ) : null
        }
      >
        <SearchInput
          value={filterText}
          onChange={setFilterText}
          placeholder="Filter by error, event type or step..."
          aria-label="Filter entries"
          className="w-72"
          data-testid="dlq-filter-text"
        />
        <Select
          aria-label="Error kind"
          size="sm"
          value={filterKind}
          options={kindOptions}
          onChange={(e) => setFilterKind(e.target.value)}
          data-testid="dlq-filter-kind"
        />
      </Toolbar>

      {error && (
        <Banner variant="error" data-testid="dlq-error">
          {error}
        </Banner>
      )}

      {loading && entries.length === 0 && (
        <LoadingState label="Loading DLQ entries..." testId="dlq-loading" />
      )}

      {!loading && entries.length === 0 && !error && (
        <EmptyState
          title="No dead-letter entries."
          body="Failed events will appear here when pipeline subscribers throw errors."
          testId="dlq-empty"
        />
      )}

      {sorted.length > 0 && (
        <>
          <Table data-testid="dlq-table">
            <TableHead>
              <TableRow>
                <TableTh className="w-8">
                  <Checkbox
                    checked={allSelected}
                    indeterminate={selected.size > 0 && !allSelected}
                    onChange={toggleSelectAll}
                    aria-label="Select all"
                  />
                </TableTh>
                <TableTh>Event Type</TableTh>
                <TableTh>Failing step</TableTh>
                <TableTh>Error</TableTh>
                <TableTh>Kind</TableTh>
                <TableTh className="text-center">Attempts</TableTh>
                <TableTh>Failed</TableTh>
                <TableTh aria-label="Details" />
                <TableTh aria-label="Actions" />
              </TableRow>
            </TableHead>
            <TableBody>
              {sorted.map((entry) => {
                const run = runRetriggerPayload(entry);
                const isOpen = expanded.has(entry.id);
                return [
                  <TableRow key={entry.id} data-testid={`dlq-row-${entry.id}`}>
                    <TableTd>
                      <Checkbox
                        checked={selected.has(entry.id)}
                        onChange={() => toggleSelect(entry.id)}
                        aria-label={`Select ${entry.id}`}
                      />
                    </TableTd>
                    <TableTd>
                      <div className="flex flex-col gap-1">
                        <Chip mono size="xs" tone="neutral" data-testid="dlq-event-type">
                          {entry.eventType || 'unknown'}
                        </Chip>
                        {run && (
                          <span className="font-mono text-xs text-text-secondary" data-testid="dlq-pipeline-id">
                            {run.pipelineId}
                          </span>
                        )}
                      </div>
                    </TableTd>
                    <TableTd>
                      {run?.error?.nodeId ? (
                        <span className="font-mono text-xs text-text-primary" data-testid="dlq-failing-step">
                          {run.error.nodeId}
                        </span>
                      ) : (
                        <span className="text-xs text-text-tertiary">—</span>
                      )}
                    </TableTd>
                    <TableTd>
                      <span className="text-xs text-text-secondary" title={entry.lastError}>
                        {truncate(entry.lastError, 80)}
                      </span>
                    </TableTd>
                    <TableTd>
                      {entry.errorKind ? (
                        <Chip tone="danger" size="xs">{entry.errorKind}</Chip>
                      ) : (
                        <span className="text-xs text-text-tertiary">unknown</span>
                      )}
                    </TableTd>
                    <TableTd className="text-center">
                      <Chip tone="neutral" size="xs" className="tabular-nums">{entry.attempts}</Chip>
                    </TableTd>
                    <TableTd>
                      <span className="text-xs text-text-secondary" title={new Date(entry.failedAt).toLocaleString()}>
                        {relativeTime(entry.failedAt)}
                      </span>
                    </TableTd>
                    <TableTd>
                      <Button
                        variant="ghost"
                        size="sm"
                        onClick={() => toggleExpanded(entry.id)}
                        aria-expanded={isOpen}
                        aria-controls={`dlq-detail-${entry.id}`}
                        data-testid="dlq-toggle-detail"
                      >
                        {isOpen ? 'Hide' : 'Details'}
                      </Button>
                    </TableTd>
                    <TableTd>
                      <div className="flex gap-1">
                        <Button
                          variant="secondary"
                          size="sm"
                          onClick={() => void handleRedrive([entry.id])}
                          title="Redrive this entry"
                        >
                          Redrive
                        </Button>
                        <Button
                          variant="danger"
                          size="sm"
                          onClick={() => setPurgeTarget([entry.id])}
                          title="Purge this entry"
                        >
                          Purge
                        </Button>
                      </div>
                    </TableTd>
                  </TableRow>,
                  isOpen ? (
                    <TableRow key={`${entry.id}:detail`} data-testid={`dlq-detail-row-${entry.id}`}>
                      <TableTd colSpan={COLUMNS} id={`dlq-detail-${entry.id}`} className="bg-surface-inset">
                        <DLQEntryDetail entry={entry} />
                      </TableTd>
                    </TableRow>
                  ) : null,
                ];
              })}
            </TableBody>
          </Table>

          {hasMore && (
            <div className="flex justify-center">
              <Button variant="secondary" size="sm" onClick={() => void fetchEntries(true)}>
                Load more
              </Button>
            </div>
          )}
        </>
      )}

      <ConfirmDialog
        open={purgeTarget !== null}
        onCancel={() => setPurgeTarget(null)}
        onConfirm={() => void handlePurgeConfirm()}
        title="Purge DLQ entries?"
        tone="destructive"
        confirmLabel="Purge"
        body={`This permanently deletes ${purgeTarget?.length ?? 0} ${plural(purgeTarget?.length ?? 0)} from the dead letter queue. The events will not be reprocessed.`}
      >
        {purgeEntries.length > 0 && (
          <div className="mt-3 flex max-h-72 flex-col gap-3 overflow-y-auto" data-testid="dlq-purge-preview">
            {purgeEntries.slice(0, 5).map((entry) => {
              const run = runRetriggerPayload(entry);
              return (
                <div key={entry.id} className="flex flex-col gap-1">
                  <div className="flex flex-wrap items-center gap-2 text-xs text-text-secondary">
                    <Chip mono size="xs" tone="neutral">{entry.eventType || 'unknown'}</Chip>
                    {run && <span className="font-mono">{run.pipelineId}</span>}
                    {run?.error?.nodeId && <span className="font-mono">step {run.error.nodeId}</span>}
                  </div>
                  <CodeBlock
                    language="json"
                    code={prettyJson(run ? run.triggerPayload ?? {} : entry.payload)}
                    ariaLabel={`Payload of ${entry.id}`}
                  />
                </div>
              );
            })}
            {purgeEntries.length > 5 && (
              <span className="text-xs text-text-tertiary">and {purgeEntries.length - 5} more</span>
            )}
          </div>
        )}
      </ConfirmDialog>
    </div>
  );
}
