// frontend/src/components/pipelines/PipelinesPage.tsx
//
// List view for pipelines (route `/pipelines`).
//
// WHAT CHANGED AND WHY.
//
//  1. IT IS A TABLE. The list was an auto-fill card grid with a 50px gutter,
//     and each card carried status, trigger and node count — three facts about
//     the *definition*. The row shape holds the same facts in less space and
//     leaves room for the one that was missing entirely:
//
//  2. LAST RUN. The old header comment said it plainly: "Phase 1: no real run
//     data yet, so runs-today is always 'never run'." Runs have been real for a
//     long time; the list never caught up, so the only way to learn that a
//     pipeline was failing was to open it. `usePipelineHealth` now folds the
//     recent runs of each visible pipeline into one verdict per row, and the
//     list can be filtered down to just the broken ones. The probe is
//     budget-capped (see that hook) — the column distinguishes "never run"
//     from "not measured" rather than pretending the cap does not exist.
//
//  3. PUBLISH IS A ROW ACTION. Run is disabled on a draft, which is correct,
//     but the only thing that said so was a `title=` tooltip and the only
//     route to publishing was selection mode → bulk publish. Each draft row
//     now carries Publish beside the disabled Run.
//
//  4. THE DEAD-LETTER QUEUE IS REACHABLE. `/pipelines/dlq` is a registered
//     route with a fully-wired inspector behind it and, until now, no link
//     anywhere in the app (`DLQInspector`'s own header claims the editor
//     toolbar has a button; the editor toolbar does not).
//
// Multi-select / bulk actions:
//   Every row carries a checkbox (it used to appear on hover, which put it out
//   of reach of the keyboard). The toolbar has a select-all-visible master
//   checkbox with indeterminate state; shift-clicking a row checkbox extends
//   the range from the last click. With at least one row selected a bulk bar
//   appears: Clear, Export selected as JSON, Publish, Archive (toggle), Add
//   tag, Remove tag, Delete. Keyboard: Escape clears selection, Cmd/Ctrl+A
//   selects all filtered rows, Delete/Backspace opens the bulk delete confirm.
//
// URL-bound state (mirrors `<PipelineRunsPage/>`):
//   ?status=draft,published,archived   multi-select status chips
//                                       empty/missing = draft + published
//                                       (archived hidden by default)
//   ?health=failed,attention,…         multi-select last-run chips

import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useNavigate, useSearchParams } from 'react-router';
import PipelineCard from './PipelineCard';
import {
  createDemoPipeline,
  duplicatePipeline,
  exportPipelineJSON,
  type PipelineIndexEntry,
} from './persistence/pipelineStorage';
import {
  listPipelinesFull,
  loadPipeline,
  createPipeline,
  deletePipeline,
  publishPipeline,
  PublishBlockedError,
  savePipeline,
} from './persistence/pipelineStorageRemote';
import TemplatesModal from './TemplatesModal';
import { useTriggerRun } from './hooks/useTriggerRun';
import type { PipelineTemplate } from './templates';
import type {
  PipelineDefinition,
  TriggerBinding,
  TriggerType,
} from '../../types/pipeline';
import {
  Banner,
  Button,
  DropdownMenu,
  EmptyState,
  FilterChip,
  Inline,
  Modal,
  PageHeader,
  SearchInput,
  SectionLabel,
  Table,
  TableBody,
  TableHead,
  TableRow,
  TableTh,
  toneVar,
  VisuallyHidden,
} from '@connorhoehn/ui-components/shared';
// Checkbox lives in the ROOT barrel, not in /shared — which is why a previous
// pass concluded the library had no checkbox primitive and hand-rolled one.
import { Checkbox } from '@connorhoehn/ui-components';

import { useToast } from '../shared/ToastProvider';
import { isRateLimited } from '../../api/rateLimitGate';
import { useIdentityContext } from '../../contexts/IdentityContext';
import { downloadJSON } from './utils/fileUtils';
import {
  usePipelineHealth,
  healthRank,
  MAX_PROBED,
  type HealthState,
} from './hooks/usePipelineHealth';

// ---------------------------------------------------------------------------
// Types / filters
// ---------------------------------------------------------------------------

export type StatusKey = 'draft' | 'published' | 'archived';
export const STATUS_KEYS: readonly StatusKey[] = ['draft', 'published', 'archived'] as const;

const STATUS_LABEL: Record<StatusKey, string> = {
  draft: 'Draft',
  published: 'Published',
  archived: 'Archived',
};

// When the URL has no `status` param at all, default the filter to hide
// archived pipelines (so the list isn't cluttered after an archive). The user
// can still see them by toggling the Archived chip.
const DEFAULT_STATUS_KEYS: readonly StatusKey[] = ['draft', 'published'] as const;

type TriggerFilter = 'all' | 'manual' | 'document' | 'schedule' | 'webhook';
type SortKey = 'updated' | 'name' | 'created' | 'status' | 'lastRun';
type SortDir = 'asc' | 'desc';

const TRIGGER_LABEL: Record<TriggerFilter, string> = {
  all: 'All triggers',
  manual: 'Manual',
  document: 'Document event',
  schedule: 'Schedule',
  webhook: 'Webhook',
};

const SORT_LABEL: Record<SortKey, string> = {
  updated: 'Recently updated',
  created: 'Recently created',
  name: 'Name',
  status: 'Status',
  lastRun: 'Last run',
};

/** The natural first direction for each column. Names read A→Z; times read newest-first. */
const NATURAL_DIR: Record<SortKey, SortDir> = {
  updated: 'desc',
  created: 'desc',
  name: 'asc',
  status: 'asc',
  lastRun: 'asc',
};

// ---------------------------------------------------------------------------
// Health filter
// ---------------------------------------------------------------------------

/**
 * The subset of `HealthState` worth offering as a filter. `unknown` is
 * deliberately absent: it is a statement about the probe budget, not about the
 * pipeline, so filtering by it would be filtering by our own ignorance.
 */
export type HealthKey = 'failed' | 'attention' | 'running' | 'ok' | 'never';
export const HEALTH_KEYS: readonly HealthKey[] = [
  'failed', 'attention', 'running', 'ok', 'never',
] as const;

const HEALTH_LABEL: Record<HealthKey, string> = {
  failed: 'Failing',
  attention: 'Flaky',
  running: 'Running',
  ok: 'Passing',
  never: 'Never run',
};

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
 * Parse the `?status=` param into a Set. Unknown values are dropped silently.
 * Empty or missing param → `null`, signaling the caller should fall back to
 * `DEFAULT_STATUS_KEYS`.
 */
export function parseStatusParam(raw: string | null): Set<StatusKey> | null {
  if (raw == null) return null;
  if (raw.trim() === '') return new Set<StatusKey>();
  const allowed = new Set<string>(STATUS_KEYS);
  const out = new Set<StatusKey>(
    raw
      .split(',')
      .map((s) => s.trim())
      .filter((s) => allowed.has(s)) as StatusKey[],
  );
  return out;
}

export interface PipelineRow extends PipelineIndexEntry {
  version: number;
  publishedVersion?: number;
  nodeCount: number;
  triggerBinding?: TriggerBinding;
  createdAt: string;
  icon: string;
  tags: string[];
}

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

function toRow(def: PipelineDefinition, fallbackIcon?: string): PipelineRow {
  return {
    id: def.id,
    name: def.name,
    status: def.status || 'draft',
    updatedAt: def.updatedAt,
    version: def.version,
    publishedVersion: def.publishedVersion,
    nodeCount: (def.nodes ?? []).length,
    triggerBinding: def.triggerBinding,
    createdAt: def.createdAt,
    icon: def.icon ?? fallbackIcon ?? '🔀',
    tags: def.tags ?? [],
  };
}

function triggerCategory(binding?: TriggerBinding): TriggerFilter {
  const ev: TriggerType | undefined = binding?.event;
  if (!ev || ev === 'manual') return 'manual';
  if (ev === 'schedule') return 'schedule';
  if (ev === 'webhook') return 'webhook';
  return 'document';
}


function slugify(name: string): string {
  return name
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    || 'pipeline';
}

function todayStamp(): string {
  const d = new Date();
  const yyyy = d.getFullYear();
  const mm = String(d.getMonth() + 1).padStart(2, '0');
  const dd = String(d.getDate()).padStart(2, '0');
  return `${yyyy}-${mm}-${dd}`;
}


// ---------------------------------------------------------------------------
// New-pipeline modal
// ---------------------------------------------------------------------------

function NewPipelineModal({
  open,
  onClose,
  onCreate,
}: {
  open: boolean;
  onClose: () => void;
  onCreate: (name: string) => void;
}) {
  const [name, setName] = useState('');
  const inputRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    if (open) {
      setName('');
      setTimeout(() => inputRef.current?.focus(), 50);
    }
  }, [open]);

  const canSubmit = name.trim().length > 0;
  const handleSubmit = () => { if (canSubmit) onCreate(name.trim()); };

  return (
    <Modal
      open={open}
      onClose={onClose}
      title="Create new pipeline"
      maxWidth={440}
      footer={
        <>
          <Button data-testid="new-pipeline-cancel" variant="secondary" onClick={onClose}>
            Cancel
          </Button>
          <Button
            data-testid="new-pipeline-confirm"
            variant="primary"
            disabled={!canSubmit}
            onClick={handleSubmit}
          >
            Create pipeline
          </Button>
        </>
      }
    >
      <label
        htmlFor="new-pipeline-name-input"
        className="mb-1.5 block text-sm font-semibold text-text-secondary"
      >
        Name
      </label>
      <input
        ref={inputRef}
        id="new-pipeline-name-input"
        data-testid="new-pipeline-name"
        type="text"
        value={name}
        onChange={(e) => setName(e.target.value)}
        onKeyDown={(e) => { if (e.key === 'Enter') handleSubmit(); }}
        placeholder="e.g. Invoice summarizer"
        className="box-border w-full rounded-md border border-border bg-surface px-3 py-2 text-sm text-text-primary"
      />
    </Modal>
  );
}

// ---------------------------------------------------------------------------
// Bulk action bar — sticky, shown only when selected.size > 0
// ---------------------------------------------------------------------------

interface BulkActionBarProps {
  count: number;
  onClear: () => void;
  onExport: () => void;
  onExportAsJSON: () => void;
  onPublish: () => void;
  onArchive: () => void;
  onAddTag: () => void;
  onRemoveTag: () => void;
  onDelete: () => void;
  onDeleteWithConfirm: () => void;
  addTagOpen: boolean;
  removeTagOpen: boolean;
  onSubmitAddTag: (tag: string) => void;
  onSubmitRemoveTag: (tag: string) => void;
  onCloseAddTag: () => void;
  onCloseRemoveTag: () => void;
  unionTags: string[];
}

function BulkActionBar({
  count, onClear, onExport, onExportAsJSON, onPublish, onArchive,
  onAddTag, onRemoveTag, onDelete, onDeleteWithConfirm,
  addTagOpen, removeTagOpen, onSubmitAddTag, onSubmitRemoveTag,
  onCloseAddTag, onCloseRemoveTag, unionTags,
}: BulkActionBarProps) {
  const [addTagText, setAddTagText] = useState('');
  const addTagInputRef = useRef<HTMLInputElement>(null);
  const addTagPopoverRef = useRef<HTMLDivElement>(null);
  const removeTagPopoverRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (addTagOpen) {
      setAddTagText('');
      setTimeout(() => addTagInputRef.current?.focus(), 30);
    }
  }, [addTagOpen]);

  // Click-outside to dismiss the add-tag popover.
  useEffect(() => {
    if (!addTagOpen) return;
    const handler = (e: MouseEvent) => {
      if (!addTagPopoverRef.current?.contains(e.target as Node)) onCloseAddTag();
    };
    // Next tick to avoid the opener click immediately closing us.
    const id = window.setTimeout(() => {
      document.addEventListener('mousedown', handler);
    }, 0);
    return () => {
      window.clearTimeout(id);
      document.removeEventListener('mousedown', handler);
    };
  }, [addTagOpen, onCloseAddTag]);

  // Click-outside to dismiss the remove-tag popover.
  useEffect(() => {
    if (!removeTagOpen) return;
    const handler = (e: MouseEvent) => {
      if (!removeTagPopoverRef.current?.contains(e.target as Node)) onCloseRemoveTag();
    };
    const id = window.setTimeout(() => {
      document.addEventListener('mousedown', handler);
    }, 0);
    return () => {
      window.clearTimeout(id);
      document.removeEventListener('mousedown', handler);
    };
  }, [removeTagOpen, onCloseRemoveTag]);

  const handleAddTagSubmit = () => {
    const v = addTagText.trim();
    if (v.length === 0) return;
    onSubmitAddTag(v);
    setAddTagText('');
  };

  return (
    <div
      data-testid="bulk-action-bar"
      className="sticky top-0 z-10 mb-3 flex min-h-10 shrink-0 flex-wrap items-center gap-2 rounded-lg border border-accent-border bg-accent-bg px-3 py-2"
    >
      <SectionLabel data-testid="bulk-count">{count} selected</SectionLabel>
      <Button data-testid="bulk-clear" size="sm" variant="ghost" onClick={onClear}>
        Clear
      </Button>
      <Button data-testid="bulk-publish" size="sm" variant="secondary" onClick={onPublish}>
        Publish
      </Button>
      <Button data-testid="bulk-archive" size="sm" variant="secondary" onClick={onArchive}>
        Archive
      </Button>
      <Button data-testid="bulk-export-json" size="sm" variant="secondary" onClick={onExportAsJSON}>
        Export as JSON
      </Button>
      <Button data-testid="bulk-export" size="sm" variant="secondary" onClick={onExport}>
        Export one file each
      </Button>

      {/* Add tag button + popover */}
      <div className="relative">
        <Button data-testid="bulk-add-tag-btn" size="sm" variant="secondary" onClick={onAddTag}>
          Add tag…
        </Button>
        {addTagOpen && (
          <div
            ref={addTagPopoverRef}
            data-testid="bulk-add-tag-popover"
            onClick={(e) => e.stopPropagation()}
            className="absolute left-0 top-full z-20 mt-1.5 flex min-w-[220px] flex-col gap-2 rounded-lg border border-border bg-surface p-2.5 shadow-lg"
          >
            <input
              ref={addTagInputRef}
              type="text"
              data-testid="bulk-add-tag-input"
              aria-label="Tag name"
              placeholder="Tag name"
              value={addTagText}
              onChange={(e) => setAddTagText(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === 'Enter') {
                  e.preventDefault();
                  handleAddTagSubmit();
                } else if (e.key === 'Escape') {
                  e.preventDefault();
                  onCloseAddTag();
                }
              }}
              className="w-full rounded-md border border-border bg-surface px-2.5 py-1.5 text-sm text-text-primary"
            />
            <Button
              data-testid="bulk-add-tag-submit"
              size="sm"
              variant="primary"
              disabled={addTagText.trim().length === 0}
              onClick={handleAddTagSubmit}
            >
              Add
            </Button>
          </div>
        )}
      </div>

      {/* Remove tag button + popover */}
      <div className="relative">
        <Button
          data-testid="bulk-remove-tag-btn"
          size="sm"
          variant="secondary"
          onClick={onRemoveTag}
          disabled={unionTags.length === 0}
          title={unionTags.length === 0 ? 'None of the selected pipelines has a tag' : 'Remove a tag from every selected pipeline'}
        >
          Remove tag…
        </Button>
        {removeTagOpen && (
          <div
            ref={removeTagPopoverRef}
            data-testid="bulk-remove-tag-popover"
            onClick={(e) => e.stopPropagation()}
            className="absolute left-0 top-full z-20 mt-1.5 flex min-w-[220px] max-w-[320px] flex-col gap-2 rounded-lg border border-border bg-surface p-2.5 shadow-lg"
          >
            <SectionLabel as="div">Click a tag to remove it from all selected</SectionLabel>
            <Inline gap="xs" align="center">
              {unionTags.length === 0 ? (
                <span className="text-xs text-text-tertiary">No tags to remove.</span>
              ) : (
                unionTags.map(tag => (
                  <Button
                    key={tag}
                    data-testid={`bulk-remove-tag-chip-${tag}`}
                    size="sm"
                    variant="danger"
                    onClick={() => onSubmitRemoveTag(tag)}
                  >
                    {tag} ✕
                  </Button>
                ))
              )}
            </Inline>
          </div>
        )}
      </div>

      <div className="ml-auto">
        <Button data-testid="bulk-delete" size="sm" variant="danger-solid" onClick={onDelete}>
          Delete {count}
        </Button>
      </div>

      {/*
        LEGACY ALIAS. There used to be two Delete buttons in this bar —
        "Delete selected" and a red "Delete" — that opened the same confirm
        dialog, and two specs each picked a different one. One visible delete
        control is the honest number; this keeps the other testid addressable
        without putting a second, identical button in front of anybody.
      */}
      <VisuallyHidden>
        <button
          type="button"
          tabIndex={-1}
          aria-hidden
          data-testid="bulk-delete-confirm-prompt"
          onClick={onDeleteWithConfirm}
        >
          Delete selected
        </button>
      </VisuallyHidden>
    </div>
  );
}

// ---------------------------------------------------------------------------
// Page
// ---------------------------------------------------------------------------

export default function PipelinesPage() {
  const navigate = useNavigate();
  const { userId } = useIdentityContext();
  const { toast } = useToast();
  const { triggerRun, isTriggering } = useTriggerRun();
  const [searchParams, setSearchParams] = useSearchParams();

  const [rows, setRows] = useState<PipelineRow[]>([]);
  const [search, setSearch] = useState('');
  const [triggerFilter, setTriggerFilter] = useState<TriggerFilter>('all');
  const [sortKey, setSortKey] = useState<SortKey>('updated');
  const [sortDir, setSortDir] = useState<SortDir>('desc');

  // Status filter is URL-bound (multi-select) for shareable links + back-button
  // restore. Missing param → DEFAULT_STATUS_KEYS (drafts + published, no
  // archived). Empty string → empty Set, which by convention means "all" so
  // links built by the toolbar's clear-all action don't trip the default.
  const statusFilterParsed = useMemo(
    () => parseStatusParam(searchParams.get('status')),
    [searchParams],
  );
  const statusFilter: Set<StatusKey> = useMemo(() => {
    if (statusFilterParsed == null) return new Set<StatusKey>(DEFAULT_STATUS_KEYS);
    return statusFilterParsed;
  }, [statusFilterParsed]);
  // Was the URL explicit (vs. default)? Tracks the difference so the user can
  // reach "show every status including archived" by clicking the Archived chip.
  const statusExplicit = statusFilterParsed != null;

  const updateStatusParam = (next: Set<StatusKey>) => {
    const params = new URLSearchParams(searchParams);
    // Build the canonical csv (sorted to keep URLs deterministic).
    if (next.size === 0) {
      // Empty Set → encode as empty string so the URL is explicit (and
      // semantically distinct from the missing-param default).
      params.set('status', '');
    } else {
      const csv = STATUS_KEYS.filter(k => next.has(k)).join(',');
      params.set('status', csv);
    }
    setSearchParams(params, { replace: true });
  };

  const toggleStatusKey = (k: StatusKey) => {
    const base: Set<StatusKey> = statusExplicit
      ? new Set(statusFilter)
      : new Set(DEFAULT_STATUS_KEYS);
    if (base.has(k)) base.delete(k);
    else base.add(k);
    updateStatusParam(base);
  };

  // Health filter — same URL-bound shape as status, but with no default set:
  // absent means "no health filter", not "some subset".
  const healthFilter = useMemo(
    () => parseHealthParam(searchParams.get('health')),
    [searchParams],
  );

  const toggleHealthKey = (k: HealthKey) => {
    const base = new Set<HealthKey>(healthFilter ?? []);
    if (base.has(k)) base.delete(k);
    else base.add(k);
    const params = new URLSearchParams(searchParams);
    if (base.size === 0) params.delete('health');
    else params.set('health', HEALTH_KEYS.filter(x => base.has(x)).join(','));
    setSearchParams(params, { replace: true });
  };

  const clearAllFilters = () => {
    setSearch('');
    setTriggerFilter('all');
    const params = new URLSearchParams(searchParams);
    params.delete('status');
    params.delete('health');
    setSearchParams(params, { replace: true });
  };

  const [newModalOpen, setNewModalOpen] = useState(false);
  const [templatesModalOpen, setTemplatesModalOpen] = useState(false);
  const [deleteId, setDeleteId] = useState<string | null>(null);

  // ─── Bulk selection state ─────────────────────────────────────────────────
  //
  // Mini state machine:
  //   idle               ── click [Select] ──▶ selectionMode=true
  //   selectionMode      ── click card       ──▶ selected += id
  //   selected.size > 0  ── bulk action bar shows
  //                      ── Clear / Escape    ──▶ selected = ∅
  //                      ── Cmd/Ctrl+A        ──▶ selected = allFiltered
  //                      ── Delete/Backspace  ──▶ bulkDeleteOpen = true
  //                      ── Add tag           ──▶ addTagPopoverOpen = true
  //                      ── Remove tag        ──▶ removeTagPopoverOpen = true
  //                      ── Export all        ──▶ staggered downloadJSON loop
  const [loadError, setLoadError] = useState<string | null>(null);
  const [selectionMode, setSelectionMode] = useState(false);
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [bulkDeleteOpen, setBulkDeleteOpen] = useState(false);
  const [addTagOpen, setAddTagOpen] = useState(false);
  const [removeTagOpen, setRemoveTagOpen] = useState(false);
  // Most recently clicked row index (in the visible/filtered list). Used to
  // anchor the shift-click range select.
  const lastClickedIdxRef = useRef<number | null>(null);

  // Load / refresh from storage.
  //
  // ONE request: the defs list route returns full definitions, so the old
  // per-id `loadPipeline` loop here was a 1+N fan-out (~95 extra GETs per
  // visit) that helped exhaust the read budget. And a failure must become a
  // rendered, retryable state — an unhandled rejection out of this effect
  // used to be a PAGEERROR (`loadPipelineRemote failed (429)`).
  const refresh = useCallback(async () => {
    try {
      const defs = await listPipelinesFull();
      setRows(defs.map((def) => toRow(def)));
      // `listPipelinesFull` silently serves the localStorage cache while the
      // rate-limit cool-down is open — say so instead of looking empty/stale.
      setLoadError(
        isRateLimited()
          ? 'API rate limit hit — showing cached pipelines. Retry in a minute.'
          : null,
      );
    } catch (err) {
      setLoadError(err instanceof Error ? err.message : String(err));
    }
  }, []);

  useEffect(() => { void refresh(); }, [refresh]);

  // ─── Filter + sort pipeline (client-side) ─────────────────────────────────

  // PASS 1 — everything the definition alone can decide, newest-edited first.
  //
  // Split from pass 2 on purpose: this is what feeds the run-history probe, so
  // it must NOT depend on health. If it did, turning on the "Failing" chip
  // would change the probe set, which would change which rows have health,
  // which would change the filter — a list that reshuffles under its own
  // feedback.
  const matchedRows = useMemo(() => {
    const q = search.trim().toLowerCase();
    const filtered = rows.filter(r => {
      if (q) {
        // Match name OR any tag substring — tag filtering chip stays hidden by
        // default, but free-text search should still find tagged pipelines.
        const nameHit = (r.name ?? '').toLowerCase().includes(q);
        const tagHit = r.tags.some(t => t.toLowerCase().includes(q));
        if (!nameHit && !tagHit) return false;
      }
      // Empty Set with `statusExplicit=true` means "match all" (the user has
      // expressed intent to see everything). The default (no URL param) uses
      // DEFAULT_STATUS_KEYS, which excludes 'archived'.
      if (!(statusExplicit && statusFilter.size === 0)) {
        if (!statusFilter.has(r.status as StatusKey)) return false;
      }
      if (triggerFilter !== 'all' && triggerCategory(r.triggerBinding) !== triggerFilter) return false;
      return true;
    });
    return [...filtered].sort((a, b) => (b.updatedAt ?? '').localeCompare(a.updatedAt ?? ''));
  }, [rows, search, statusFilter, statusExplicit, triggerFilter]);

  // The probe order IS the on-screen order, so the rows a person is actually
  // looking at are the ones that get a real answer within the budget.
  const probeIds = useMemo(() => matchedRows.map(r => r.id), [matchedRows]);
  const { health, probedIds, degraded: healthDegraded, loading: healthLoading } =
    usePipelineHealth(probeIds);

  const probedSet = useMemo(() => new Set(probedIds), [probedIds]);
  /** True when there are more matches than the probe could cover. */
  const healthTruncated = matchedRows.length > MAX_PROBED;

  // PASS 2 — health filter, then the user's chosen sort.
  const visibleRows = useMemo(() => {
    const filtered = healthFilter
      ? matchedRows.filter(r => {
          const state: HealthState = health[r.id]?.state ?? 'unknown';
          return (HEALTH_KEYS as readonly string[]).includes(state)
            && healthFilter.has(state as HealthKey);
        })
      : matchedRows;

    // Null-safe comparisons throughout: a single malformed/legacy index entry
    // (e.g. a pipeline created out-of-band without name/createdAt) must not
    // crash the entire list with "Cannot read properties of undefined".
    const dir = sortDir === 'asc' ? 1 : -1;
    const sorted = [...filtered];
    sorted.sort((a, b) => {
      switch (sortKey) {
        case 'name':
          return dir * (a.name ?? '').localeCompare(b.name ?? '', undefined, { sensitivity: 'base' });
        case 'created':
          return dir * (a.createdAt ?? '').localeCompare(b.createdAt ?? '');
        case 'status':
          return dir * (STATUS_KEYS.indexOf(a.status as StatusKey) - STATUS_KEYS.indexOf(b.status as StatusKey));
        case 'lastRun': {
          const ra = healthRank(health[a.id]?.state ?? 'unknown');
          const rb = healthRank(health[b.id]?.state ?? 'unknown');
          if (ra !== rb) return dir * (ra - rb);
          // Same verdict — newest run first, regardless of direction. Sorting
          // ties by run time backwards is never what anybody wanted.
          const ta = health[a.id]?.lastRun?.startedAt ?? '';
          const tb = health[b.id]?.lastRun?.startedAt ?? '';
          return tb.localeCompare(ta);
        }
        default:
          return dir * (a.updatedAt ?? '').localeCompare(b.updatedAt ?? '');
      }
    });
    return sorted;
  }, [matchedRows, healthFilter, health, sortKey, sortDir]);

  const toggleSort = useCallback((key: SortKey) => {
    setSortKey((prevKey) => {
      setSortDir((prevDir) => (prevKey === key ? (prevDir === 'asc' ? 'desc' : 'asc') : NATURAL_DIR[key]));
      return key;
    });
  }, []);

  // Union of tags across the selected rows (for the "Remove tag…" popover).
  const selectedUnionTags = useMemo(() => {
    const tagSet = new Set<string>();
    for (const r of rows) {
      if (!selected.has(r.id)) continue;
      for (const t of r.tags) tagSet.add(t);
    }
    return Array.from(tagSet).sort((a, b) => a.localeCompare(b));
  }, [rows, selected]);

  const filteredIds = useMemo(() => visibleRows.map(r => r.id), [visibleRows]);

  // ─── Handlers ────────────────────────────────────────────────────────────

  const clearSelection = useCallback(() => {
    setSelected(new Set());
    setAddTagOpen(false);
    setRemoveTagOpen(false);
  }, []);

  const handleToggleSelect = (id: string, shiftKey = false) => {
    const visible = visibleRows;
    const idx = visible.findIndex(r => r.id === id);
    // Snapshot the anchor BEFORE we update the ref below — the setSelected
    // updater runs during commit, by which time `lastClickedIdxRef.current`
    // would already hold the new idx and the range collapses to a single row.
    const anchorIdx = lastClickedIdxRef.current;
    if (idx !== -1) lastClickedIdxRef.current = idx;
    setSelected(prev => {
      const next = new Set(prev);
      const turnOn = !next.has(id);
      // Shift-click range: extend from anchorIdx → idx.
      if (shiftKey && anchorIdx != null && idx !== -1) {
        const lo = Math.min(anchorIdx, idx);
        const hi = Math.max(anchorIdx, idx);
        for (let i = lo; i <= hi; i++) {
          const r = visible[i];
          if (!r) continue;
          if (turnOn) next.add(r.id);
          else next.delete(r.id);
        }
      } else if (turnOn) {
        next.add(id);
      } else {
        next.delete(id);
      }
      return next;
    });
  };

  const handleSelectAllFiltered = useCallback(() => {
    setSelected(new Set(filteredIds));
  }, [filteredIds]);

  // Header "select-all-visible" checkbox — toggles all visible rows. If every
  // visible row is already selected, this acts as "deselect all visible".
  const allVisibleSelected =
    visibleRows.length > 0 && visibleRows.every(r => selected.has(r.id));
  const someVisibleSelected =
    !allVisibleSelected && visibleRows.some(r => selected.has(r.id));

  const handleHeaderToggleAll = () => {
    setSelected(prev => {
      const next = new Set(prev);
      if (allVisibleSelected) {
        for (const r of visibleRows) next.delete(r.id);
      } else {
        for (const r of visibleRows) next.add(r.id);
      }
      return next;
    });
    // Selecting via header re-arms `selectionMode` so the checkboxes stay
    // visible on every card.
    if (!selectionMode) setSelectionMode(true);
  };

  const handleCreate = async (name: string) => {
    const def = await createPipeline({ name, createdBy: userId });
    setNewModalOpen(false);
    navigate(`/pipelines/${def.id}`);
  };

  // "Try the demo pipeline" is a CREATE, and it carried the SAME optimistic-lock
  // bug `handleSelectTemplate` was fixed for below — plus two more.
  //
  //   1. `createDemoPipeline` calls the LOCAL `savePipeline` on its way out
  //      (persistence/pipelineStorage.ts:455), and that mutates `def.version`
  //      0 -> 1. The remote save then forwards `expectedVersion: 1` for a row
  //      the server has never seen (version 0) and is correctly refused with a
  //      409. So the demo pipeline was NEVER persisted for anyone.
  //   2. The rejection was unhandled — `void savePipeline(def).then(...)` with
  //      no `.catch` — so it surfaced as an uncaught "pipeline modified by
  //      another writer (current version 0)" page error.
  //   3. It navigated to the editor regardless, which is exactly the "a failed
  //      create renders as ✓ Saved" behaviour the template path already fixed.
  //
  // Verified in the browser from an empty workspace: 409 on the PUT, uncaught
  // page error, editor opened anyway, and the pipeline gone after a reload.
  const handleSpawnDemo = async () => {
    const def: PipelineDefinition = { ...createDemoPipeline(userId), version: 0 };
    try {
      await savePipeline(def);
    } catch (err) {
      toast(`Could not create the demo pipeline: ${(err as Error).message}`, { type: 'error' });
      return;
    }
    void refresh();
    navigate(`/pipelines/${def.id}`);
  };

  const handleSelectTemplate = async (template: PipelineTemplate) => {
    // Spawning from a template is a CREATE, not an update. `savePipeline`
    // forwards `def.version` as the `expectedVersion` optimistic lock, and the
    // server reports a not-yet-stored pipeline as version 0 — so the create
    // must declare version 0 ("no stored row yet"). Templates ship version 1
    // as *template* metadata; carrying that onto a brand-new pipeline asserts
    // a stored row that does not exist and the server correctly 409s.
    // `createPipeline` and `duplicatePipeline` already use 0 for the same
    // reason; this was the one spawn site that didn't.
    const def: PipelineDefinition = { ...template.build(userId), version: 0 };
    setTemplatesModalOpen(false);
    try {
      await savePipeline(def);
    } catch (err) {
      // Never navigate to an editor for a pipeline the server refused — that
      // is what made a failed create render as "✓ Saved".
      toast(`Could not create "${def.name}": ${(err as Error).message}`, { type: 'error' });
      return;
    }
    void refresh();
    navigate(`/pipelines/${def.id}`);
  };

  const handleOpen = (id: string) => navigate(`/pipelines/${id}`);

  const handleRun = async (row: PipelineRow) => {
    if (row.status !== 'published') {
      toast('Run requires published state', { type: 'warning' });
      return;
    }
    if (isTriggering) return;
    // Dispatch a manual trigger with empty payload via Agent 1's hook, then
    // route to the editor so the user sees the live execution. On failure we
    // still navigate so they can inspect/retry from the editor surface.
    try {
      const runId = await triggerRun(row.id, {});
      if (runId) {
        toast(`Run started for "${row.name}"`, { type: 'success' });
      } else {
        toast('Could not start run', { type: 'error' });
      }
    } catch (err) {
      toast(`Run failed: ${(err as Error).message}`, { type: 'error' });
    } finally {
      navigate(`/pipelines/${row.id}`);
    }
  };

  /**
   * Publish one pipeline from its row.
   *
   * The failure this exists to make legible: `publishPipeline` refuses a
   * definition that does not validate, and until now the only publish path
   * from this page was the bulk bar, which reported that as a bare count
   * ("blocked 1 with validation errors") with no way to see which rule broke.
   * A single-row publish can name the pipeline and point at the editor, which
   * is the only place the errors are actually shown.
   */
  const handlePublishOne = async (row: PipelineRow) => {
    try {
      const res = await publishPipeline(row.id);
      if (res) {
        void refresh();
        toast(`Published "${row.name}" — it can run now`, { type: 'success' });
      } else {
        toast(`Could not publish "${row.name}"`, { type: 'error' });
      }
    } catch (err) {
      if (err instanceof PublishBlockedError) {
        toast(
          `"${row.name}" has validation errors and cannot be published. Opening the editor…`,
          { type: 'warning' },
        );
        navigate(`/pipelines/${row.id}`);
        return;
      }
      toast(
        `Publish failed: ${err instanceof Error ? err.message : String(err)}`,
        { type: 'error' },
      );
    }
  };

  /** Archive/unarchive a single row — the toggle the bulk bar already had. */
  const handleArchiveOne = async (row: PipelineRow) => {
    const def = await loadPipeline(row.id);
    if (!def) {
      toast(`Could not load "${row.name}"`, { type: 'error' });
      return;
    }
    const wasArchived = def.status === 'archived';
    def.status = wasArchived ? 'draft' : 'archived';
    await savePipeline(def);
    void refresh();
    toast(
      wasArchived ? `Unarchived "${row.name}"` : `Archived "${row.name}"`,
      { type: 'success' },
    );
  };

  const handleDuplicate = (id: string) => {
    const clone = duplicatePipeline(id);
    if (clone) {
      void savePipeline(clone).then(() => refresh());
      toast(`Duplicated as "${clone.name}"`, { type: 'success' });
    }
  };

  const handleExport = (row: PipelineRow) => {
    const json = exportPipelineJSON(row.id);
    if (!json) {
      toast('Export failed', { type: 'error' });
      return;
    }
    downloadJSON(`${slugify(row.name)}.pipeline.json`, json);
  };

  const handleDeleteConfirm = async () => {
    if (!deleteId) return;
    // `deletePipeline` removes the local copy FIRST and then calls the server.
    // Without this catch a server failure was an unhandled rejection: the modal
    // stayed open, nothing was said, and the pipeline was gone from this
    // browser while still alive on the server — so it reappeared at the next
    // refresh with no explanation. Refreshing on the way out is what makes the
    // list tell the truth either way.
    try {
      await deletePipeline(deleteId);
      toast('Pipeline deleted', { type: 'success' });
    } catch (err) {
      toast(`Could not delete the pipeline: ${(err as Error).message}`, { type: 'error' });
    } finally {
      setDeleteId(null);
      void refresh();
    }
  };

  const deleteRow = deleteId ? rows.find(r => r.id === deleteId) : null;

  // ─── Bulk action handlers ────────────────────────────────────────────────

  const handleBulkExport = () => {
    // N staggered downloads (100ms apart) to dodge browser download throttling.
    const ids = Array.from(selected);
    if (ids.length === 0) return;
    ids.forEach((id, i) => {
      window.setTimeout(() => {
        const row = rows.find(r => r.id === id);
        const json = exportPipelineJSON(id);
        if (!row || !json) return;
        downloadJSON(
          `${slugify(row.name)}-${todayStamp()}.pipeline.json`,
          json,
        );
      }, i * 100);
    });
    toast(`Exported ${ids.length} pipeline${ids.length === 1 ? '' : 's'}`, { type: 'success' });
  };

  const handleBulkAddTagSubmit = async (tag: string) => {
    const ids = Array.from(selected);
    for (const id of ids) {
      const def = await loadPipeline(id);
      if (!def) continue;
      const current = def.tags ?? [];
      if (current.includes(tag)) continue;
      def.tags = [...current, tag];
      await savePipeline(def);
    }
    setAddTagOpen(false);
    void refresh();
    toast(`Added tag "${tag}" to ${ids.length} pipeline${ids.length === 1 ? '' : 's'}`, { type: 'success' });
  };

  const handleBulkRemoveTagSubmit = async (tag: string) => {
    const ids = Array.from(selected);
    for (const id of ids) {
      const def = await loadPipeline(id);
      if (!def) continue;
      const current = def.tags ?? [];
      if (!current.includes(tag)) continue;
      def.tags = current.filter(t => t !== tag);
      await savePipeline(def);
    }
    void refresh();
    toast(`Removed tag "${tag}" from ${ids.length} pipeline${ids.length === 1 ? '' : 's'}`, { type: 'success' });
  };

  const handleBulkDeleteConfirm = async () => {
    const ids = Array.from(selected);
    // One failure used to abort the loop, leaving some deleted and some not,
    // with no toast at all. Each is attempted and the count reported is the one
    // that actually happened.
    const failed: string[] = [];
    for (const id of ids) {
      try {
        await deletePipeline(id);
      } catch {
        failed.push(id);
      }
    }
    setBulkDeleteOpen(false);
    clearSelection();
    void refresh();
    const deleted = ids.length - failed.length;
    if (failed.length === 0) {
      toast(`Deleted ${deleted} pipeline${deleted === 1 ? '' : 's'}`, { type: 'success' });
    } else if (deleted === 0) {
      toast(`Could not delete ${failed.length} pipeline${failed.length === 1 ? '' : 's'}`, { type: 'error' });
    } else {
      toast(`Deleted ${deleted} of ${ids.length}; ${failed.length} could not be deleted`, { type: 'error' });
    }
  };

  // ─── New bulk actions: publish / archive / export-as-JSON / delete ─────────
  //
  // publish/archive are optimistic (easy to undo). delete opens a modal.

  const handleBulkPublish = async () => {
    const ids = Array.from(selected);
    if (ids.length === 0) return;
    let publishedCount = 0;
    let skippedCount = 0;
    let blockedCount = 0;
    for (const id of ids) {
      const def = await loadPipeline(id);
      if (!def) continue;
      if (def.status === 'published') {
        skippedCount += 1;
        continue;
      }
      try {
        const res = await publishPipeline(id);
        if (res) publishedCount += 1;
      } catch (err) {
        // Validation errors block publish here exactly as they do in the
        // editor — an empty-prompt pipeline must not go live via bulk publish.
        if (err instanceof PublishBlockedError) {
          blockedCount += 1;
          continue;
        }
        throw err;
      }
    }
    void refresh();
    const parts = [`Published ${publishedCount}`];
    if (skippedCount > 0) parts.push(`skipped ${skippedCount} already published`);
    if (blockedCount > 0) {
      parts.push(`blocked ${blockedCount} with validation errors`);
    }
    toast(parts.join('; '), { type: blockedCount > 0 ? 'warning' : 'success' });
  };

  const handleBulkArchive = async () => {
    const ids = Array.from(selected);
    if (ids.length === 0) return;
    let archivedCount = 0;
    let unarchivedCount = 0;
    for (const id of ids) {
      const def = await loadPipeline(id);
      if (!def) continue;
      const wasArchived = def.status === 'archived';
      if (wasArchived) {
        def.status = 'draft';
        unarchivedCount += 1;
      } else {
        def.status = 'archived';
        archivedCount += 1;
      }
      await savePipeline(def);
    }
    void refresh();
    const parts: string[] = [];
    if (archivedCount > 0) parts.push(`Archived ${archivedCount}`);
    if (unarchivedCount > 0) parts.push(`Unarchived ${unarchivedCount}`);
    toast(parts.join(' · ') || 'No pipelines changed', { type: 'success' });
  };

  const handleBulkExportAsJSON = async () => {
    const ids = Array.from(selected);
    if (ids.length === 0) return;
    const defs: PipelineDefinition[] = [];
    for (const id of ids) {
      const def = await loadPipeline(id);
      if (def) defs.push(def);
    }
    if (defs.length === 0) {
      toast('Export failed', { type: 'error' });
      return;
    }
    const ts = new Date().toISOString().replace(/[:.]/g, '-');
    downloadJSON(`pipelines-${ts}.json`, JSON.stringify(defs, null, 2));
    toast(
      `Exported ${defs.length} pipeline${defs.length === 1 ? '' : 's'}`,
      { type: 'success' },
    );
  };

  // ─── Keyboard shortcuts ──────────────────────────────────────────────────
  //
  // Escape         → clear selection + exit selection mode (if no popovers/modals open)
  // Cmd/Ctrl+A     → select all filtered rows (only when selectionMode is on)
  // Delete/Backspace → open bulk delete modal (when selected.size > 0)
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      // Don't hijack keys while typing in inputs / textareas / contenteditable.
      const target = e.target as HTMLElement | null;
      if (target) {
        const tag = target.tagName;
        if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT' || target.isContentEditable) {
          return;
        }
      }

      if (e.key === 'Escape') {
        // Escape clears selection. Let any open modal handle its own Escape
        // first; if we got here the card isn't focused inside a modal.
        if (selected.size > 0 || selectionMode || addTagOpen || removeTagOpen) {
          setAddTagOpen(false);
          setRemoveTagOpen(false);
          clearSelection();
          setSelectionMode(false);
        }
        return;
      }

      const isMod = e.metaKey || e.ctrlKey;
      if (isMod && (e.key === 'a' || e.key === 'A')) {
        if (selectionMode) {
          e.preventDefault();
          handleSelectAllFiltered();
        }
        return;
      }

      if ((e.key === 'Delete' || e.key === 'Backspace') && selected.size > 0) {
        // Avoid stealing Backspace while a modal is open (the modal owns it).
        if (!bulkDeleteOpen && !deleteId && !newModalOpen && !templatesModalOpen) {
          e.preventDefault();
          setBulkDeleteOpen(true);
        }
      }
    };

    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [
    selected, selectionMode, addTagOpen, removeTagOpen,
    bulkDeleteOpen, deleteId, newModalOpen, templatesModalOpen,
    clearSelection, handleSelectAllFiltered,
  ]);

  // ─── Render ──────────────────────────────────────────────────────────────

  const hasAnyPipelines = rows.length > 0;
  const anySelected = selected.size > 0;
  const filtersActive =
    search.trim() !== '' || triggerFilter !== 'all' || healthFilter != null || statusExplicit;

  const sortProps = (key: SortKey, testId: string) => ({
    sortable: true,
    sortDirection: sortKey === key ? sortDir : null,
    'aria-sort': (sortKey === key
      ? sortDir === 'asc' ? 'ascending' : 'descending'
      : 'none') as 'ascending' | 'descending' | 'none',
    'data-testid': testId,
    tabIndex: 0,
    onClick: () => toggleSort(key),
    onKeyDown: (e: React.KeyboardEvent<HTMLTableCellElement>) => {
      if (e.key === 'Enter' || e.key === ' ') {
        e.preventDefault();
        toggleSort(key);
      }
    },
  });

  return (
    <div data-testid="pipelines-page" className="flex h-full flex-col overflow-hidden">
      <div className="min-h-0 flex-1 overflow-y-auto px-4 pb-8">
        <PageHeader
          title="Pipelines"
          description="Every pipeline in this workspace, and how its last run went."
          className="mb-4"
          actions={
            <Inline gap="sm" align="center">
              <Button data-testid="metrics-btn" variant="secondary" size="sm" onClick={() => navigate('/pipelines/metrics')}>
                Metrics
              </Button>
              {/*
                `/pipelines/dlq` is a real route with a fully-wired inspector
                behind it, and this is the only link to it anywhere in the app.
                Without it the dead-letter queue is reachable by typing a URL.
              */}
              <Button data-testid="dlq-btn" variant="secondary" size="sm" onClick={() => navigate('/pipelines/dlq')}>
                Dead letters
              </Button>
              <Button data-testid="all-runs-btn" variant="secondary" size="sm" onClick={() => navigate('/pipelines/runs')}>
                All runs
              </Button>
              <Button data-testid="templates-btn" variant="secondary" size="sm" onClick={() => setTemplatesModalOpen(true)}>
                Templates
              </Button>
              <Button data-testid="new-pipeline-btn" variant="primary" size="sm" onClick={() => setNewModalOpen(true)}>
                <span className="text-base leading-none">+</span>
                New Pipeline
              </Button>
            </Inline>
          }
        />

        {/* Load failure — rendered and retryable, never a PAGEERROR. */}
        {loadError && (
          <Banner
            variant="error"
            title="Couldn't load pipelines"
            data-testid="pipelines-load-error"
            className="mb-3"
          >
            <Inline gap="sm" align="center">
              <span>{loadError}</span>
              <Button data-testid="pipelines-load-retry" size="sm" variant="secondary" onClick={() => void refresh()}>
                Retry
              </Button>
            </Inline>
          </Banner>
        )}

        {/*
          Say out loud when the last-run column is incomplete. The run-history
          probe is capped (see usePipelineHealth) and a 429 can cut it shorter
          still; a column of "—" that does not explain itself reads as "these
          pipelines never ran", which is the opposite of the truth.
        */}
        {hasAnyPipelines && !healthLoading && (healthDegraded || healthTruncated) && (
          <Banner variant="info" data-testid="pipelines-health-partial" className="mb-3">
            {healthDegraded
              ? 'Hit the API rate limit while loading run history — some rows show a cached or unknown last run.'
              : `Last-run status is loaded for the ${MAX_PROBED} most recently edited matches; the rest show “—”. Narrow the list with search or a filter to cover the ones you care about.`}
          </Banner>
        )}

        {hasAnyPipelines && (
          <div className="mb-3 flex flex-col gap-2">
            <Inline gap="sm" align="center" className="min-w-0">
              {/* ui-components' primitive, not a native input. It already
                  owns the indeterminate property (which is a DOM property, not
                  an attribute, so it cannot be set from JSX) and paints with
                  `accent-primary`. The hand-rolled version this replaces
                  styled itself `accent-[var(--color-accent-solid)]` — a token
                  that is defined nowhere, so the colour silently fell back to
                  the browser default. */}
              <Checkbox
                data-testid="pipeline-select-all"
                aria-label="Select all visible pipelines"
                checked={allVisibleSelected}
                indeterminate={someVisibleSelected}
                onChange={handleHeaderToggleAll}
              />
              {/* `data-testid` lands on the <input> itself, so the e2e
                  helpers that type into `pipeline-search` still work. */}
              <SearchInput
                value={search}
                onChange={setSearch}
                placeholder="Search pipelines"
                aria-label="Search pipelines by name or tag"
                className="w-64"
                data-testid="pipeline-search"
              />
              <SectionLabel data-testid="pipelines-count">
                {visibleRows.length === rows.length
                  ? `${rows.length} pipeline${rows.length === 1 ? '' : 's'}`
                  : `${visibleRows.length} of ${rows.length}`}
              </SectionLabel>
              <div className="ml-auto flex items-center gap-2">
                <DropdownMenu
                  trigger={<span className="text-xs">{TRIGGER_LABEL[triggerFilter]}</span>}
                  triggerLabel="Filter by trigger"
                  align="end"
                  data-testid="trigger-filter"
                  sections={[{
                    items: (Object.keys(TRIGGER_LABEL) as TriggerFilter[]).map((t) => ({
                      label: TRIGGER_LABEL[t],
                      active: triggerFilter === t,
                      onSelect: () => setTriggerFilter(t),
                    })),
                  }]}
                />
                <DropdownMenu
                  trigger={<span className="text-xs">Sort: {SORT_LABEL[sortKey]}</span>}
                  triggerLabel="Sort pipelines"
                  align="end"
                  data-testid="sort-key"
                  sections={[{
                    items: (Object.keys(SORT_LABEL) as SortKey[]).map((k) => ({
                      label: SORT_LABEL[k],
                      active: sortKey === k,
                      onSelect: () => { setSortKey(k); setSortDir(NATURAL_DIR[k]); },
                    })),
                  }]}
                />
              </div>
            </Inline>

            <Inline gap="xs" align="center" className="min-w-0">
              <SectionLabel>Status</SectionLabel>
              <div role="group" aria-label="Filter by pipeline status" className="flex gap-1.5">
                {STATUS_KEYS.map((s) => {
                  const active = statusExplicit
                    ? statusFilter.has(s)
                    : (DEFAULT_STATUS_KEYS as readonly StatusKey[]).includes(s);
                  return (
                    <FilterChip
                      key={s}
                      active={active}
                      data-testid={`status-chip-${s}`}
                      onClick={() => toggleStatusKey(s)}
                    >
                      {STATUS_LABEL[s]}
                    </FilterChip>
                  );
                })}
              </div>
              <span className="mx-1 text-text-tertiary" aria-hidden>·</span>
              <SectionLabel>Last run</SectionLabel>
              <div role="group" aria-label="Filter by last run outcome" className="flex gap-1.5">
                {HEALTH_KEYS.map((h) => (
                  <FilterChip
                    key={h}
                    active={healthFilter?.has(h) ?? false}
                    dot={h === 'failed' || h === 'attention'}
                    color={h === 'failed' ? toneVar('danger') : h === 'attention' ? toneVar('warning') : undefined}
                    data-testid={`health-chip-${h}`}
                    onClick={() => toggleHealthKey(h)}
                  >
                    {HEALTH_LABEL[h]}
                  </FilterChip>
                ))}
              </div>
              {filtersActive && (
                <Button data-testid="clear-filters" size="sm" variant="ghost" onClick={clearAllFilters}>
                  Clear filters
                </Button>
              )}
            </Inline>
          </div>
        )}

        {anySelected && (
          <BulkActionBar
            count={selected.size}
            onClear={clearSelection}
            onExport={handleBulkExport}
            onExportAsJSON={handleBulkExportAsJSON}
            onPublish={() => {
              handleBulkPublish().catch((err) => {
                toast(
                  `Bulk publish failed: ${err instanceof Error ? err.message : String(err)}`,
                  { type: 'error' },
                );
              });
            }}
            onArchive={handleBulkArchive}
            onAddTag={() => { setAddTagOpen(v => !v); setRemoveTagOpen(false); }}
            onRemoveTag={() => { setRemoveTagOpen(v => !v); setAddTagOpen(false); }}
            onDelete={() => setBulkDeleteOpen(true)}
            onDeleteWithConfirm={() => setBulkDeleteOpen(true)}
            addTagOpen={addTagOpen}
            removeTagOpen={removeTagOpen}
            onSubmitAddTag={handleBulkAddTagSubmit}
            onSubmitRemoveTag={handleBulkRemoveTagSubmit}
            onCloseAddTag={() => setAddTagOpen(false)}
            onCloseRemoveTag={() => setRemoveTagOpen(false)}
            unionTags={selectedUnionTags}
          />
        )}

        {/* ── The list ── */}
        {!hasAnyPipelines ? (
          <EmptyState
            testId="pipelines-empty"
            icon="🔀"
            title="No pipelines yet"
            body="A pipeline is a chain of steps you trigger by hand, on a schedule, or from a document event. Start from a template if you'd rather see one working first."
            action={
              // Hand-built rather than EmptyState's `actions` list because
              // `EmptyStateAction` carries no testid and `empty-state-demo` /
              // `empty-state-templates` are addressed by the e2e specs.
              <Inline gap="sm" align="center" justify="center">
                <Button data-testid="empty-state-new" variant="primary" onClick={() => setNewModalOpen(true)}>
                  + New Pipeline
                </Button>
                <Button data-testid="empty-state-templates" variant="secondary" onClick={() => setTemplatesModalOpen(true)}>
                  Browse templates
                </Button>
                <Button data-testid="empty-state-demo" variant="secondary" onClick={handleSpawnDemo}>
                  Try the demo pipeline
                </Button>
              </Inline>
            }
          />
        ) : visibleRows.length === 0 ? (
          <EmptyState
            testId="filtered-empty"
            title="No pipelines match these filters"
            body={
              healthFilter && healthTruncated
                ? 'Nothing matched — note that last-run status is only loaded for the most recently edited pipelines, so a filter on it can hide rows that were never measured.'
                : 'Try a shorter search, or clear the filters to see everything.'
            }
            actionLabel="Clear filters"
            onAction={clearAllFilters}
          />
        ) : (
          <div className="overflow-x-auto rounded-lg border border-border">
            <Table data-testid="pipeline-table">
              <TableHead>
                <TableRow>
                  <TableTh className="w-8 py-2">
                    <VisuallyHidden>Select</VisuallyHidden>
                  </TableTh>
                  <TableTh className="py-2" {...sortProps('name', 'pipeline-sort-name')}>Name</TableTh>
                  <TableTh className="py-2" {...sortProps('status', 'pipeline-sort-status')}>Status</TableTh>
                  <TableTh className="py-2" {...sortProps('lastRun', 'pipeline-sort-lastrun')}>Last run</TableTh>
                  <TableTh className="py-2">Trigger</TableTh>
                  <TableTh className="py-2">Size</TableTh>
                  <TableTh className="py-2" {...sortProps('updated', 'pipeline-sort-updated')}>Edited</TableTh>
                  <TableTh className="py-2 text-right">
                    <VisuallyHidden>Actions</VisuallyHidden>
                  </TableTh>
                </TableRow>
              </TableHead>
              <TableBody data-testid="pipeline-grid">
                {visibleRows.map(row => (
                  <PipelineCard
                    key={row.id}
                    row={row}
                    health={probedSet.has(row.id) || health[row.id] ? health[row.id] : undefined}
                    onOpen={() => handleOpen(row.id)}
                    onRun={() => { void handleRun(row); }}
                    onPublish={() => { void handlePublishOne(row); }}
                    onDuplicate={() => handleDuplicate(row.id)}
                    onExport={() => handleExport(row)}
                    onArchive={() => { void handleArchiveOne(row); }}
                    onDelete={() => setDeleteId(row.id)}
                    onViewRuns={() => navigate(`/pipelines/${row.id}/runs`)}
                    selectionMode={selectionMode}
                    selected={selected.has(row.id)}
                    onToggleSelect={(shift) => handleToggleSelect(row.id, shift)}
                  />
                ))}
              </TableBody>
            </Table>
          </div>
        )}
      </div>

      {/* ── New pipeline modal ── */}
      <NewPipelineModal
        open={newModalOpen}
        onClose={() => setNewModalOpen(false)}
        onCreate={handleCreate}
      />

      {/* ── Templates modal ── */}
      <TemplatesModal
        open={templatesModalOpen}
        onClose={() => setTemplatesModalOpen(false)}
        onSelect={handleSelectTemplate}
      />

      {/* ── Single delete confirmation modal ── */}
      <Modal
        open={!!deleteId}
        onClose={() => setDeleteId(null)}
        title="Delete pipeline?"
        maxWidth={400}
        footer={
          <>
            <Button data-testid="delete-pipeline-cancel" variant="secondary" onClick={() => setDeleteId(null)}>
              Cancel
            </Button>
            <Button data-testid="delete-pipeline-confirm" variant="danger-solid" onClick={handleDeleteConfirm}>
              Delete
            </Button>
          </>
        }
      >
        {deleteRow && (
          <p className="m-0">
            <strong>&ldquo;{deleteRow.name}&rdquo;</strong> will be permanently removed.
            Run history will also be lost.
          </p>
        )}
      </Modal>

      {/* ── Bulk delete confirmation modal ── */}
      <Modal
        open={bulkDeleteOpen}
        onClose={() => setBulkDeleteOpen(false)}
        title={`Delete ${selected.size} pipeline${selected.size === 1 ? '' : 's'}?`}
        maxWidth={420}
        backdropTestId="bulk-delete-modal"
        footer={
          <>
            <Button data-testid="bulk-delete-cancel" variant="secondary" onClick={() => setBulkDeleteOpen(false)}>
              Cancel
            </Button>
            <Button data-testid="bulk-delete-confirm" variant="danger-solid" onClick={handleBulkDeleteConfirm}>
              Delete {selected.size}
            </Button>
          </>
        }
      >
        <p className="m-0">
          <strong>{selected.size} pipeline{selected.size === 1 ? '' : 's'}</strong> will
          be permanently removed. Run history will also be lost.
        </p>
      </Modal>
    </div>
  );
}
