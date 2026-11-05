// frontend/src/components/pipelines/PipelinesPage.tsx
//
// `/pipelines` — the directory. One list call (`usePipelineCatalog`, which
// asks platform-api for `?include=rollup` and keeps the rollups fresh from
// `pipeline:all` run events over the gateway socket), rendered by the
// library's `PipelinesListView`: header with count, "⋯" menu, Templates and
// Start from blank; search, a Filter popover and a "Group:" select; rows
// grouped by work type with a status pill that reads the last-run rollup
// ("1 of 5 failed · 29m ago") when the platform has one and the definition
// status ("Published" / "Draft") when it does not; and a docked composer as
// the page's last row.
//
// What this page no longer does (docs/design/pipelines-page/PLAN.md §3 WS-D):
// the flat table, checkboxes and bulk bar, and the client-side health probe
// (`hooks/usePipelineHealth.ts` fanned out up to 20 run-list GETs per visit —
// the rollup is one read model row per pipeline, produced by the platform).
//
// URL is the state: `?q` (search), `?group` (worktype|status|kind|none),
// `?status` (csv; missing → drafts + published, "" → all), `?kind` (csv),
// `?origin` (csv), `?health=failed` ("has failures"), `?current=<id>` (the
// highlighted row — also set for the row this page just created).
//
// The composer at the bottom is `ContextComposer` + `usePipelinesComposer` (the `/agent`
// planner → `POST /defs/generate`), mounted as the list's footer with this
// page's identity, current row and navigation. `pipelinesComposerSlot`
// overrides it — tests and hosts that want a different last row.

import { useCallback, useMemo, useRef, useState, type ReactNode } from 'react';
import { useSearchParams } from 'react-router';
import {
  PipelinesListView,
  type PipelinesGroupBy,
  type PipelinesListEntry,
} from '@connorhoehn/ui-components/pipelines';
import { FilterChip, SectionLabel, Modal, Button, Stack, Inline, PresenceAvatars } from '@connorhoehn/ui-components/shared';
import { useToast, type DropdownMenuSection } from '@connorhoehn/ui-components/shared';
import {
  usePipelineCatalog,
  useGatewayOptional,
  KIND_LABEL,
  PIPELINE_KIND_ORDER,
  ORIGIN_KINDS,
  isFailedRunStatus,
  type PipelineCatalogEntry,
  type PipelineKind,
  type PipelineRunTransport,
  type OriginKind,
} from '@connorhoehn/realtime-modules/client';

import { useNavigateWithIdentity } from '../../utils/devIdentityLink';
import { useIdentityContext } from '../../contexts/IdentityContext';
import { useWebSocketContextOptional } from '../../contexts/WebSocketContext';
import {
  EMPTY_DIRECTORY_PRESENCE,
  PipelinesDirectoryPresenceSource,
  type PipelinesDirectoryPresence,
} from './hooks/usePipelinePresence';
import { PLATFORM_API_URL } from '../../utils/platformApi';
import { isRateLimited } from '../../api/rateLimitGate';
import type { PipelineDefinition } from '../../types/pipeline';
import { duplicatePipeline, exportPipelineJSON, importPipelineJSON } from './persistence/pipelineStorage';
import {
  createPipeline,
  deletePipeline,
  loadPipeline,
  publishPipeline,
  PublishBlockedError,
  savePipeline,
} from './persistence/pipelineStorageRemote';
import TemplatesModal from './TemplatesModal';
import NewPipelineModal from './NewPipelineModal';
import { ContextComposer } from '@connorhoehn/ui-components/social/rich-composer';
import { PIPELINES_COMPOSER_CONTEXT, usePipelinesComposer, type UsePipelinesComposerOptions } from './usePipelinesComposer';
import { useTriggerRun } from './hooks/useTriggerRun';
import type { PipelineTemplate } from './templates';
import { downloadJSON } from './utils/fileUtils';

// ---------------------------------------------------------------------------
// URL params — kept as exports: the runs pages import the parsers.
// ---------------------------------------------------------------------------

export type StatusKey = 'draft' | 'published' | 'archived';
export const STATUS_KEYS: readonly StatusKey[] = ['draft', 'published', 'archived'] as const;

const STATUS_LABEL: Record<StatusKey, string> = {
  draft: 'Draft',
  published: 'Published',
  archived: 'Archived',
};

// No `?status=` at all hides archived pipelines, so the list is not cluttered
// after an archive; the Archived chip brings them back. `?status=` (empty)
// means every status.
const DEFAULT_STATUS_KEYS: readonly StatusKey[] = ['draft', 'published'] as const;

/**
 * `?health=` keeps its old vocabulary so a shared link still parses, but the
 * page only offers "has failures" (`failed`) now — the rollup answers it
 * without a probe. `attention` is read as `failed` too: both meant "something
 * in the recent runs went wrong".
 */
export type HealthKey = 'failed' | 'attention' | 'running' | 'ok' | 'never';
export const HEALTH_KEYS: readonly HealthKey[] = ['failed', 'attention', 'running', 'ok', 'never'] as const;

/** Missing/empty `?health=` → null, meaning "no health filter at all". */
export function parseHealthParam(raw: string | null): Set<HealthKey> | null {
  if (raw == null) return null;
  const allowed = new Set<string>(HEALTH_KEYS);
  const out = new Set<HealthKey>(
    raw.split(',').map((s) => s.trim()).filter((s) => allowed.has(s)) as HealthKey[],
  );
  return out.size === 0 ? null : out;
}

/**
 * Parse `?status=` into a Set. Unknown values are dropped silently. Missing
 * param → `null` (caller falls back to `DEFAULT_STATUS_KEYS`); empty string →
 * an empty Set, which means "all".
 */
export function parseStatusParam(raw: string | null): Set<StatusKey> | null {
  if (raw == null) return null;
  if (raw.trim() === '') return new Set<StatusKey>();
  const allowed = new Set<string>(STATUS_KEYS);
  return new Set<StatusKey>(
    raw.split(',').map((s) => s.trim()).filter((s) => allowed.has(s)) as StatusKey[],
  );
}

const GROUP_KEYS: readonly PipelinesGroupBy[] = ['worktype', 'status', 'kind', 'none'] as const;

/** `?group=` → a group key; anything else is the mockup's default, work type. */
export function parseGroupParam(raw: string | null): PipelinesGroupBy {
  return raw && (GROUP_KEYS as readonly string[]).includes(raw) ? (raw as PipelinesGroupBy) : 'worktype';
}

function parseCsvParam<T extends string>(raw: string | null, allowed: readonly T[]): Set<T> {
  if (!raw) return new Set<T>();
  const ok = new Set<string>(allowed);
  return new Set<T>(raw.split(',').map((s) => s.trim()).filter((s) => ok.has(s)) as T[]);
}

const ORIGIN_LABEL: Record<OriginKind, string> = {
  system: 'Built in',
  template: 'From a template',
  agent: 'Drafted by the agent',
  blank: 'From blank',
  import: 'Imported',
};

// ---------------------------------------------------------------------------
// Catalog → list entries
// ---------------------------------------------------------------------------

/** Where a definition came from: the stored origin, else "system" for a platform-owned row. */
export function originOf(entry: Pick<PipelineCatalogEntry, 'origin' | 'readOnly'>): OriginKind | undefined {
  return entry.origin?.kind ?? (entry.readOnly ? 'system' : undefined);
}

/** True when the rollup shows a failure among the recent runs, or a failed last run. */
export function hasFailures(entry: Pick<PipelineCatalogEntry, 'rollup'>): boolean {
  const r = entry.rollup;
  if (!r || !r.lastRunId) return false;
  return r.failedOfRecent > 0 || isFailedRunStatus(r.lastRunStatus);
}

/**
 * The library's row shape is the catalog entry minus the graph. The rollup's
 * run-status vocabulary is the platform's (it includes `pending` /
 * `paused_at_breakpoint` for a run the list has heard of but not seen
 * start); the view's pill falls back to the definition status for any value
 * it does not name, so the wider type is passed through unchanged.
 */
export function toListEntry(entry: PipelineCatalogEntry): PipelinesListEntry {
  return {
    id: entry.id,
    name: entry.name,
    description: entry.description,
    route: entry.route,
    kind: entry.kind,
    workType: entry.workType,
    status: entry.status,
    readOnly: entry.readOnly,
    rollup: (entry.rollup ?? null) as PipelinesListEntry['rollup'],
    updatedAt: entry.updatedAt,
    tags: entry.tags,
  };
}

function slugify(name: string): string {
  return name.trim().toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '') || 'pipeline';
}

// ---------------------------------------------------------------------------
// Page
// ---------------------------------------------------------------------------

export interface PipelinesPageProps {
  /**
   * The docked composer rendered as the list's last row. Default: the
   * library `ContextComposer` with this page's planner wiring
   * (`usePipelinesComposer`, see `PipelinesComposer` below).
   */
  pipelinesComposerSlot?: ReactNode;
}

/**
 * The page's composer: ui-components' ContextComposer with the planner's app
 * wiring (usePipelinesComposer) — the same idle row, card and Send as the DM
 * and document composers.
 */
function PipelinesComposer(options: UsePipelinesComposerOptions) {
  const composer = usePipelinesComposer(options);
  return (
    <ContextComposer
      context={PIPELINES_COMPOSER_CONTEXT}
      {...composer}
      data-testid="pipelines-composer-dock"
      composerTestId="pipelines-composer"
    />
  );
}

export default function PipelinesPage({ pipelinesComposerSlot }: PipelinesPageProps = {}) {
  const navigate = useNavigateWithIdentity();
  const { toast } = useToast();
  const { userId, idToken } = useIdentityContext();
  const { triggerRun, isTriggering } = useTriggerRun();
  const [searchParams, setSearchParams] = useSearchParams();

  // ── Data: one list read, rollups kept fresh by run events ────────────────
  const socket = useWebSocketContextOptional();
  // `null`, not `undefined`, when the app has no socket: `undefined` would make
  // the library reach for its own GatewaySocketProvider, which this app does
  // not mount.
  const transport = useMemo<PipelineRunTransport | null>(
    () => (socket ? { send: socket.sendMessage as PipelineRunTransport['send'], onMessage: socket.onMessage as PipelineRunTransport['onMessage'] } : null),
    [socket],
  );
  const catalog = usePipelineCatalog({ apiBaseUrl: PLATFORM_API_URL, idToken, transport });
  const loadError = catalog.error
    ? catalog.error
    : isRateLimited()
      ? 'API rate limit hit — the list may be stale. Retry in a minute.'
      : null;

  // ── URL state ────────────────────────────────────────────────────────────
  const query = searchParams.get('q') ?? '';
  const groupBy = parseGroupParam(searchParams.get('group'));
  const statusParam = searchParams.get('status');
  const statusFilter = useMemo(() => parseStatusParam(statusParam) ?? new Set(DEFAULT_STATUS_KEYS), [statusParam]);
  const kindParam = searchParams.get('kind');
  const kindFilter = useMemo(() => parseCsvParam<PipelineKind>(kindParam, PIPELINE_KIND_ORDER), [kindParam]);
  const originParam = searchParams.get('origin');
  const originFilter = useMemo(() => parseCsvParam<OriginKind>(originParam, ORIGIN_KINDS), [originParam]);
  const healthParam = searchParams.get('health');
  const failuresOnly = useMemo(() => {
    const h = parseHealthParam(healthParam);
    return !!h && (h.has('failed') || h.has('attention'));
  }, [healthParam]);
  const currentId = searchParams.get('current');

  const setParam = useCallback(
    (key: string, value: string | null) => {
      setSearchParams(
        (prev) => {
          const next = new URLSearchParams(prev);
          // `''` is a real value (`?status=` means every status); `null` removes.
          if (value == null) next.delete(key);
          else next.set(key, value);
          return next;
        },
        { replace: true },
      );
    },
    [setSearchParams],
  );

  const toggleInCsv = (key: string, current: Set<string>, value: string) => {
    const next = new Set(current);
    if (next.has(value)) next.delete(value);
    else next.add(value);
    setParam(key, next.size ? [...next].join(',') : null);
  };

  // `?status=` has a "missing = drafts + published" convention: the defaults
  // are written as no param, every status (or none — same list) as `""`.
  const toggleStatus = (k: StatusKey) => {
    const next = new Set<StatusKey>(statusFilter.size === 0 ? STATUS_KEYS : statusFilter);
    if (next.has(k)) next.delete(k);
    else next.add(k);
    const isDefault = next.size === DEFAULT_STATUS_KEYS.length && DEFAULT_STATUS_KEYS.every((d) => next.has(d));
    if (isDefault) return setParam('status', null);
    if (next.size === 0 || next.size === STATUS_KEYS.length) return setParam('status', '');
    setParam('status', [...next].join(','));
  };

  const statusIsDefault =
    statusFilter.size === DEFAULT_STATUS_KEYS.length && DEFAULT_STATUS_KEYS.every((k) => statusFilter.has(k));
  const activeFilterCount =
    (statusIsDefault ? 0 : 1) + (kindFilter.size ? 1 : 0) + (originFilter.size ? 1 : 0) + (failuresOnly ? 1 : 0);

  const clearFilters = () => {
    setSearchParams(
      (prev) => {
        const next = new URLSearchParams(prev);
        for (const k of ['status', 'kind', 'origin', 'health']) next.delete(k);
        return next;
      },
      { replace: true },
    );
  };

  // ── Filter (search is the view's) ────────────────────────────────────────
  const entries = useMemo(() => {
    return catalog.entries.filter((e) => {
      if (statusFilter.size > 0 && !statusFilter.has(e.status)) return false;
      if (kindFilter.size > 0 && !(e.kind && kindFilter.has(e.kind))) return false;
      if (originFilter.size > 0) {
        const o = originOf(e);
        if (!o || !originFilter.has(o)) return false;
      }
      if (failuresOnly && !hasFailures(e)) return false;
      return true;
    });
  }, [catalog.entries, statusFilter, kindFilter, originFilter, failuresOnly]);
  const listEntries = useMemo(() => entries.map(toListEntry), [entries]);
  // Who has a row open in the editor: one hub subscription (`pipelines`), grouped
  // by pipeline (`hooks/usePipelinePresence.ts`), only where a gateway exists.
  const gateway = useGatewayOptional();
  const [rowPresence, setRowPresence] = useState<PipelinesDirectoryPresence>(EMPTY_DIRECTORY_PRESENCE);
  const rowTrailing = useCallback((entry: PipelinesListEntry) => {
    const editors = rowPresence[entry.id];
    return editors && editors.length > 0 ? (
      <span data-testid={`pipelines-list-presence-${entry.id}`}>
        <PresenceAvatars users={editors} maxVisible={3} size={22} />
      </span>
    ) : null;
  }, [rowPresence]);
  const byId = useMemo(() => new Map(catalog.entries.map((e) => [e.id, e])), [catalog.entries]);

  // ── Modals ───────────────────────────────────────────────────────────────
  const [newModalOpen, setNewModalOpen] = useState(false);
  const [templatesModalOpen, setTemplatesModalOpen] = useState(false);
  const [renameId, setRenameId] = useState<string | null>(null);
  const [deleteId, setDeleteId] = useState<string | null>(null);
  const importInputRef = useRef<HTMLInputElement>(null);

  // ── Create flows ─────────────────────────────────────────────────────────
  const handleCreate = async (name: string) => {
    setNewModalOpen(false);
    try {
      const def = await createPipeline({ name, createdBy: userId, origin: { kind: 'blank' } });
      catalog.refresh();
      navigate(`/pipelines/${def.id}`);
    } catch (err) {
      toast(`Could not create "${name}": ${(err as Error).message}`, { type: 'error' });
    }
  };

  const handleSelectTemplate = async (template: PipelineTemplate) => {
    // A create, not an update: `savePipeline` forwards `def.version` as the
    // optimistic lock and the server reports a not-yet-stored pipeline as
    // version 0, so the create must say 0. Templates ship version 1 as
    // template metadata.
    const def: PipelineDefinition = {
      ...template.build(userId),
      version: 0,
      origin: { kind: 'template', templateId: template.id },
    };
    setTemplatesModalOpen(false);
    try {
      await savePipeline(def);
    } catch (err) {
      // Never open an editor for a pipeline the server refused.
      toast(`Could not create "${def.name}": ${(err as Error).message}`, { type: 'error' });
      return;
    }
    catalog.refresh();
    navigate(`/pipelines/${def.id}`);
  };

  const handleImportFile = async (file: File | undefined) => {
    if (!file) return;
    try {
      const def: PipelineDefinition = { ...importPipelineJSON(await file.text()), version: 0, origin: { kind: 'import' } };
      await savePipeline(def);
      catalog.refresh();
      setParam('current', def.id);
      toast(`Imported "${def.name}"`, { type: 'success' });
    } catch (err) {
      toast(`Import failed: ${(err as Error).message}`, { type: 'error' });
    } finally {
      if (importInputRef.current) importInputRef.current.value = '';
    }
  };

  // ── Row actions ──────────────────────────────────────────────────────────
  const handleOpen = useCallback((entry: PipelinesListEntry) => navigate(`/pipelines/${entry.id}`), [navigate]);

  const handleRun = useCallback(
    async (entry: PipelinesListEntry) => {
      if (entry.status !== 'published') {
        toast('Run requires published state', { type: 'warning' });
        return;
      }
      if (isTriggering) return;
      try {
        const runId = await triggerRun(entry.id, {});
        if (runId) {
          toast(`Run started for "${entry.name}"`, { type: 'success' });
          navigate(`/pipelines/${entry.id}/runs/${runId}`);
        } else {
          toast('Could not start run', { type: 'error' });
        }
      } catch (err) {
        toast(`Run failed: ${(err as Error).message}`, { type: 'error' });
      }
    },
    [isTriggering, navigate, toast, triggerRun],
  );

  const handleViewRun = useCallback(
    (entry: PipelinesListEntry, runId: string) => navigate(`/pipelines/${entry.id}/runs/${runId}`),
    [navigate],
  );

  const handlePublish = async (entry: PipelinesListEntry) => {
    try {
      const res = await publishPipeline(entry.id);
      if (res) {
        catalog.refresh();
        toast(`Published "${entry.name}" — it can run now`, { type: 'success' });
      } else {
        toast(`Could not publish "${entry.name}"`, { type: 'error' });
      }
    } catch (err) {
      if (err instanceof PublishBlockedError) {
        // The editor is the only place the validation errors are shown.
        toast(`"${entry.name}" has validation errors and cannot be published. Opening the editor…`, { type: 'warning' });
        navigate(`/pipelines/${entry.id}`);
        return;
      }
      toast(`Publish failed: ${err instanceof Error ? err.message : String(err)}`, { type: 'error' });
    }
  };

  const handleArchiveToggle = async (entry: PipelinesListEntry) => {
    const def = await loadPipeline(entry.id);
    if (!def) {
      toast(`Could not load "${entry.name}"`, { type: 'error' });
      return;
    }
    const wasArchived = def.status === 'archived';
    def.status = wasArchived ? 'draft' : 'archived';
    try {
      await savePipeline(def);
      catalog.refresh();
      toast(wasArchived ? `Unarchived "${entry.name}"` : `Archived "${entry.name}"`, { type: 'success' });
    } catch (err) {
      toast(`Could not ${wasArchived ? 'unarchive' : 'archive'} "${entry.name}": ${(err as Error).message}`, { type: 'error' });
    }
  };

  const handleDuplicate = async (entry: PipelinesListEntry) => {
    // `duplicatePipeline` reads the local cache; `loadPipeline` warms it from
    // the server first, so a row that only ever came through the catalog
    // read can still be cloned.
    if (!(await loadPipeline(entry.id))) {
      toast(`Could not load "${entry.name}"`, { type: 'error' });
      return;
    }
    const clone = duplicatePipeline(entry.id);
    if (!clone) {
      toast(`Could not duplicate "${entry.name}"`, { type: 'error' });
      return;
    }
    try {
      await savePipeline(clone);
      catalog.refresh();
      setParam('current', clone.id);
      toast(`Duplicated as "${clone.name}"`, { type: 'success' });
    } catch (err) {
      toast(`Could not duplicate "${entry.name}": ${(err as Error).message}`, { type: 'error' });
    }
  };

  const handleRename = async (name: string) => {
    const id = renameId;
    setRenameId(null);
    if (!id) return;
    const def = await loadPipeline(id);
    if (!def) {
      toast('Could not load the pipeline', { type: 'error' });
      return;
    }
    const previous = def.name;
    def.name = name;
    try {
      await savePipeline(def);
      catalog.refresh();
      toast(`Renamed "${previous}" to "${name}"`, { type: 'success' });
    } catch (err) {
      toast(`Could not rename "${previous}": ${(err as Error).message}`, { type: 'error' });
    }
  };

  const handleExport = async (entry: PipelinesListEntry) => {
    if (!(await loadPipeline(entry.id))) {
      toast('Export failed', { type: 'error' });
      return;
    }
    const json = exportPipelineJSON(entry.id);
    if (!json) {
      toast('Export failed', { type: 'error' });
      return;
    }
    downloadJSON(`${slugify(entry.name)}.pipeline.json`, json);
  };

  const handleDeleteConfirm = async () => {
    if (!deleteId) return;
    // `deletePipeline` removes the local copy first and then calls the
    // server; refreshing either way keeps the list honest.
    try {
      await deletePipeline(deleteId);
      toast('Pipeline deleted', { type: 'success' });
    } catch (err) {
      toast(`Could not delete the pipeline: ${(err as Error).message}`, { type: 'error' });
    } finally {
      setDeleteId(null);
      catalog.refresh();
    }
  };

  // ── Menus ────────────────────────────────────────────────────────────────
  const headerMenu: DropdownMenuSection[] = [
    {
      items: [
        { label: 'Metrics', onSelect: () => navigate('/pipelines/metrics') },
        { label: 'Dead letters', onSelect: () => navigate('/pipelines/dlq') },
        { label: 'All runs', onSelect: () => navigate('/pipelines/runs') },
      ],
    },
    { items: [{ label: 'Import JSON', onSelect: () => importInputRef.current?.click() }] },
  ];

  const rowMenu = useCallback(
    (entry: PipelinesListEntry): DropdownMenuSection[] => {
      const source = byId.get(entry.id);
      const readOnly = !!source?.readOnly;
      const isDraft = entry.status === 'draft';
      const sections: DropdownMenuSection[] = [
        {
          items: [
            { label: 'Open', onSelect: () => handleOpen(entry) },
            {
              label: 'Run',
              // The menu has no disabled state; an unpublished row's Run says
              // why here and `handleRun` refuses with the same reason.
              description: entry.status !== 'published' ? 'Publish first' : undefined,
              onSelect: () => void handleRun(entry),
            },
          ],
        },
        {
          items: [
            { label: 'Duplicate', onSelect: () => void handleDuplicate(entry) },
            { label: 'Export JSON', onSelect: () => void handleExport(entry) },
          ],
        },
      ];
      // A platform-owned pipeline has no stored row to rename, publish,
      // archive or delete — the server answers 404/403 — so those are not
      // offered rather than offered and refused.
      if (!readOnly) {
        sections[1].items.unshift({ label: 'Rename…', onSelect: () => setRenameId(entry.id) });
        const lifecycle: DropdownMenuSection = { items: [] };
        if (isDraft) lifecycle.items.push({ label: 'Publish', onSelect: () => void handlePublish(entry) });
        lifecycle.items.push({
          label: entry.status === 'archived' ? 'Unarchive' : 'Archive',
          onSelect: () => void handleArchiveToggle(entry),
        });
        lifecycle.items.push({ label: 'Delete', danger: true, onSelect: () => setDeleteId(entry.id) });
        sections.push(lifecycle);
      }
      return sections;
    },
    // eslint-disable-next-line react-hooks/exhaustive-deps -- handlers close over stable refs; byId is the only input that changes
    [byId, handleOpen, handleRun],
  );

  // ── Filter popover body ──────────────────────────────────────────────────
  const filters = (
    <Stack gap="md" data-testid="pipelines-filters">
      <Stack gap="xs">
        <SectionLabel as="div">Status</SectionLabel>
        <Inline gap="xs" wrap>
          {STATUS_KEYS.map((k) => (
            <FilterChip
              key={k}
              size="sm"
              active={statusFilter.size === 0 || statusFilter.has(k)}
              data-testid={`pipelines-filter-status-${k}`}
              onClick={() => toggleStatus(k)}
            >
              {STATUS_LABEL[k]}
            </FilterChip>
          ))}
        </Inline>
      </Stack>
      <Stack gap="xs">
        <SectionLabel as="div">Kind</SectionLabel>
        <Inline gap="xs" wrap>
          {PIPELINE_KIND_ORDER.map((k) => (
            <FilterChip
              key={k}
              size="sm"
              active={kindFilter.has(k)}
              data-testid={`pipelines-filter-kind-${k}`}
              onClick={() => toggleInCsv('kind', kindFilter, k)}
            >
              {KIND_LABEL[k]}
            </FilterChip>
          ))}
        </Inline>
      </Stack>
      <Stack gap="xs">
        <SectionLabel as="div">Origin</SectionLabel>
        <Inline gap="xs" wrap>
          {ORIGIN_KINDS.map((k) => (
            <FilterChip
              key={k}
              size="sm"
              active={originFilter.has(k)}
              data-testid={`pipelines-filter-origin-${k}`}
              onClick={() => toggleInCsv('origin', originFilter, k)}
            >
              {ORIGIN_LABEL[k]}
            </FilterChip>
          ))}
        </Inline>
      </Stack>
      <Stack gap="xs">
        <SectionLabel as="div">Runs</SectionLabel>
        <Inline gap="xs" wrap>
          <FilterChip
            size="sm"
            active={failuresOnly}
            data-testid="pipelines-filter-failures"
            onClick={() => setParam('health', failuresOnly ? null : 'failed')}
          >
            Has failures
          </FilterChip>
        </Inline>
      </Stack>
    </Stack>
  );

  const renameEntry = renameId ? byId.get(renameId) : undefined;
  const deleteEntry = deleteId ? byId.get(deleteId) : undefined;
  const currentEntry = currentId ? byId.get(currentId) : undefined;

  // WS-E's docked composer, the list's last row. A created draft refreshes
  // the catalog and becomes the current row; a "Create and run" opens the run.
  const composer = pipelinesComposerSlot ?? (
    <PipelinesComposer
      idToken={idToken}
      currentPipeline={currentEntry ? { id: currentEntry.id, name: currentEntry.name } : null}
      onOpenPipeline={(pipelineId) => navigate(`/pipelines/${pipelineId}`)}
      onOpenRun={(pipelineId, runId) => navigate(`/pipelines/${pipelineId}/runs/${runId}`)}
      onCreated={(result) => {
        catalog.refresh();
        setParam('current', result.pipeline.id);
      }}
      onOpenTemplates={() => setTemplatesModalOpen(true)}
      onStartBlank={() => setNewModalOpen(true)}
    />
  );

  // The shell only gives its content a MIN height (`min-h-[calc(100vh-var(--app-shell-chrome-h))]`),
  // so a page grows with its rows. This page is the height of the viewport
  // minus the shell's chrome instead: the list body scrolls inside and the
  // docked composer stays the last visible row, as in the mockup. The 2.5rem
  // is the shell's content padding (`pt-4 pb-6` on `app-shell-content` at
  // `contentPadding="md"`), which sits outside `--app-shell-chrome-h`; without
  // it the page is 40px taller than the viewport and the window scrolls.
  return (
    <div
      data-testid="pipelines-page"
      className="flex h-[calc(100dvh-var(--app-shell-chrome-h)-2.5rem)] min-h-0 flex-col overflow-hidden px-4 pb-4 pt-2"
    >
      <PipelinesListView
        entries={listEntries}
        loading={catalog.loading}
        error={loadError}
        onRetry={catalog.refresh}
        query={query}
        onQueryChange={(q) => setParam('q', q || null)}
        groupBy={groupBy}
        onGroupByChange={(g) => setParam('group', g === 'worktype' ? null : g)}
        filters={filters}
        activeFilterCount={activeFilterCount}
        onClearFilters={clearFilters}
        // No `count`: the chip is the library's default — the rows actually
        // listed. The API total counted a row no group shows (a definition
        // with no `status` is outside the default drafts + published filter),
        // so "17" sat over 16 rows; the group counts must sum to the chip.
        headerMenu={headerMenu}
        onTemplates={() => setTemplatesModalOpen(true)}
        onStartBlank={() => setNewModalOpen(true)}
        currentId={currentId}
        onOpen={handleOpen}
        onRun={handleRun}
        onViewRun={handleViewRun}
        rowMenu={rowMenu}
        rowTrailing={rowTrailing}
        storageKey="pipelines-list"
        footer={composer}
      />
      {gateway ? <PipelinesDirectoryPresenceSource ownUserId={userId} onChange={setRowPresence} /> : null}

      {/* Import JSON — the header menu's item clicks this. */}
      <input
        ref={importInputRef}
        type="file"
        accept="application/json,.json"
        aria-label="Import pipeline JSON"
        tabIndex={-1}
        className="hidden"
        data-testid="pipelines-import-input"
        onChange={(e) => void handleImportFile(e.target.files?.[0])}
      />

      <NewPipelineModal
        open={newModalOpen}
        onClose={() => setNewModalOpen(false)}
        onCreate={(name) => void handleCreate(name)}
      />

      <NewPipelineModal
        open={!!renameEntry}
        onClose={() => setRenameId(null)}
        onCreate={(name) => void handleRename(name)}
        title="Rename pipeline"
        submitLabel="Rename"
        initialName={renameEntry?.name ?? ''}
        testIdPrefix="rename-pipeline"
      />

      <TemplatesModal
        open={templatesModalOpen}
        onClose={() => setTemplatesModalOpen(false)}
        onSelect={(t) => void handleSelectTemplate(t)}
      />

      <Modal
        open={!!deleteEntry}
        onClose={() => setDeleteId(null)}
        title="Delete pipeline"
        maxWidth={440}
        footer={
          <>
            <Button data-testid="delete-pipeline-cancel" variant="secondary" onClick={() => setDeleteId(null)}>
              Cancel
            </Button>
            <Button data-testid="delete-pipeline-confirm" variant="danger" onClick={() => void handleDeleteConfirm()}>
              Delete
            </Button>
          </>
        }
      >
        <p className="text-sm text-text-secondary">
          Delete <strong className="text-text-primary">{deleteEntry?.name}</strong>? Its run history stays; the definition
          cannot be recovered.
        </p>
      </Modal>
    </div>
  );
}
