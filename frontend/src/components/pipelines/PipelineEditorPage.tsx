// frontend/src/components/pipelines/PipelineEditorPage.tsx
//
// Route: /pipelines/:pipelineId — the visual editor per PIPELINES_PLAN.md §18.4.
//
// Layout:
//   top bar (44px)
//   └── palette rail │ canvas │ right sidebar (overview, or config for a node)
//
// The palette rail is collapsed to 44px by default and opens to the full 220px
// palette on demand — see PaletteRail for why.
//
// The page is wrapped in EventStream → PipelineRuns → PipelineEditor providers
// so child components read state from context. The inner `EditorFrame`
// actually composes the editor surface and owns the run lifecycle (currentRunId,
// keyboard shortcuts, confirm modals, popovers).

import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
} from 'react';
import { Navigate, useParams } from 'react-router';
import { useGatewayOptional } from '@connorhoehn/realtime-modules/client';
import {
  EMPTY_PIPELINE_PRESENCE,
  PipelinePresenceSource,
  type PipelineEditorViewer,
} from './hooks/usePipelinePresence';
import { useNavigateWithIdentity } from '../../utils/devIdentityLink';
import { useIdentityContext } from '../../contexts/IdentityContext';
import { clsx, type ClassValue } from 'clsx';
import { twMerge } from 'tailwind-merge';
import {
  Button,
  Chip,
  Disclosure,
  IconButton,
  InlineMenu,
  Inline,
  Input,
  Modal,
  PresenceAvatars,
  SectionLabel,
  Stack,
  StatusPill,
  type StatusPillState,
  Tabs,
  type TabItem,
  TagEditor,
  Textarea,
  useToast,
} from '@connorhoehn/ui-components/shared';

import {
  EXECUTABLE_NODE_TYPES,
  PipelineEditorProvider,
  setKnownServerKinds,
  usePipelineEditor,
} from './context/PipelineEditorContext';
import {
  usePipelineRuns,
} from './context/PipelineRunsContext';
import {
  useEventStream,
} from './context/EventStreamContext';
import type { WildcardEvent } from './context/EventStreamContext';
import PipelineCanvas from './canvas/PipelineCanvas';
import ErrorOverlay from './canvas/ErrorOverlay';
import ConfigPanel from './canvas/ConfigPanel';
import { useEditorKeybindings } from './canvas/useEditorKeybindings';
import { validatePipeline } from './validation/validatePipeline';
import PipelineOverview from './canvas/PipelineOverview';
import PaletteRail from './canvas/PaletteRail';
import { useStepKinds } from './hooks/useStepKinds';
import {
  deletePipeline,
  duplicatePipeline,
  exportPipelineJSON,
  loadPipeline,
} from './persistence/pipelineStorage';
import {
  saveFrozenPipeline,
  loadPipeline as loadPipelineHybrid,
} from './persistence/pipelineStorageRemote';
import { freezeRunIntoDefinition } from './persistence/freezeRun';
import { clearRuns } from './persistence/runHistory';
import { toMermaid } from './export/toMermaid';
import EditorModals from './EditorModals';
import IconPicker from '../shared/IconPicker';
import LiveOutputPanel from './LiveOutputPanel';
import PipelineRunsPanel from './PipelineRunsPanel';
import ContextInspector from './ContextInspector';
import ImagePickerInput from './ImagePickerInput';
import type { UploadedImage } from '../../lib/imageUpload';
import { uploadImage, uploadImageFromUrl } from '../../lib/imageUpload';
import { useAuthedImageUrl } from '../../hooks/useAuthedAttachmentSrc';
import { PipelineEditorServicesProvider } from '@connorhoehn/ui-components/pipelines';
import { NodeRuntimeBridge } from './context/NodeRuntimeBridge';
import {
  applyPatch,
  revertPatch,
  PatchValidationRejectedError,
  PatchHttpError,
} from '../../api/pipelineBreakpointPatch';
import type {
  NodeType,
  NodeData,
  PipelineDefinition,
  PipelineEventMap,
  PipelineRunError,
  ValidationIssue,
} from '../../types/pipeline';
import { downloadJSON } from './utils/fileUtils';

// ---------------------------------------------------------------------------
// Small helpers
// ---------------------------------------------------------------------------

function slugify(name: string): string {
  return (
    name
      .trim()
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, '-')
      .replace(/^-+|-+$/g, '') || 'pipeline'
  );
}

type TriggerInputKind = 'text' | 'image';

interface TriggerInputSpec {
  key: string;
  kind: TriggerInputKind;
}

/**
 * Walk the pipeline definition for trigger-context references that the
 * Run modal needs to prompt the user for.
 *
 * Two kinds emit:
 *   - 'text'  — {{context.foo}} references in LLM / Transform nodes.
 *               Caller paints a textarea.
 *   - 'image' — `$.trigger.<key>` references in vision-node
 *               `imageRefPath`. Caller paints the image picker (URL +
 *               file upload).
 *
 * When the same key is referenced as both text and image we prefer
 * 'image' (the vision step needs an imageId, not arbitrary text).
 */
function extractTriggerInputKeys(definition: PipelineDefinition | null): TriggerInputSpec[] {
  if (!definition) return [];
  const kinds = new Map<string, TriggerInputKind>();
  const textRe = /\{\{\s*context\.([a-zA-Z0-9_.]+)\s*\}\}/g;
  for (const node of definition.nodes) {
    // A definition this editor did not write may have a node with no `data` at
    // all — an agent posting steps and wiring has no reason to send an empty
    // config object, and the API takes it without complaint. Reading `.type`
    // off that threw during RENDER, so a single such node meant the editor
    // never mounted: no canvas, no error, just the app shell. `validatePipeline`
    // already reports a missing payload properly; this only has to not crash on
    // the way there.
    const d = node.data as NodeData | undefined;
    if (!d) continue;
    if (d.type === 'llm') {
      for (const m of (d.userPromptTemplate || '').matchAll(textRe)) {
        if (!m[1].startsWith('steps.')) {
          if (!kinds.has(m[1])) kinds.set(m[1], 'text');
        }
      }
      for (const m of (d.systemPrompt || '').matchAll(textRe)) {
        if (!m[1].startsWith('steps.')) {
          if (!kinds.has(m[1])) kinds.set(m[1], 'text');
        }
      }
    } else if (d.type === 'transform' && d.expression) {
      for (const m of d.expression.matchAll(textRe)) {
        if (!m[1].startsWith('steps.')) {
          if (!kinds.has(m[1])) kinds.set(m[1], 'text');
        }
      }
    } else if (d.type === 'image:vision-analyze' && d.imageRefPath) {
      // Vision nodes use the canonical `$.trigger.<key>(.imageId)?`
      // shape so they line up with the {{context.trigger.…}} convention
      // the LLM docs use. The Run modal wraps the picker output under
      // `trigger` to make the path resolve.
      const match = /^\$\.trigger\.([a-zA-Z0-9_]+)(?:\.imageId)?$/.exec(d.imageRefPath.trim());
      if (match) {
        // Image always wins over text — the vision step needs a real imageId.
        kinds.set(match[1], 'image');
      }
    }
  }
  return Array.from(kinds.entries()).map(([key, kind]) => ({ key, kind }));
}

// Human-readable name for a node — prefer `data.label` (Condition) when set,
// otherwise capitalize the node type. Falls back to the nodeId if the node
// can't be located in the current definition.
function lookupStepName(
  definition: PipelineDefinition | null,
  nodeId: string | undefined,
): string {
  if (!nodeId) return 'step';
  const node = definition?.nodes.find((n) => n.id === nodeId);
  if (!node) return nodeId;
  // Any node may carry a human label (platform-owned pipelines do); the type is the fallback.
  const label = (node.data as { label?: unknown } | undefined)?.label;
  if (typeof label === 'string' && label) return label;
  return node.type.charAt(0).toUpperCase() + node.type.slice(1);
}

// ---------------------------------------------------------------------------
// className helper — same clsx + tailwind-merge pair the other pipelines/
// migrations use (both already direct deps; ui-components uses the same
// pair internally).
// ---------------------------------------------------------------------------

function cn(...inputs: ClassValue[]) {
  return twMerge(clsx(inputs));
}

// Maps this file's five-variant chip vocabulary onto <StatusPill>'s state
// vocabulary — StatusPill has no 'danger', 'error' is its failure state.
function toPillState(
  variant: 'success' | 'info' | 'neutral' | 'warning' | 'danger',
): StatusPillState {
  return variant === 'danger' ? 'error' : variant;
}

// Config/Runs/Debug sidebar tabs. `<Tabs stretch>` (ui-components 2.351.0)
// gives every trigger `flex-1`, which is the equal-width fill this row used
// to hand-roll. The Debug tab's fixed amber wording survives as a tinted
// label node — only its underline now follows the shared active colour
// instead of staying amber.
const SIDEBAR_TAB_ITEMS: TabItem[] = [
  { id: 'config', label: 'Config' },
  { id: 'runs', label: 'Runs' },
];

const DEBUG_TAB_ITEM: TabItem = {
  id: 'debug',
  label: <span className="text-warning-fg">Debug</span>,
};

// Overflow menu + validation popover item — a plain, full-width, left-aligned
// row button matching the old `menuBtnStyle` constant.
const MENU_ITEM_CLASS =
  'block w-full cursor-pointer border-none bg-transparent px-3.5 py-2 text-left font-[inherit] text-[13px] text-text-primary';

// A spinning ring built from token classes — replaces the old `@keyframes
// spin` CSSProperties object. `animate-[spin_0.6s_linear_infinite]` keeps
// the original 0.6s speed (Tailwind's built-in `animate-spin` is 1s).
function Spinner({ className }: { className?: string }) {
  return (
    <span
      className={cn(
        'inline-block h-3 w-3 animate-[spin_0.6s_linear_infinite] rounded-full border-2 border-border',
        className,
      )}
    />
  );
}

// ---------------------------------------------------------------------------
// Outer page — providers + sanity check
// ---------------------------------------------------------------------------

export default function PipelineEditorPage() {
  // platform-api's GET /api/images/:id sits under the app's global
  // `requireAuth`, and a bare <img> sends no bearer — so every thumbnail here
  // is a 401 in any deployment that authenticates. It looks fine locally only
  // because dev runs SKIP_AUTH=true. ui-components states the contract it
  // cannot keep on its own: "the URL must work with a bare <img> tag", which
  // makes resolving it the host's job.
  const getImageUrl = useAuthedImageUrl();

  // What this server can actually run, fetched once. Two consumers: the palette
  // (so server kinds are not badged "no executor") and the editor's insert
  // guard (so dragging one is not silently refused).
  const { kinds: serverKinds } = useStepKinds();
  useEffect(() => {
    setKnownServerKinds(serverKinds);
  }, [serverKinds]);
  const executableTypes = useMemo(
    () => [...EXECUTABLE_NODE_TYPES, ...serverKinds] as NodeType[],
    [serverKinds],
  );

  const { pipelineId } = useParams<{ pipelineId: string }>();

  // Validate existence before redirecting on a stale URL. The sync
  // localStorage read is the fast path, but localStorage is only a
  // cache of the remote store — a pipeline created in another session
  // (or pruned locally) won't be there until the hybrid loader
  // hydrates it. The old sync-only check redirected to /pipelines
  // before hydration could finish, which made fresh deep links and
  // post-publish remounts bounce to the list (or to whatever pipeline
  // the list redirected onward to). null = still checking remotely.
  //
  // `checkedId` tracks which pipelineId the `exists` value was computed
  // for. React Router v6+ re-uses the same component instance when only
  // the URL param changes (no unmount/remount), so the useState lazy
  // initializer only runs once. Without this pairing, navigating from
  // Pipeline A (exists=true) to Pipeline B leaves `exists=true` for B
  // with no remote verification — the existence guard is permanently
  // bypassed for every subsequent pipeline in the same session, which
  // means a non-existent pipeline never redirects and (worse) a stale
  // `exists=true` can suppress the null-hydration wait on the next id,
  // causing the provider to mount before the definition is ready and
  // producing a transient null→redirect race on the next pipelineId.
  const [checkedId, setCheckedId] = useState<string | undefined>(pipelineId);
  const [exists, setExists] = useState<boolean | null>(() => {
    if (!pipelineId) return false;
    return loadPipeline(pipelineId) !== null ? true : null;
  });

  // When pipelineId changes within the same component instance (React
  // Router same-route param swap), reset exists so the existence check
  // runs fresh for the new id.
  useEffect(() => {
    if (pipelineId === checkedId) return;
    setCheckedId(pipelineId);
    if (!pipelineId) {
      setExists(false);
      return;
    }
    // Sync fast-path: if localStorage already has the new pipeline,
    // allow the editor to render immediately (avoids a blank flash).
    const localHit = loadPipeline(pipelineId) !== null;
    setExists(localHit ? true : null);
  }, [pipelineId, checkedId]);

  useEffect(() => {
    if (!pipelineId || exists !== null) return;
    let alive = true;
    loadPipelineHybrid(pipelineId)
      .then((def) => {
        if (alive) setExists(def !== null);
      })
      .catch(() => {
        if (alive) setExists(loadPipeline(pipelineId) !== null);
      });
    return () => {
      alive = false;
    };
  }, [pipelineId, exists]);

  if (!pipelineId || exists === false) {
    return <Navigate to="/pipelines" replace />;
  }
  if (exists === null) {
    return null; // hydrating from the remote store — avoid a false redirect
  }

  return (
    <NodeRuntimeBridge>
      <PipelineEditorServicesProvider
        services={{
          getImageUrl,
          uploadImage: (input) =>
            input instanceof File ? uploadImage(input) : uploadImageFromUrl(input.url),
          // Palette types outside this set render with a "preview" badge and
          // are refused by addNode — this host has no executor (or even a
          // NodeData factory) for them. See EXECUTABLE_NODE_TYPES.
          // The library types this deployment wired up, PLUS the kinds the
          // server reports it can run. Without the second half every
          // server-registered step was badged "Preview — no executor".
          executableNodeTypes: executableTypes,
        }}
      >
        <PipelineEditorProvider pipelineId={pipelineId}>
          <EditorFrame pipelineId={pipelineId} />
        </PipelineEditorProvider>
      </PipelineEditorServicesProvider>
    </NodeRuntimeBridge>
  );
}

// ---------------------------------------------------------------------------
// Inner frame — consumes editor + runs context
// ---------------------------------------------------------------------------

type SidebarTab = 'config' | 'runs' | 'debug';

interface EditorFrameProps {
  pipelineId: string;
}

function EditorFrame({ pipelineId }: EditorFrameProps) {
  // Same catalog the page fetched; `useStepKinds` shares one in-flight promise
  // across every caller, so this is not a second request.
  const { kinds: serverKinds } = useStepKinds();
  const navigate = useNavigateWithIdentity();
  const editor = usePipelineEditor();
  const runs = usePipelineRuns();
  const { toast } = useToast();
  // Who else has this pipeline open (gateway presence on `pipeline:<id>`,
  // `hooks/usePipelinePresence.ts`); mounted only where a gateway exists.
  const gateway = useGatewayOptional();
  const { userId: identityUserId } = useIdentityContext();
  const [editors, setEditors] = useState<PipelineEditorViewer[]>(EMPTY_PIPELINE_PRESENCE);

  const {
    definition,
    dirty,
    saveError,
    selectedNodeId,
    setSelectedNodeId,
    save,
    publish,
    revert,
    undo,
    redo,
    rename,
    setIcon,
    setTags,
  } = editor;

  // ── Run-lifecycle toasts ──────────────────────────────────────────────
  // Only surface toasts for runs that belong to this pipeline. The runs map
  // is the source of truth for runId → pipelineId; we capture it in a ref so
  // stable useCallback handlers can look it up without re-subscribing.
  const runsRef = useRef(runs.runs);
  useEffect(() => {
    runsRef.current = runs.runs;
  }, [runs.runs]);

  const definitionRef = useRef(definition);
  useEffect(() => {
    definitionRef.current = definition;
  }, [definition]);

  const belongsToPipeline = useCallback(
    (runId: string | undefined): boolean => {
      if (!runId) return false;
      return runsRef.current[runId]?.pipelineId === pipelineId;
    },
    [pipelineId],
  );

  const handleRunStarted = useCallback(
    (
      payload:
        | PipelineEventMap['pipeline.run.started']
        | WildcardEvent,
    ) => {
      if ('eventType' in payload) return;
      // The started event carries pipelineId directly — prefer that so we
      // can show the toast even before the runs map has been updated.
      if (payload.pipelineId !== pipelineId) return;
      toast('Run started', { type: 'info' });
      // Clear any active error overlay when a new run starts.
      setActiveError(null);
      setErrorNodeAnchor(null);
    },
    [pipelineId, toast],
  );

  const handleRunCompleted = useCallback(
    (
      payload:
        | PipelineEventMap['pipeline.run.completed']
        | WildcardEvent,
    ) => {
      if ('eventType' in payload) return;
      if (!belongsToPipeline(payload.runId)) return;
      const seconds = Math.round(payload.durationMs / 100) / 10;
      toast(`Run completed in ${seconds}s`, { type: 'success' });
    },
    [belongsToPipeline, toast],
  );

  const handleRunFailed = useCallback(
    (
      payload:
        | PipelineEventMap['pipeline.run.failed']
        | WildcardEvent,
    ) => {
      if ('eventType' in payload) return;
      if (!belongsToPipeline(payload.runId)) return;
      const failedNodeId = payload.error.nodeId;
      const stepName = lookupStepName(definitionRef.current, failedNodeId);
      toast(`Run failed at ${stepName}`, {
        type: 'error',
        durationMs: 8000,
        actionLabel: 'View',
        onAction: () => setSelectedNodeId(failedNodeId),
      });
      // Activate error drill-down: highlight the failed node and show overlay.
      setActiveError(payload.error);
    },
    [belongsToPipeline, setSelectedNodeId, toast],
  );

  const handleRunCancelled = useCallback(
    (
      payload:
        | PipelineEventMap['pipeline.run.cancelled']
        | WildcardEvent,
    ) => {
      if ('eventType' in payload) return;
      if (!belongsToPipeline(payload.runId)) return;
      toast('Run cancelled', { type: 'warning' });
    },
    [belongsToPipeline, toast],
  );

  const handleApprovalRequested = useCallback(
    (
      payload:
        | PipelineEventMap['pipeline.approval.requested']
        | WildcardEvent,
    ) => {
      if ('eventType' in payload) return;
      if (!belongsToPipeline(payload.runId)) return;
      const stepId = payload.stepId;
      const stepName = lookupStepName(definitionRef.current, stepId);
      toast(`Approval requested on "${stepName}"`, {
        type: 'warning',
        durationMs: 6000,
        actionLabel: 'Resolve',
        onAction: () => setSelectedNodeId(stepId),
      });
    },
    [belongsToPipeline, setSelectedNodeId, toast],
  );

  useEventStream('pipeline.run.started', handleRunStarted);
  useEventStream('pipeline.run.completed', handleRunCompleted);
  useEventStream('pipeline.run.failed', handleRunFailed);
  useEventStream('pipeline.run.cancelled', handleRunCancelled);
  useEventStream('pipeline.approval.requested', handleApprovalRequested);

  // Which run the editor should visually "follow" — most recent active,
  // falling back to the most recent completed.
  const [currentRunId, setCurrentRunId] = useState<string | null>(null);

  // ── Error drill-down state ──────────────────────────────────────────────
  // When a run fails, we capture the error and highlight the failed node.
  const [activeError, setActiveError] = useState<PipelineRunError | null>(null);
  const [errorNodeAnchor, setErrorNodeAnchor] = useState<{ x: number; y: number } | null>(null);

  const handleDismissError = useCallback(() => {
    setActiveError(null);
    setErrorNodeAnchor(null);
  }, []);

  const handleErrorNodePosition = useCallback(
    (pos: { x: number; y: number } | null) => {
      setErrorNodeAnchor(pos);
    },
    [],
  );

  const handleRetryFromError = useCallback(() => {
    if (!activeError?.nodeId) return;
    runs.retryFromStep(activeError.nodeId);
    handleDismissError();
  }, [activeError, runs, handleDismissError]);

  // ── Debug breakpoints state ──────────────────────────────────────────────
  const [breakpoints, setBreakpoints] = useState<Set<string>>(new Set());
  const [pausedBreakpoint, setPausedBreakpoint] = useState<{
    runId: string;
    stepId: string;
  } | null>(null);
  // hub#2226 — edit-and-continue state. The dirty patch buffer comes from
  // ContextInspector (per-key edits while paused); the toolbar's Apply &
  // Continue button reads it, POSTs to platform-api, then resolves the
  // breakpoint with action='continue'. `dirtyPatchStepId` tracks which step
  // the buffer applies to — we ignore the buffer once the run resumes past
  // that step.
  const [dirtyPatch, setDirtyPatch] = useState<Record<string, unknown> | null>(null);
  const [dirtyPatchStepId, setDirtyPatchStepId] = useState<string | null>(null);
  const [resetEditBufferKey, setResetEditBufferKey] = useState(0);
  const [applyingPatch, setApplyingPatch] = useState(false);
  const [revertingPatchId, setRevertingPatchId] = useState<string | null>(null);

  const handleContextEditBufferChange = useCallback(
    (stepId: string, buffer: Record<string, unknown> | null) => {
      if (buffer === null) {
        setDirtyPatch(null);
        setDirtyPatchStepId(null);
      } else {
        setDirtyPatch(buffer);
        setDirtyPatchStepId(stepId);
      }
    },
    [],
  );

  const handleToggleBreakpoint = useCallback((nodeId: string) => {
    setBreakpoints((prev) => {
      const next = new Set(prev);
      if (next.has(nodeId)) {
        next.delete(nodeId);
      } else {
        next.add(nodeId);
      }
      return next;
    });
  }, []);

  const handleDebugRunClick = useCallback(async () => {
    if (breakpoints.size === 0) return;
    try {
      const runId = await runs.triggerDebugRun(
        pipelineId,
        Array.from(breakpoints),
      );
      setCurrentRunId(runId);
    } catch (err) {
      // eslint-disable-next-line no-console
      console.error('[PipelineEditor] triggerDebugRun failed', err);
    }
  }, [breakpoints, runs, pipelineId]);

  /**
   * Resume the run, and say so if the server refused.
   *
   * The paused card is dismissed either way: leaving it up on failure implies
   * the run is still yours to resolve here when the reason is on the server.
   * The toast is what carries the truth.
   */
  const resumeRun = useCallback(
    async (action: 'continue' | 'step_over' | 'resume_all', bp: { runId: string; stepId: string }) => {
      const result = await runs.resolveBreakpoint(bp.runId, bp.stepId, action);
      if (!result.ok) {
        toast(`Could not resume the run: ${result.error ?? 'unknown error'}`, {
          type: 'error',
          durationMs: 8000,
        });
      }
    },
    [runs, toast],
  );

  const handleBreakpointContinue = useCallback(() => {
    if (!pausedBreakpoint) return;
    void resumeRun('continue', pausedBreakpoint);
    setPausedBreakpoint(null);
  }, [pausedBreakpoint, resumeRun]);

  const handleBreakpointStepOver = useCallback(() => {
    if (!pausedBreakpoint) return;
    void resumeRun('step_over', pausedBreakpoint);
    setPausedBreakpoint(null);
  }, [pausedBreakpoint, resumeRun]);

  const handleBreakpointResumeAll = useCallback(() => {
    if (!pausedBreakpoint) return;
    void resumeRun('resume_all', pausedBreakpoint);
    setPausedBreakpoint(null);
  }, [pausedBreakpoint, resumeRun]);

  // hub#2226 Apply & Continue: POST the patch, then resolve the breakpoint.
  // 422 → keep edit mode open, surface the rejection reason via toast.
  const handleApplyAndContinue = useCallback(async () => {
    if (!pausedBreakpoint || !dirtyPatch || dirtyPatchStepId !== pausedBreakpoint.stepId) {
      return;
    }
    if (Object.keys(dirtyPatch).length === 0) return;
    setApplyingPatch(true);
    try {
      await applyPatch(
        pipelineId,
        pausedBreakpoint.runId,
        pausedBreakpoint.stepId,
        { mode: 'merge', values: dirtyPatch },
      );
      // Success → drop the buffer and continue.
      setDirtyPatch(null);
      setDirtyPatchStepId(null);
      setResetEditBufferKey((k) => k + 1);
      void resumeRun('continue', pausedBreakpoint);
      setPausedBreakpoint(null);
    } catch (err) {
      if (err instanceof PatchValidationRejectedError) {
        toast(`Patch rejected: ${err.reason}`, { type: 'error', durationMs: 8000 });
        // Keep edit mode + buffer untouched so the user can fix the patch.
      } else if (err instanceof PatchHttpError) {
        toast(`Apply failed (HTTP ${err.status})`, { type: 'error', durationMs: 6000 });
      } else {
        const msg = err instanceof Error ? err.message : String(err);
        toast(`Apply failed: ${msg}`, { type: 'error', durationMs: 6000 });
      }
    } finally {
      setApplyingPatch(false);
    }
  }, [pausedBreakpoint, dirtyPatch, dirtyPatchStepId, pipelineId, runs, toast]);

  const handleRevertPatch = useCallback(
    async (patchId: string) => {
      if (!pausedBreakpoint) return;
      setRevertingPatchId(patchId);
      try {
        await revertPatch(
          pipelineId,
          pausedBreakpoint.runId,
          pausedBreakpoint.stepId,
          patchId,
        );
        toast('Patch reverted', { type: 'success', durationMs: 3000 });
      } catch (err) {
        if (err instanceof PatchHttpError) {
          toast(`Revert failed (HTTP ${err.status})`, { type: 'error', durationMs: 6000 });
        } else {
          const msg = err instanceof Error ? err.message : String(err);
          toast(`Revert failed: ${msg}`, { type: 'error', durationMs: 6000 });
        }
      } finally {
        setRevertingPatchId(null);
      }
    },
    [pausedBreakpoint, pipelineId, toast],
  );

  // Listen for breakpoint hit events.
  const handleBreakpointHit = useCallback(
    (
      payload:
        | PipelineEventMap['pipeline.step.breakpoint']
        | WildcardEvent,
    ) => {
      if ('eventType' in payload) return;
      if (!belongsToPipeline(payload.runId)) return;
      setPausedBreakpoint({ runId: payload.runId, stepId: payload.stepId });
      const stepName = lookupStepName(definitionRef.current, payload.stepId);
      toast(`Paused at breakpoint: ${stepName}`, { type: 'warning', durationMs: 6000 });
    },
    [belongsToPipeline, toast],
  );
  useEventStream('pipeline.step.breakpoint', handleBreakpointHit);

  // Clear breakpoint pause when the run terminates.
  const handleClearBreakpointOnTerminal = useCallback(
    (payload: PipelineEventMap['pipeline.run.completed'] | PipelineEventMap['pipeline.run.failed'] | PipelineEventMap['pipeline.run.cancelled'] | WildcardEvent) => {
      if ('eventType' in payload) return;
      if (pausedBreakpoint && pausedBreakpoint.runId === payload.runId) {
        setPausedBreakpoint(null);
      }
    },
    [pausedBreakpoint],
  );
  useEventStream('pipeline.run.completed', handleClearBreakpointOnTerminal);
  useEventStream('pipeline.run.failed', handleClearBreakpointOnTerminal);
  useEventStream('pipeline.run.cancelled', handleClearBreakpointOnTerminal);

  // Transient saving indicator — flips on any dirty→clean transition.
  const [savingFlash, setSavingFlash] = useState(false);
  const savingTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const prevDirtyRef = useRef(dirty);
  useEffect(() => {
    if (prevDirtyRef.current && !dirty) {
      setSavingFlash(true);
      if (savingTimerRef.current) clearTimeout(savingTimerRef.current);
      savingTimerRef.current = setTimeout(() => setSavingFlash(false), 450);
    }
    prevDirtyRef.current = dirty;
    return () => {
      if (savingTimerRef.current) {
        clearTimeout(savingTimerRef.current);
        savingTimerRef.current = null;
      }
    };
  }, [dirty]);


  // Inline name editor.
  const [nameEditing, setNameEditing] = useState(false);
  const [nameDraft, setNameDraft] = useState('');
  const nameInputRef = useRef<HTMLInputElement | null>(null);
  useEffect(() => {
    if (nameEditing) {
      setNameDraft(definition?.name ?? '');
      setTimeout(() => nameInputRef.current?.focus(), 0);
    }
  }, [nameEditing, definition?.name]);

  const commitName = () => {
    const next = nameDraft.trim();
    if (!definition) {
      setNameEditing(false);
      return;
    }
    if (next && next !== definition.name) {
      rename(next);
    }
    setNameEditing(false);
  };

  // Validation memo.
  const validation = useMemo(
    () => (definition ? validatePipeline(definition) : null),
    [definition],
  );

  // Keep the canvas re-mounted when pipelineId changes (defensive).
  const triggerAlreadyPlaced = useMemo(() => {
    if (!definition) return false;
    return definition.nodes.some((n) => n.type === 'trigger');
  }, [definition]);

  const disabledTypes: NodeType[] = triggerAlreadyPlaced ? ['trigger'] : [];

  // ── Current run tracking ──────────────────────────────────────────────
  useEffect(() => {
    // Prefer an active run if there is one; else keep last completed.
    if (runs.activeRunIds.length > 0) {
      const lastActive = runs.activeRunIds[runs.activeRunIds.length - 1];
      if (lastActive !== currentRunId) setCurrentRunId(lastActive);
      return;
    }
    if (!currentRunId) {
      const all = Object.values(runs.runs).sort((a, b) =>
        b.startedAt.localeCompare(a.startedAt),
      );
      if (all.length > 0) setCurrentRunId(all[0].id);
    }
  }, [runs.activeRunIds, runs.runs, currentRunId]);

  const currentRun = currentRunId ? runs.runs[currentRunId] : undefined;
  const isRunActive =
    !!currentRun &&
    (currentRun.status === 'running' ||
      currentRun.status === 'pending' ||
      currentRun.status === 'awaiting_approval');

  // ── Run controls ──────────────────────────────────────────────────────
  const isPublished = definition?.status === 'published';
  const hasErrors = (validation?.errors.length ?? 0) > 0;
  const runDisabled = !isRunActive && (!isPublished || hasErrors);

  // Publish is a pure monotonic version bump: it's available whenever the
  // working version is ahead of the last published version (or there are
  // unsaved edits). Once the current version is live, there's nothing to
  // publish, so the button rests in a disabled "Published" state.
  const publishedVersion =
    typeof definition?.publishedVersion === 'number' ? definition.publishedVersion : 0;
  const currentVersion = definition?.version ?? 0;
  const hasUnpublishedChanges =
    !!definition && (dirty || currentVersion > publishedVersion);
  const canPublish = hasUnpublishedChanges && !hasErrors;

  const runTitle = isRunActive
    ? 'Cancel the active run'
    : !isPublished
      ? 'Publish the pipeline to enable runs'
      : hasErrors
        ? 'Fix validation errors to enable runs'
        : 'Start a new run';

  const [triggerInputOpen, setTriggerInputOpen] = useState(false);
  /**
   * Stored per trigger-input key. Text inputs hold the raw textarea
   * string; image inputs hold the resolved `UploadedImage` object (or
   * null while the picker is empty). The shape is unified at submit
   * time before being passed to `runs.triggerRun`.
   */
  const [triggerInputValues, setTriggerInputValues] = useState<
    Record<string, string | UploadedImage | null>
  >({});
  const triggerInputKeys = useMemo(
    () => extractTriggerInputKeys(definition),
    [definition],
  );

  const doTrigger = useCallback(async (payload?: Record<string, unknown>) => {
    setIsTriggering(true);
    try {
      const runId = await runs.triggerRun(pipelineId, payload);
      setCurrentRunId(runId);
      setSidebarTab('runs');
      toast(`Pipeline triggered — run ${runId.slice(0, 8)}…`, { type: 'success' });
    } catch (err) {
      console.error('[PipelineEditor] triggerRun failed', err);
      toast(`Trigger failed: ${(err as Error).message}`, { type: 'error' });
    } finally {
      setIsTriggering(false);
    }
  }, [runs, pipelineId, toast]);

  const handleRunClick = useCallback(async () => {
    if (isRunActive && currentRunId) {
      runs.cancelRun(currentRunId);
      return;
    }
    if (runDisabled) return;
    if (triggerInputKeys.length > 0) {
      setTriggerInputValues(
        Object.fromEntries(
          triggerInputKeys.map((spec) => [spec.key, spec.kind === 'image' ? null : '']),
        ),
      );
      setTriggerInputOpen(true);
      return;
    }
    doTrigger();
  }, [isRunActive, currentRunId, runDisabled, runs, triggerInputKeys, doTrigger]);

  const handleTriggerInputSubmit = useCallback(() => {
    setTriggerInputOpen(false);
    // Build the wire payload. The executor spreads `triggerPayload`
    // flat onto context, so to land everything under `context.trigger`
    // (matching the {{context.trigger.…}} convention the LLM + vision
    // nodes use), we send `{trigger: {…inputs}}`.
    //
    // Image inputs ship the full UploadedImage object so both
    // `$.trigger.<key>` (the picker resolves to {imageId, …}) and
    // `$.trigger.<key>.imageId` jsonpaths work.
    const triggerInputs: Record<string, unknown> = {};
    for (const spec of triggerInputKeys) {
      const raw = triggerInputValues[spec.key];
      if (spec.kind === 'image') {
        triggerInputs[spec.key] = raw && typeof raw === 'object' ? raw : null;
      } else {
        triggerInputs[spec.key] = typeof raw === 'string' ? raw : '';
      }
    }
    doTrigger({ trigger: triggerInputs });
  }, [doTrigger, triggerInputKeys, triggerInputValues]);

  const triggerInputReady = useMemo(() => {
    return triggerInputKeys.every((spec) => {
      const v = triggerInputValues[spec.key];
      if (spec.kind === 'image') return !!v && typeof v === 'object';
      return typeof v === 'string' && v.trim().length > 0;
    });
  }, [triggerInputKeys, triggerInputValues]);

  // ── Overflow menu + popovers ─────────────────────────────────────────
  const [menuOpen, setMenuOpen] = useState(false);
  const [validationOpen, setValidationOpen] = useState(false);
  const [deleteConfirmOpen, setDeleteConfirmOpen] = useState(false);
  const [clearRunsConfirmOpen, setClearRunsConfirmOpen] = useState(false);
  const [versionDiffOpen, setVersionDiffOpen] = useState(false);
  // Live output panel — visible when a run is active. (Toggle UI not wired yet.)
  const liveOutputVisible = true;
  // Right sidebar tab state
  const [sidebarTab, setSidebarTab] = useState<SidebarTab>('config');
  // Remembers the last non-debug tab so we can restore it when the breakpoint
  // pause clears (and the Debug tab disappears).
  const prevSidebarTabRef = useRef<Exclude<SidebarTab, 'debug'>>('config');
  // Triggering state — tracks async POST duration for button loading feedback.
  const [isTriggering, setIsTriggering] = useState(false);

  // Auto-switch sidebar to Config tab when a node is selected.
  useEffect(() => {
    if (selectedNodeId !== null) {
      setSidebarTab('config');
    }
  }, [selectedNodeId]);

  // Wave 11.3: listen for VisionNode "Run with new image" requests.
  // VisionResponseFooter dispatches this event on the "Run with new image →"
  // link so it doesn't need a direct callback prop threaded through.
  useEffect(() => {
    const handler = () => {
      if (triggerInputKeys.length > 0) {
        setTriggerInputValues(
          Object.fromEntries(
            triggerInputKeys.map((spec) => [spec.key, spec.kind === 'image' ? null : '']),
          ),
        );
      }
      setTriggerInputOpen(true);
    };
    window.addEventListener('pipeline:open-run-modal', handler);
    return () => window.removeEventListener('pipeline:open-run-modal', handler);
  }, [triggerInputKeys]);

  // Track previous non-debug tab so we can restore it when paused state clears.
  useEffect(() => {
    if (sidebarTab !== 'debug') {
      prevSidebarTabRef.current = sidebarTab;
    }
  }, [sidebarTab]);

  // Auto-switch sidebar to Debug when a breakpoint becomes paused; restore
  // the previously-selected tab when the pause clears.
  useEffect(() => {
    if (pausedBreakpoint) {
      setSidebarTab('debug');
    } else {
      setSidebarTab((curr) => (curr === 'debug' ? prevSidebarTabRef.current : curr));
    }
  }, [pausedBreakpoint]);
  // Dev-only simulator panel (Vite dev mode). Gated on `import.meta.env.DEV`
  // so the state declaration is harmless in production — SimulatorPanel itself
  // is a no-op when !DEV.
  const [simPanelOpen, setSimPanelOpen] = useState(false);
  // Tag row visibility — hidden by default per UX feedback. Persisted in
  // localStorage so the choice survives reloads; SSR-safe via the typeof guard.
  const [showTags, setShowTags] = useState<boolean>(() => {
    if (typeof window === 'undefined') return false;
    try {
      return window.localStorage.getItem('ws_pipelines_v1_show_tags') === 'true';
    } catch {
      return false;
    }
  });
  const toggleShowTags = useCallback(() => {
    setShowTags((prev) => {
      const next = !prev;
      try {
        window.localStorage.setItem(
          'ws_pipelines_v1_show_tags',
          next ? 'true' : 'false',
        );
      } catch {
        // localStorage may be unavailable (private mode, quota): ignore.
      }
      return next;
    });
  }, []);
  const menuRef = useRef<HTMLDivElement | null>(null);
  const validationRef = useRef<HTMLDivElement | null>(null);

  // ── Keyboard shortcuts ────────────────────────────────────────────────
  // Page-level shortcuts live in `useEditorKeybindings` so they're testable
  // in isolation; xyflow's own Backspace/Delete/copy/paste defaults remain
  // owned by the canvas.
  const cancelActiveRun = useCallback(() => {
    if (isRunActive && currentRunId) runs.cancelRun(currentRunId);
  }, [isRunActive, currentRunId, runs]);
  const deselectActiveNode = useCallback(() => {
    setSelectedNodeId(null);
  }, [setSelectedNodeId]);
  const announceSaved = useCallback(() => {
    toast('Saved', { type: 'success', durationMs: 1200 });
  }, [toast]);
  useEditorKeybindings({
    save,
    runPipeline: handleRunClick,
    cancelRun: cancelActiveRun,
    deselectNode: deselectActiveNode,
    undo,
    redo,
    onAfterSave: announceSaved,
  });

  // ── Overflow-menu handlers ────────────────────────────────────────────
  const handleDuplicate = () => {
    if (!definition) return;
    const clone = duplicatePipeline(definition.id);
    setMenuOpen(false);
    if (clone) navigate(`/pipelines/${clone.id}`);
  };

  const handleExport = () => {
    if (!definition) return;
    const json = exportPipelineJSON(definition.id);
    if (!json) return;
    downloadJSON(`${slugify(definition.name)}.pipeline.json`, json);
    setMenuOpen(false);
  };

  const handleCopyMermaid = async () => {
    if (!definition) return;
    setMenuOpen(false);
    const mermaid = toMermaid(definition);
    try {
      if (typeof navigator !== 'undefined' && navigator.clipboard?.writeText) {
        await navigator.clipboard.writeText(mermaid);
        toast('Mermaid diagram copied', { type: 'success' });
      } else {
        throw new Error('clipboard unavailable');
      }
    } catch (err) {
      // eslint-disable-next-line no-console
      console.warn('[PipelineEditor] clipboard write failed', err);
      toast('Could not copy Mermaid diagram', { type: 'error' });
    }
  };

  const handleFreezeRun = useCallback(async () => {
    if (!definition) return;
    setMenuOpen(false);

    // Find the latest completed run for this pipeline.
    const allRuns = Object.values(runs.runs)
      .filter(
        (r) => r.pipelineId === pipelineId && r.status === 'completed',
      )
      .sort((a, b) => b.startedAt.localeCompare(a.startedAt));

    const latestRun = allRuns[0];
    if (!latestRun) {
      toast('No completed run found — run the pipeline first.', { type: 'warning' });
      return;
    }

    try {
      const frozen = freezeRunIntoDefinition(definition, latestRun);
      await saveFrozenPipeline(frozen as typeof frozen & Record<string, unknown>);
      toast(`Frozen pipeline created: "${frozen.name}"`, { type: 'success' });
      navigate(`/pipelines/${frozen.id}`);
    } catch (err) {
      toast(`Freeze run failed: ${(err as Error).message}`, { type: 'error' });
    }
  }, [definition, runs.runs, pipelineId, toast, navigate]);

  const handleViewVersions = () => {
    setMenuOpen(false);
    setVersionDiffOpen(true);
  };

  const publishedSnapshotDef = useMemo<PipelineDefinition | null>(() => {
    if (!definition?.publishedSnapshot) return null;
    // The snapshot type is `Omit<PipelineDefinition, 'publishedSnapshot'>` —
    // structurally assignable where the modal needs a readable PipelineDefinition.
    return definition.publishedSnapshot as PipelineDefinition;
  }, [definition]);


  const handleDeleteConfirm = () => {
    if (!definition) return;
    deletePipeline(definition.id);
    setDeleteConfirmOpen(false);
    navigate('/pipelines');
  };

  const handleClearRunsConfirm = () => {
    clearRuns(pipelineId);
    setClearRunsConfirmOpen(false);
    toast('Run history cleared', { type: 'success' });
  };

  // ── Save-status chip ──────────────────────────────────────────────────
  // A failed save outranks everything else here. Both failure paths used to be
  // invisible: a version conflict reloaded the server's copy over the edit, so
  // the change vanished and the chip went back to "✓ Saved" as if it had
  // worked, and any other failure left the chip on "Saving…" forever.
  const saveChip: {
    label: string;
    variant: 'success' | 'info' | 'neutral' | 'warning' | 'danger';
    title?: string;
  } = saveError
    ? saveError.kind === 'conflict'
      ? { label: '⚠ Change dropped', variant: 'warning', title: saveError.message }
      : { label: '✗ Not saved', variant: 'danger', title: saveError.message }
    : dirty
      ? { label: 'Saving…', variant: 'info' }
      : savingFlash
        ? { label: '✓ Saved', variant: 'success' }
        : { label: '✓ Saved', variant: 'neutral' };

  // ── Version badge ─────────────────────────────────────────────────────
  const versionBadge = definition
    ? definition.status === 'published'
      ? {
          label: `v${definition.version} · Published`,
          variant: 'success' as const,
        }
      : typeof definition.publishedVersion === 'number'
        ? {
            label: `v${definition.version} · Draft (pub v${definition.publishedVersion})`,
            variant: 'warning' as const,
          }
        : {
            label: `v${definition.version} · Draft`,
            variant: 'neutral' as const,
          }
    : { label: 'Loading…', variant: 'neutral' as const };

  // ── Validation indicator ──────────────────────────────────────────────
  const validationIndicator = validation
    ? validation.errors.length > 0
      ? {
          label: `✗ ${validation.errors.length} error${validation.errors.length === 1 ? '' : 's'}`,
          variant: 'danger' as const,
        }
      : validation.warnings.length > 0
        ? {
            label: `⚠ ${validation.warnings.length} warning${validation.warnings.length === 1 ? '' : 's'}`,
            variant: 'warning' as const,
          }
        : { label: '✓ Valid', variant: 'success' as const }
    : { label: '…', variant: 'neutral' as const };

  // ── Validation popover — jump to node ────────────────────────────────
  const allIssues: ValidationIssue[] = validation
    ? [...validation.errors, ...validation.warnings]
    : [];

  const jumpToNode = (nodeId?: string) => {
    if (!nodeId) return;
    setSelectedNodeId(nodeId);
    setValidationOpen(false);
  };

  // ── Render ────────────────────────────────────────────────────────────
  if (!definition) {
    return (
      <div className="flex h-[calc(100vh-200px)] min-h-[520px] flex-col overflow-hidden rounded-lg border border-border bg-surface-inset font-[inherit] text-text-primary">
        <div className="flex flex-1 items-center justify-center text-[13px] text-text-tertiary">
          Loading pipeline…
        </div>
      </div>
    );
  }


  const runBtnLabel = isRunActive
    ? '⏹ Stop'
    : currentRun && currentRun.status !== 'running'
      ? '↻ Re-run'
      : '▶ Run';

  // ── Toolbar run status computation ──────────────────────────────────
  const totalSteps = definition ? definition.nodes.filter((n) => n.type !== 'trigger').length : 0;
  const completedSteps = currentRun
    ? Object.values(currentRun.steps).filter(
        (s) => s.status === 'completed' || s.status === 'skipped',
      ).length
    : 0;
  const elapsedMs = currentRun?.startedAt
    ? Date.now() - new Date(currentRun.startedAt).getTime()
    : 0;
  const elapsedSec = (elapsedMs / 1000).toFixed(1);

  // Determine what status to show in the toolbar
  const toolbarRunStatus: { text: string; variant: 'running' | 'success' | 'error' | 'none' } =
    isRunActive && currentRun
      ? { text: `Running (${completedSteps}/${totalSteps} steps) · ${elapsedSec}s`, variant: 'running' }
      : currentRun?.status === 'completed'
        ? {
            text: `Completed in ${currentRun.durationMs ? (currentRun.durationMs / 1000).toFixed(1) : '?'}s`,
            variant: 'success',
          }
        : currentRun?.status === 'failed'
          ? {
              text: `Failed at ${lookupStepName(definition, currentRun.error?.nodeId)}`,
              variant: 'error',
            }
          : { text: '', variant: 'none' };

  return (
    <div
      className="flex h-[calc(100vh-200px)] min-h-[520px] flex-col overflow-hidden rounded-lg border border-border bg-surface-inset font-[inherit] text-text-primary"
      data-testid="pipeline-editor"
    >
      {/* ── Top bar ───────────────────────────────────────────────── */}
      <div className="sticky top-0 z-[5] flex h-11 shrink-0 items-center gap-2.5 border-b border-border bg-surface px-3">
        <IconButton
          onClick={() => navigate('/pipelines')}
          aria-label="Back to pipelines"
          title="Back to pipelines"
        >
          ←
        </IconButton>

        <IconPicker
          value={definition.icon ?? '🔀'}
          onChange={setIcon}
        />

        {nameEditing ? (
          <Input
            ref={nameInputRef}
            value={nameDraft}
            onChange={(e) => setNameDraft(e.target.value)}
            onBlur={commitName}
            onKeyDown={(e) => {
              if (e.key === 'Enter') commitName();
              if (e.key === 'Escape') {
                setNameDraft(definition.name);
                setNameEditing(false);
              }
            }}
            className="w-[260px] font-bold"
            data-testid="pipeline-name-input"
          />
        ) : (
          <Button
            type="button"
            variant="ghost"
            onClick={() => setNameEditing(true)}
            className="max-w-[280px] cursor-text overflow-hidden text-ellipsis whitespace-nowrap rounded-md border border-transparent bg-transparent px-2 py-1 text-left font-[inherit] text-sm font-bold text-text-primary"
            title={definition.name}
            data-testid="pipeline-name"
          >
            {definition.name}
          </Button>
        )}

        {saveChip.title ? (
          <span title={saveChip.title}>
            <StatusPill state={toPillState(saveChip.variant)} label={saveChip.label} data-testid="save-status" />
          </span>
        ) : (
          <StatusPill state={toPillState(saveChip.variant)} label={saveChip.label} data-testid="save-status" />
        )}
        {/* The chip is four words; a dropped edit deserves the sentence. Shown
            beside it rather than as a toast, because a toast for something that
            already happened is gone before the person looks up. */}
        {saveError && (
          <span
            className="max-w-[420px] text-[11px] text-danger-fg"
            data-testid="save-error-detail"
          >
            {saveError.message}
          </span>
        )}

        <StatusPill
          state={toPillState(versionBadge.variant)}
          label={versionBadge.label}
          data-testid="version-badge"
        />

        <div className="relative" ref={validationRef}>
          <Button
            type="button"
            variant="ghost"
            onClick={() => setValidationOpen((x) => !x)}
            className="cursor-pointer border-none bg-transparent p-0"
            data-testid="validation-indicator"
          >
            <StatusPill state={toPillState(validationIndicator.variant)} label={validationIndicator.label} />
          </Button>
          {allIssues.length > 0 ? (
            <InlineMenu
              open={validationOpen}
              onClose={() => setValidationOpen(false)}
              placement="bottom-start"
              trigger={validationRef}
              role="group"
              aria-label="Validation issues"
              data-testid="validation-popover"
              className="min-w-[260px] max-w-[360px] max-h-[320px] overflow-y-auto p-0 shadow-[0_12px_28px_rgba(15,23,42,0.14)]"
            >
              {allIssues.map((issue, idx) => (
                <Button
                  key={`${issue.code}-${idx}`}
                  type="button"
                  variant="ghost"
                  fullWidth
                  onClick={() => jumpToNode(issue.nodeId)}
                  className={cn(
                    'flex items-start gap-2 border-none bg-transparent px-3.5 py-2 text-left font-[inherit] text-[13px] leading-[1.4] text-text-primary',
                    idx === allIssues.length - 1 ? '' : 'border-b border-border',
                    issue.nodeId ? 'cursor-pointer' : 'cursor-default',
                  )}
                >
                  <span
                    className={cn(
                      'text-xs font-bold',
                      issue.severity === 'error' ? 'text-danger-fg' : 'text-warning-fg',
                    )}
                  >
                    {issue.severity === 'error' ? '✗' : '⚠'}
                  </span>
                  <span className="flex-1 text-xs">
                    <div className="font-semibold">{issue.code}</div>
                    <div className="text-text-secondary">
                      {issue.message}
                    </div>
                    {issue.nodeId ? (
                      <div className="mt-0.5 text-[11px] text-primary">
                        Jump to node →
                      </div>
                    ) : null}
                  </span>
                </Button>
              ))}
            </InlineMenu>
          ) : null}
        </div>

        {gateway ? <PipelinePresenceSource pipelineId={pipelineId} ownUserId={identityUserId} onChange={setEditors} /> : null}
        {editors.length > 0 && (
          <span data-testid="pipeline-editor-presence" title={editors.map((e) => e.name).join(', ')}>
            <PresenceAvatars users={editors} maxVisible={4} size={24} />
          </span>
        )}

        {/* ── Run status indicator ──────────────────────────── */}
        {toolbarRunStatus.variant !== 'none' && (
          <StatusPill
            state={
              toolbarRunStatus.variant === 'running'
                ? 'info'
                : toolbarRunStatus.variant === 'success'
                  ? 'success'
                  : 'error'
            }
            icon={toolbarRunStatus.variant === 'running' ? <Spinner className="border-t-primary" /> : undefined}
            label={`${toolbarRunStatus.variant === 'success' ? '✓ ' : toolbarRunStatus.variant === 'error' ? '✗ ' : ''}${toolbarRunStatus.text}`}
            data-testid="run-status-indicator"
          />
        )}

        <div className="flex-1" />

        <Button
          variant="secondary"
          onClick={() => navigate('/pipelines/metrics')}
          title="View pipeline metrics dashboard"
          data-testid="metrics-button"
        >
          Metrics
        </Button>

        <Button
          variant="secondary"
          onClick={handleExport}
          title="Export pipeline as JSON"
          data-testid="export-button"
        >
          Export
        </Button>

        <Button
          variant="success"
          onClick={() => {
            // One-click publish — no confirmation dialog. Publish is just a
            // monotonic version bump that marks the current draft live/runnable.
            // (Tagging + deploying a specific version is a separate, future flow.)
            if (!canPublish) return;
            // Wait for the answer before claiming one. This used to fire the
            // success toast the instant publish was CALLED, so a refusal —
            // a validation gate, a version conflict, a dead server — still told
            // the operator their pipeline was live.
            void publish().then((outcome) => {
              if (outcome.ok) {
                toast('Pipeline published', { type: 'success' });
              } else {
                toast(outcome.reason, { type: 'error', durationMs: 8000 });
              }
            });
          }}
          title={
            !hasUnpublishedChanges
              ? `v${currentVersion} is already published`
              : hasErrors
                ? 'Fix validation errors to publish'
                : `Publish v${currentVersion}`
          }
          disabled={!canPublish}
          data-testid="publish-button"
        >
          {hasUnpublishedChanges ? 'Publish' : 'Published'}
        </Button>

        <Button
          variant={isRunActive ? 'danger-solid' : 'primary'}
          onClick={handleRunClick}
          disabled={runDisabled || isTriggering}
          title={runTitle}
          data-testid="run-button"
        >
          {isTriggering ? (
            <Inline as="span" gap="xs">
              <Spinner className="border-t-white" />
              Triggering…
            </Inline>
          ) : (
            runBtnLabel
          )}
        </Button>

        {breakpoints.size > 0 && (
          <Button
            type="button"
            variant="secondary"
            onClick={handleDebugRunClick}
            disabled={runDisabled || isRunActive}
            title={`Debug run (${breakpoints.size} breakpoint${breakpoints.size > 1 ? 's' : ''})`}
            className={cn(
              'flex-shrink-0 rounded-md border-none bg-warning px-3.5 py-1.5 font-[inherit] text-[13px] font-semibold text-white',
              (runDisabled || isRunActive) ? 'cursor-not-allowed opacity-50' : 'cursor-pointer',
            )}
            data-testid="debug-run-button"
          >
            Debug ({breakpoints.size})
          </Button>
        )}

        <div className="relative" ref={menuRef}>
          <IconButton
            onClick={() => setMenuOpen((x) => !x)}
            aria-label="More actions"
            data-testid="overflow-menu-btn"
          >
            ⋯
          </IconButton>
          <InlineMenu
            open={menuOpen}
            onClose={() => setMenuOpen(false)}
            placement="bottom-end"
            trigger={menuRef}
            role="menu"
            aria-label="More actions"
            data-testid="overflow-menu"
            className="min-w-[200px] max-w-[360px] max-h-[320px] overflow-y-auto p-0 shadow-[0_12px_28px_rgba(15,23,42,0.14)]"
          >
              <Button type="button" variant="ghost" fullWidth className={MENU_ITEM_CLASS} role="menuitem" onClick={handleDuplicate}>
                Duplicate
              </Button>
              <Button
                type="button"
                variant="ghost"
                fullWidth
                className={MENU_ITEM_CLASS}
                role="menuitem"
                onClick={handleFreezeRun}
                data-testid="freeze-run-btn"
                title="Create a sibling pipeline where each scatter arm becomes a hardcoded, deterministic CropNode"
              >
                Freeze run…
              </Button>
              <Button
                type="button"
                variant="ghost"
                fullWidth
                className={MENU_ITEM_CLASS}
                role="menuitem"
                onClick={handleCopyMermaid}
                data-testid="copy-mermaid-btn"
              >
                Copy Mermaid
              </Button>
              <Button
                type="button"
                variant="ghost"
                fullWidth
                className={MENU_ITEM_CLASS}
                role="menuitem"
                onClick={handleViewVersions}
                data-testid="view-versions-btn"
              >
                View changes since publish
              </Button>
              <Button
                type="button"
                variant="ghost"
                fullWidth
                className={MENU_ITEM_CLASS}
                role="menuitem"
                onClick={() => {
                  setMenuOpen(false);
                  revert();
                }}
                disabled={typeof definition.publishedVersion !== 'number'}
              >
                Revert to published
              </Button>
              <div className="my-1 border-t border-border-subtle" />
              <Button
                type="button"
                variant="ghost"
                fullWidth
                className={MENU_ITEM_CLASS}
                role="menuitem"
                onClick={() => {
                  setMenuOpen(false);
                  toggleShowTags();
                }}
                data-testid="toggle-tags-row"
              >
                {showTags ? 'Hide tags' : 'Show tags'}
              </Button>
              <Button
                type="button"
                variant="ghost"
                fullWidth
                className={MENU_ITEM_CLASS}
                role="menuitem"
                onClick={() => {
                  setMenuOpen(false);
                  setSidebarTab('runs');
                }}
              >
                View run history
              </Button>
              <Button
                type="button"
                variant="ghost"
                fullWidth
                className={cn(MENU_ITEM_CLASS, 'text-danger-fg')}
                role="menuitem"
                onClick={() => {
                  setMenuOpen(false);
                  setClearRunsConfirmOpen(true);
                }}
              >
                Clear run history
              </Button>
              {import.meta.env.DEV ? (
                <>
                  <div className="my-1 border-t border-border-subtle" />
                  <Button
                    type="button"
                    variant="ghost"
                    fullWidth
                    className={MENU_ITEM_CLASS}
                    role="menuitem"
                    data-testid="sim-panel-open"
                    title="Dev-only event simulator"
                    onClick={() => {
                      setMenuOpen(false);
                      setSimPanelOpen(true);
                    }}
                  >
                    🧪 Event simulator…
                  </Button>
                </>
              ) : null}
              <div className="my-1 border-t border-border-subtle" />
              <Button
                type="button"
                variant="ghost"
                fullWidth
                className={cn(MENU_ITEM_CLASS, 'text-danger-fg')}
                role="menuitem"
                onClick={() => {
                  setMenuOpen(false);
                  setDeleteConfirmOpen(true);
                }}
              >
                Delete
              </Button>
          </InlineMenu>
        </div>
      </div>

      {/* ── Tags row (compact metadata strip) — hidden by default ── */}
      {showTags ? (
        <div
          data-testid="tags-row"
          className="sticky top-11 z-[4] flex min-h-[34px] shrink-0 items-center gap-2 border-b border-border bg-surface-inset px-4 py-1.5"
        >
          <SectionLabel className="text-[11px] tracking-normal">TAGS</SectionLabel>
          <TagEditor
            value={definition.tags ?? []}
            onChange={setTags}
            placeholder="add tag…"
          />
        </div>
      ) : null}

      {/* ── Workspace (palette + canvas + right sidebar) ────────── */}
      <div className="relative flex flex-1 min-h-0 overflow-hidden">
        <PaletteRail
          disabledTypes={disabledTypes}
          contextTypes={definition?.nodes.map((n) => n.type) ?? []}
          serverKinds={serverKinds}
          // A pipeline with no steps is the one case where the palette is the
          // only useful thing on screen. `definition` is null while loading,
          // which is not the same as empty, so the check is explicit.
          isEmptyPipeline={definition ? definition.nodes.length === 0 : false}
        />
        <div className="relative flex min-h-0 flex-1 min-w-0 flex-col">
          <PipelineCanvas
            errorNodeId={activeError?.nodeId ?? null}
            onErrorNodePosition={handleErrorNodePosition}
            breakpoints={breakpoints}
            onToggleBreakpoint={handleToggleBreakpoint}
            pausedAtNodeId={pausedBreakpoint?.stepId ?? null}
          />
        </div>

        {/* ── Right sidebar with tabs ─────────────────────────── */}
        {/* Debug tab needs more horizontal room for ContextInspector keys + */}
        {/* the paused-step button stack — widen from 350 → 560 when active. */}
        <div
          className={cn(
            'flex shrink-0 flex-col overflow-hidden border-l border-border bg-surface',
            sidebarTab === 'debug' ? 'w-[560px]' : 'w-[350px]',
          )}
          data-testid="right-sidebar"
        >
          {!(selectedNodeId !== null && sidebarTab === 'config') && (
            <Tabs
              items={pausedBreakpoint ? [...SIDEBAR_TAB_ITEMS, DEBUG_TAB_ITEM] : SIDEBAR_TAB_ITEMS}
              value={sidebarTab}
              onValueChange={(id) => setSidebarTab(id as SidebarTab)}
              aria-label="Editor sidebar"
              size="sm"
              stretch
              className="flex h-[38px] shrink-0"
              getItemTestId={(item) => `sidebar-tab-${item.id}`}
            />
          )}
          <div className="flex flex-1 flex-col overflow-y-auto">
            {sidebarTab === 'config' && (
              selectedNodeId !== null ? (
                <ConfigPanel />
              ) : (
                <PipelineOverview
                  definition={definition}
                  issues={allIssues}
                  onSelectNode={setSelectedNodeId}
                />
              )
            )}
            {sidebarTab === 'runs' && (
              <PipelineRunsPanel
                pipelineId={pipelineId}
                onClose={() => setSidebarTab('config')}
              />
            )}
            {sidebarTab === 'debug' && pausedBreakpoint && (() => {
              const pausedRun = runs.runs[pausedBreakpoint.runId] ?? null;
              const pausedStep = pausedRun?.steps?.[pausedBreakpoint.stepId];
              const stepPatches = pausedStep?.patches ?? [];
              const canApplyAndContinue =
                !!dirtyPatch &&
                dirtyPatchStepId === pausedBreakpoint.stepId &&
                Object.keys(dirtyPatch).length > 0;
              const revertAllowed = pausedRun?.status === 'paused_at_breakpoint';
              return (
                <div
                  data-testid="breakpoint-pause-overlay"
                  className="flex flex-1 min-h-0 flex-col font-[inherit]"
                >
                  {/* Header */}
                  <div className="flex shrink-0 flex-col gap-0.5 border-b border-border bg-[rgba(217,119,6,0.12)] px-3 py-2.5">
                    <SectionLabel className="text-[11px] tracking-[0.04em] text-warning-fg">
                      Paused at
                    </SectionLabel>
                    <span className="text-[13px] font-semibold text-text-primary">
                      {lookupStepName(definition, pausedBreakpoint.stepId)}
                    </span>
                    <span className="font-code text-[10px] text-text-tertiary">
                      {pausedBreakpoint.stepId.slice(0, 8)}
                    </span>
                  </div>

                  {/* Action stack — full-width, vertical */}
                  <div className="flex shrink-0 flex-col gap-1.5 border-b border-border px-3 py-2.5">
                    {canApplyAndContinue && (
                      <Button
                        type="button"
                        variant="ghost"
                        onClick={handleApplyAndContinue}
                        disabled={applyingPatch}
                        data-testid="breakpoint-apply-continue-btn"
                        className={cn(
                          'w-full rounded border-none bg-code-green px-3 py-2 font-[inherit] text-xs font-semibold text-code-surface',
                          applyingPatch ? 'cursor-wait opacity-70' : 'cursor-pointer',
                        )}
                      >
                        {applyingPatch ? 'Applying…' : 'Apply & Continue'}
                      </Button>
                    )}
                    <Button
                      type="button"
                      variant="ghost"
                      onClick={handleBreakpointContinue}
                      disabled={applyingPatch}
                      data-testid="breakpoint-continue-btn"
                      className={cn(
                        'w-full rounded border-none bg-warning px-3 py-2 font-[inherit] text-xs font-semibold text-white',
                        applyingPatch ? 'cursor-not-allowed opacity-60' : 'cursor-pointer',
                      )}
                    >
                      Continue
                    </Button>
                    <Button
                      type="button"
                      variant="ghost"
                      onClick={handleBreakpointStepOver}
                      disabled={applyingPatch}
                      data-testid="breakpoint-step-over-btn"
                      className={cn(
                        'w-full rounded border border-warning bg-transparent px-3 py-2 font-[inherit] text-xs font-semibold text-warning-fg',
                        applyingPatch ? 'cursor-not-allowed opacity-60' : 'cursor-pointer',
                      )}
                    >
                      Step Over
                    </Button>
                    <Button
                      type="button"
                      variant="ghost"
                      onClick={handleBreakpointResumeAll}
                      disabled={applyingPatch}
                      data-testid="breakpoint-resume-all-btn"
                      className={cn(
                        'w-full rounded border border-warning bg-transparent px-3 py-2 font-[inherit] text-xs font-semibold text-warning-fg',
                        applyingPatch ? 'cursor-not-allowed opacity-60' : 'cursor-pointer',
                      )}
                    >
                      Resume All
                    </Button>
                  </div>

                  {/* ContextInspector — full width, scrollable */}
                  <div className="flex-1 min-h-0 overflow-hidden border-b border-border bg-surface-inset">
                    {pausedRun ? (
                      <ContextInspector
                        run={pausedRun}
                        activeStepId={pausedBreakpoint.stepId}
                        editable
                        onEditBufferChange={handleContextEditBufferChange}
                        resetEditBufferKey={resetEditBufferKey}
                      />
                    ) : (
                      <div className="p-3 text-xs text-text-tertiary">
                        Loading run…
                      </div>
                    )}
                  </div>

                  {/* Patch history — collapsed by default. <Disclosure
                      density="compact"> (not <CollapsibleSection>, whose
                      fixed recipe — px-4 py-3, text-sm, chevron icon — is a
                      materially bigger, more prominent header than this
                      debug panel's density wants). */}
                  <Disclosure
                    data-testid="breakpoint-patch-history"
                    className="shrink-0 rounded-none border-x-0 border-b-0 border-t border-border bg-surface"
                    summaryClassName="text-[10px] font-bold uppercase tracking-[0.04em] text-text-primary"
                    density="compact"
                    summary={`Patch history (${stepPatches.length})`}
                  >
                    <div className="max-h-[220px] overflow-auto">
                      {stepPatches.length === 0 ? (
                        <div
                          className="text-[11px] italic text-text-tertiary"
                          data-testid="breakpoint-patch-history-empty"
                        >
                          No patches applied yet.
                        </div>
                      ) : (
                        <div className="flex flex-col gap-1.5">
                          {stepPatches.map((p) => {
                            const reverted = !!p.revertedAt;
                            return (
                              <div
                                key={p.patchId}
                                data-testid={`breakpoint-patch-row-${p.patchId}`}
                                className={cn(
                                  'flex flex-col gap-1 rounded border border-border px-2 py-1.5',
                                  reverted ? 'bg-[rgba(108,112,134,0.1)] opacity-60' : 'bg-code-bg',
                                )}
                              >
                                <div className="flex flex-wrap items-center gap-1 text-[10px] text-code-text">
                                  <span className="font-code">
                                    {p.patchId.slice(0, 8)}
                                  </span>
                                  {p.unvalidated && (
                                    <Chip
                                      translucent
                                      palette="code"
                                      tone="warning"
                                      size="xs"
                                      data-testid={`breakpoint-patch-unvalidated-${p.patchId}`}
                                      title="No validator was registered for this step's node type"
                                    >
                                      ⚠ Unvalidated
                                    </Chip>
                                  )}
                                  {reverted && (
                                    <Chip translucent palette="code" tone="neutral" size="xs">
                                      Reverted
                                    </Chip>
                                  )}
                                </div>
                                <div className="text-[10px] text-code-comment">
                                  {p.appliedAt}
                                  {p.appliedBy && (
                                    <>
                                      {' · '}
                                      <span className="text-code-text">{p.appliedBy}</span>
                                    </>
                                  )}
                                </div>
                                {!reverted && (
                                  <Button
                                    type="button"
                                    variant="ghost"
                                    size="sm"
                                    data-testid={`breakpoint-patch-revert-${p.patchId}`}
                                    onClick={() => handleRevertPatch(p.patchId)}
                                    disabled={!revertAllowed || revertingPatchId === p.patchId}
                                    title={
                                      revertAllowed
                                        ? 'Revert this patch'
                                        : 'Run has progressed past this breakpoint — revert no longer allowed'
                                    }
                                    className={cn(
                                      'self-start rounded-sm border bg-transparent px-2 py-0.5 font-[inherit] text-[10px] font-semibold',
                                      revertAllowed ? 'border-code-red text-code-red' : 'border-code-border text-code-raised',
                                      revertAllowed && revertingPatchId !== p.patchId ? 'cursor-pointer' : 'cursor-not-allowed',
                                    )}
                                  >
                                    {revertingPatchId === p.patchId ? 'Reverting…' : 'Revert'}
                                  </Button>
                                )}
                              </div>
                            );
                          })}
                        </div>
                      )}
                    </div>
                  </Disclosure>
                </div>
              );
            })()}
          </div>
        </div>
      </div>

      {/* ── Breakpoint paused indicator (when sidebar is on a non-debug tab) ── */}
      {pausedBreakpoint && sidebarTab !== 'debug' && (
        <Button
          type="button"
          variant="ghost"
          data-testid="breakpoint-paused-pill"
          onClick={() => setSidebarTab('debug')}
          className="fixed top-[100px] left-1/2 z-30 inline-flex h-[30px] w-max -translate-x-1/2 cursor-pointer items-center gap-1.5 rounded-full border-none bg-warning px-3.5 font-[inherit] text-xs font-semibold text-white shadow-[0_4px_12px_rgba(217,119,6,0.3)]"
        >
          <span aria-hidden="true">🟠</span>
          <span>
            Paused at {lookupStepName(definition, pausedBreakpoint.stepId)} — click to debug
          </span>
        </Button>
      )}


      {/* ── Error drill-down overlay ────────────────────────────── */}
      {activeError && errorNodeAnchor && (
        <ErrorOverlay
          error={activeError}
          anchor={errorNodeAnchor}
          onDismiss={handleDismissError}
          onRetry={handleRetryFromError}
        />
      )}


      {/* ── Live LLM output panel (bottom drawer) ────────────────── */}
      <LiveOutputPanel
        runId={currentRunId}
        visible={isRunActive && liveOutputVisible}
      />


      <EditorModals
        definitionName={definition.name}
        deleteConfirmOpen={deleteConfirmOpen}
        onDeleteClose={() => setDeleteConfirmOpen(false)}
        onDeleteConfirm={handleDeleteConfirm}
        clearRunsConfirmOpen={clearRunsConfirmOpen}
        onClearRunsClose={() => setClearRunsConfirmOpen(false)}
        onClearRunsConfirm={handleClearRunsConfirm}
        versionDiffOpen={versionDiffOpen}
        onVersionDiffClose={() => setVersionDiffOpen(false)}
        currentDef={definition}
        publishedDef={publishedSnapshotDef}
        onJumpToNode={setSelectedNodeId}
        simPanelOpen={simPanelOpen}
        onSimPanelClose={() => setSimPanelOpen(false)}
      />
      <Modal
        open={triggerInputOpen}
        onClose={() => setTriggerInputOpen(false)}
        title="Trigger inputs"
        maxWidth={520}
        footer={
          <>
            <Button variant="ghost" onClick={() => setTriggerInputOpen(false)}>Cancel</Button>
            <Button
              variant="primary"
              onClick={handleTriggerInputSubmit}
              disabled={!triggerInputReady}
            >
              Run
            </Button>
          </>
        }
      >
        <Stack gap="lg">
          <p className="m-0 text-xs text-text-secondary">
            This pipeline expects input data. Provide values for the trigger context:
          </p>
          {triggerInputKeys.map((spec, idx) => {
            if (spec.kind === 'image') {
              const current = triggerInputValues[spec.key];
              const resolved =
                current && typeof current === 'object'
                  ? (current as UploadedImage)
                  : null;
              return (
                <ImagePickerInput
                  key={spec.key}
                  label={spec.key}
                  value={resolved}
                  autoFocus={idx === 0}
                  onChange={(next) =>
                    setTriggerInputValues((prev) => ({ ...prev, [spec.key]: next }))
                  }
                />
              );
            }
            const textVal = typeof triggerInputValues[spec.key] === 'string'
              ? (triggerInputValues[spec.key] as string)
              : '';
            return (
              <label
                key={spec.key}
                className="flex flex-col gap-1 text-xs"
              >
                <span className="font-medium text-text-primary">{spec.key}</span>
                <Textarea
                  data-autofocus={idx === 0 ? true : undefined}
                  rows={3}
                  className="resize-y text-xs"
                  value={textVal}
                  onChange={(e) =>
                    setTriggerInputValues((prev) => ({ ...prev, [spec.key]: e.target.value }))
                  }
                />
              </label>
            );
          })}
        </Stack>
      </Modal>
    </div>
  );
}

