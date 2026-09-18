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
import type { CSSProperties } from 'react';
import { Navigate, useNavigate, useParams } from 'react-router';
import { useClickOutside } from './hooks/useClickOutside';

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
import TagEditor from '../shared/TagEditor';
import { useToast } from '../shared/ToastProvider';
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
import { colors } from '../../constants/styles';
import type {
  NodeType,
  NodeData,
  PipelineDefinition,
  PipelineEventMap,
  PipelineRunError,
  ValidationIssue,
} from '../../types/pipeline';
import { downloadJSON } from './utils/fileUtils';
import Button from './ui/Button';
import IconButton from './ui/IconButton';
import Modal from '../shared/Modal';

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
// Styles
// ---------------------------------------------------------------------------

const pageStyle: CSSProperties = {
  display: 'flex',
  flexDirection: 'column',
  // Hard height (not just min-height): every flex child below (palette,
  // canvas, right sidebar) relies on a bounded ancestor for its internal
  // overflow-y to engage. With only a min-height, the page grows to the
  // palette's full content height (~2200px with 35 node types), the canvas
  // pane inherits that, and the whole editor scrolls with the AppLayout
  // body instead of panels scrolling internally. 200px approximates the
  // AppLayout header + primary tabs + sub-nav + outer padding above this
  // page; the min-height floor keeps the editor usable in short windows
  // (the body scrolls again below that floor).
  height: 'calc(100vh - 200px)',
  minHeight: 520,
  background: colors.surfaceInset,
  fontFamily: 'inherit',
  color: colors.textPrimary,
  borderRadius: 8,
  border: `1px solid ${colors.border}`,
  overflow: 'hidden',
};

const topBarStyle: CSSProperties = {
  height: 44,
  flexShrink: 0,
  display: 'flex',
  alignItems: 'center',
  gap: 10,
  padding: '0 12px',
  borderBottom: `1px solid ${colors.border}`,
  background: colors.surface,
  // Sticky so the run/save controls remain visible if the workspace grows
  // taller than the viewport (e.g. during scroll on a tall canvas).
  position: 'sticky',
  top: 0,
  zIndex: 5,
};

const workspaceStyle: CSSProperties = {
  flex: 1,
  display: 'flex',
  minHeight: 0,
  position: 'relative',
  overflow: 'hidden',
};

const canvasAreaStyle: CSSProperties = {
  flex: 1,
  minWidth: 0,
  // pageStyle now sets a hard height, so the flex chain defines this
  // pane's height; the old 600px floor would re-inflate the workspace
  // past the viewport on shorter windows (pageStyle's 520px min-height
  // is the usability floor instead).
  minHeight: 0,
  position: 'relative',
  display: 'flex',
  flexDirection: 'column',
};


const nameButtonStyle: CSSProperties = {
  padding: '4px 8px',
  fontSize: 14,
  fontWeight: 700,
  color: colors.textPrimary,
  background: 'transparent',
  border: '1px solid transparent',
  borderRadius: 6,
  cursor: 'text',
  fontFamily: 'inherit',
  maxWidth: 280,
  overflow: 'hidden',
  textOverflow: 'ellipsis',
  whiteSpace: 'nowrap',
  textAlign: 'left',
};

const nameInputStyle: CSSProperties = {
  padding: '4px 8px',
  fontSize: 14,
  fontWeight: 700,
  color: colors.textPrimary,
  background: colors.surface,
  border: `1px solid ${colors.borderField}`,
  borderRadius: 6,
  fontFamily: 'inherit',
  outline: 'none',
  width: 260,
};

const chipBase: CSSProperties = {
  display: 'inline-flex',
  alignItems: 'center',
  gap: 4,
  padding: '2px 8px',
  borderRadius: 4,
  fontSize: 11,
  fontWeight: 600,
  fontFamily: 'inherit',
  lineHeight: 1.4,
  whiteSpace: 'nowrap',
};

const popoverStyle: CSSProperties = {
  position: 'absolute',
  top: '100%',
  marginTop: 6,
  background: colors.surface,
  border: `1px solid ${colors.border}`,
  borderRadius: 8,
  boxShadow: '0 12px 28px rgba(15,23,42,0.14)',
  padding: 0,
  minWidth: 260,
  maxWidth: 360,
  maxHeight: 320,
  overflowY: 'auto',
  zIndex: 20,
};

const runBtnStyle = (disabled: boolean, running: boolean): CSSProperties => ({
  padding: '6px 14px',
  fontSize: 13,
  fontWeight: 600,
  background: running ? '#dc2626' : colors.primary,
  color: '#ffffff',
  border: 'none',
  borderRadius: 6,
  cursor: disabled ? 'not-allowed' : 'pointer',
  opacity: disabled ? 0.5 : 1,
  fontFamily: 'inherit',
  flexShrink: 0,
});

const menuBtnStyle: CSSProperties = {
  display: 'block',
  width: '100%',
  textAlign: 'left',
  padding: '8px 14px',
  fontSize: 13,
  border: 'none',
  background: 'transparent',
  cursor: 'pointer',
  fontFamily: 'inherit',
  color: colors.textPrimary,
};

// ---------------------------------------------------------------------------
// Right sidebar styles
// ---------------------------------------------------------------------------

const sidebarWidth = 350;

const sidebarStyle: CSSProperties = {
  width: sidebarWidth,
  flexShrink: 0,
  borderLeft: `1px solid ${colors.border}`,
  background: colors.surface,
  display: 'flex',
  flexDirection: 'column',
  overflow: 'hidden',
};

const sidebarTabsRowStyle: CSSProperties = {
  height: 38,
  display: 'flex',
  borderBottom: `1px solid ${colors.border}`,
  flexShrink: 0,
};

const sidebarTabStyle = (active: boolean): CSSProperties => ({
  flex: 1,
  border: 'none',
  background: 'transparent',
  fontSize: 12,
  fontWeight: 600,
  color: active ? colors.textPrimary : colors.textSecondary,
  borderBottom: active ? `2px solid ${colors.primary}` : '2px solid transparent',
  cursor: 'pointer',
  fontFamily: 'inherit',
  padding: '0 8px',
});

const sidebarBodyStyle: CSSProperties = {
  flex: 1,
  overflowY: 'auto',
  display: 'flex',
  flexDirection: 'column',
};

// ---------------------------------------------------------------------------
// Run status in toolbar styles
// ---------------------------------------------------------------------------

const runStatusChipStyle: CSSProperties = {
  display: 'inline-flex',
  alignItems: 'center',
  gap: 6,
  padding: '2px 10px',
  borderRadius: 4,
  fontSize: 12,
  fontWeight: 600,
  fontFamily: 'inherit',
  lineHeight: 1.4,
  whiteSpace: 'nowrap',
};

const spinnerStyle: CSSProperties = {
  display: 'inline-block',
  width: 12,
  height: 12,
  border: '2px solid var(--color-border, #e2e8f0)',
  borderTopColor: colors.primary,
  borderRadius: '50%',
  animation: 'spin 0.6s linear infinite',
};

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
  const navigate = useNavigate();
  const editor = usePipelineEditor();
  const runs = usePipelineRuns();
  const { toast } = useToast();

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
  useClickOutside(menuRef, () => setMenuOpen(false), menuOpen);
  useClickOutside(validationRef, () => setValidationOpen(false), validationOpen);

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

  const chipVariantStyle = (
    variant: 'success' | 'info' | 'neutral' | 'warning' | 'danger',
  ): CSSProperties => {
    const palette: Record<
      'success' | 'info' | 'neutral' | 'warning' | 'danger',
      { bg: string; fg: string }
    > = {
      neutral: { bg: '#f1f5f9', fg: '#475569' },
      success: { bg: '#f0fdf4', fg: '#16a34a' },
      warning: { bg: '#fffbeb', fg: '#d97706' },
      danger: { bg: '#fef2f2', fg: '#dc2626' },
      info: { bg: '#eff6ff', fg: '#2563eb' },
    };
    const p = palette[variant];
    return { ...chipBase, background: p.bg, color: p.fg };
  };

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
      <div style={pageStyle}>
        <div
          style={{
            flex: 1,
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'center',
            color: colors.textTertiary,
            fontSize: 13,
          }}
        >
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
    <div style={pageStyle} data-testid="pipeline-editor">
      {/* ── Top bar ───────────────────────────────────────────────── */}
      <div style={topBarStyle}>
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
          <input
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
            style={nameInputStyle}
            data-testid="pipeline-name-input"
          />
        ) : (
          <button
            type="button"
            onClick={() => setNameEditing(true)}
            style={nameButtonStyle}
            title={definition.name}
            data-testid="pipeline-name"
          >
            {definition.name}
          </button>
        )}

        <span
          style={chipVariantStyle(saveChip.variant)}
          data-testid="save-status"
          {...(saveChip.title ? { title: saveChip.title } : {})}
          {...(saveError ? { role: 'status' } : {})}
        >
          {saveChip.label}
        </span>
        {/* The chip is four words; a dropped edit deserves the sentence. Shown
            beside it rather than as a toast, because a toast for something that
            already happened is gone before the person looks up. */}
        {saveError && (
          <span
            style={{ fontSize: 11, color: colors.state.failed, maxWidth: 420 }}
            data-testid="save-error-detail"
          >
            {saveError.message}
          </span>
        )}

        <span
          style={chipVariantStyle(versionBadge.variant)}
          data-testid="version-badge"
        >
          {versionBadge.label}
        </span>

        <div style={{ position: 'relative' }} ref={validationRef}>
          <button
            type="button"
            onClick={() => setValidationOpen((x) => !x)}
            style={{
              ...chipVariantStyle(validationIndicator.variant),
              cursor: 'pointer',
              border: 'none',
            }}
            data-testid="validation-indicator"
          >
            {validationIndicator.label}
          </button>
          {validationOpen && allIssues.length > 0 ? (
            <div style={popoverStyle}>
              {allIssues.map((issue, idx) => (
                <button
                  key={`${issue.code}-${idx}`}
                  type="button"
                  onClick={() => jumpToNode(issue.nodeId)}
                  style={{
                    ...menuBtnStyle,
                    borderBottom:
                      idx === allIssues.length - 1
                        ? 'none'
                        : `1px solid ${colors.border}`,
                    display: 'flex',
                    gap: 8,
                    alignItems: 'flex-start',
                    lineHeight: 1.4,
                    cursor: issue.nodeId ? 'pointer' : 'default',
                  }}
                >
                  <span
                    style={{
                      color:
                        issue.severity === 'error'
                          ? '#dc2626'
                          : '#d97706',
                      fontWeight: 700,
                      fontSize: 12,
                    }}
                  >
                    {issue.severity === 'error' ? '✗' : '⚠'}
                  </span>
                  <span style={{ flex: 1, fontSize: 12 }}>
                    <div style={{ fontWeight: 600 }}>{issue.code}</div>
                    <div style={{ color: colors.textSecondary }}>
                      {issue.message}
                    </div>
                    {issue.nodeId ? (
                      <div
                        style={{
                          marginTop: 2,
                          fontSize: 11,
                          color: colors.primary,
                        }}
                      >
                        Jump to node →
                      </div>
                    ) : null}
                  </span>
                </button>
              ))}
            </div>
          ) : null}
        </div>

        {/* ── Run status indicator ──────────────────────────── */}
        {toolbarRunStatus.variant !== 'none' && (
          <span
            style={{
              ...runStatusChipStyle,
              background:
                toolbarRunStatus.variant === 'running'
                  ? '#eff6ff'
                  : toolbarRunStatus.variant === 'success'
                    ? '#f0fdf4'
                    : '#fef2f2',
              color:
                toolbarRunStatus.variant === 'running'
                  ? '#2563eb'
                  : toolbarRunStatus.variant === 'success'
                    ? '#16a34a'
                    : '#dc2626',
            }}
            data-testid="run-status-indicator"
          >
            {toolbarRunStatus.variant === 'running' && (
              <span style={spinnerStyle} />
            )}
            {toolbarRunStatus.variant === 'success' && '✓ '}
            {toolbarRunStatus.variant === 'error' && '✗ '}
            {toolbarRunStatus.text}
          </span>
        )}

        <div style={{ flex: 1 }} />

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

        <button
          type="button"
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
          style={{
            padding: '6px 12px',
            fontSize: 13,
            fontWeight: 600,
            background: canPublish ? '#16a34a' : colors.surfaceHover,
            color: canPublish ? '#ffffff' : colors.textTertiary,
            border: 'none',
            borderRadius: 6,
            cursor: canPublish ? 'pointer' : 'default',
            opacity: canPublish ? 1 : 0.7,
            fontFamily: 'inherit',
            flexShrink: 0,
          }}
          data-testid="publish-button"
        >
          {hasUnpublishedChanges ? 'Publish' : 'Published'}
        </button>

        <button
          type="button"
          onClick={handleRunClick}
          disabled={runDisabled || isTriggering}
          title={runTitle}
          style={runBtnStyle(runDisabled || isTriggering, isRunActive)}
          data-testid="run-button"
        >
          {isTriggering ? (
            <span style={{ display: 'inline-flex', alignItems: 'center', gap: 6 }}>
              <span style={{ ...spinnerStyle, borderTopColor: '#ffffff' }} />
              Triggering…
            </span>
          ) : (
            runBtnLabel
          )}
        </button>

        {breakpoints.size > 0 && (
          <button
            type="button"
            onClick={handleDebugRunClick}
            disabled={runDisabled || isRunActive}
            title={`Debug run (${breakpoints.size} breakpoint${breakpoints.size > 1 ? 's' : ''})`}
            style={{
              padding: '6px 14px',
              fontSize: 13,
              fontWeight: 600,
              background: '#d97706',
              color: '#ffffff',
              border: 'none',
              borderRadius: 6,
              cursor: (runDisabled || isRunActive) ? 'not-allowed' : 'pointer',
              opacity: (runDisabled || isRunActive) ? 0.5 : 1,
              fontFamily: 'inherit',
              flexShrink: 0,
            }}
            data-testid="debug-run-button"
          >
            Debug ({breakpoints.size})
          </button>
        )}

        <div style={{ position: 'relative' }} ref={menuRef}>
          <IconButton
            onClick={() => setMenuOpen((x) => !x)}
            aria-label="More actions"
            data-testid="overflow-menu-btn"
          >
            ⋯
          </IconButton>
          {menuOpen ? (
            <div style={{ ...popoverStyle, right: 0, minWidth: 200 }} role="menu">
              <button style={menuBtnStyle} role="menuitem" onClick={handleDuplicate}>
                Duplicate
              </button>
              <button
                style={menuBtnStyle}
                role="menuitem"
                onClick={handleFreezeRun}
                data-testid="freeze-run-btn"
                title="Create a sibling pipeline where each scatter arm becomes a hardcoded, deterministic CropNode"
              >
                Freeze run…
              </button>
              <button
                style={menuBtnStyle}
                role="menuitem"
                onClick={handleCopyMermaid}
                data-testid="copy-mermaid-btn"
              >
                Copy Mermaid
              </button>
              <button
                style={menuBtnStyle}
                role="menuitem"
                onClick={handleViewVersions}
                data-testid="view-versions-btn"
              >
                View changes since publish
              </button>
              <button
                style={menuBtnStyle}
                role="menuitem"
                onClick={() => {
                  setMenuOpen(false);
                  revert();
                }}
                disabled={typeof definition.publishedVersion !== 'number'}
              >
                Revert to published
              </button>
              <div style={{ borderTop: '1px solid var(--color-border-subtle, #f1f5f9)', margin: '4px 0' }} />
              <button
                style={menuBtnStyle}
                role="menuitem"
                onClick={() => {
                  setMenuOpen(false);
                  toggleShowTags();
                }}
                data-testid="toggle-tags-row"
              >
                {showTags ? 'Hide tags' : 'Show tags'}
              </button>
              <button
                style={menuBtnStyle}
                role="menuitem"
                onClick={() => {
                  setMenuOpen(false);
                  setSidebarTab('runs');
                }}
              >
                View run history
              </button>
              <button
                style={{ ...menuBtnStyle, color: 'var(--color-danger-fg, #dc2626)' }}
                role="menuitem"
                onClick={() => {
                  setMenuOpen(false);
                  setClearRunsConfirmOpen(true);
                }}
              >
                Clear run history
              </button>
              {import.meta.env.DEV ? (
                <>
                  <div style={{ borderTop: '1px solid var(--color-border-subtle, #f1f5f9)', margin: '4px 0' }} />
                  <button
                    style={menuBtnStyle}
                    role="menuitem"
                    data-testid="sim-panel-open"
                    title="Dev-only event simulator"
                    onClick={() => {
                      setMenuOpen(false);
                      setSimPanelOpen(true);
                    }}
                  >
                    🧪 Event simulator…
                  </button>
                </>
              ) : null}
              <div style={{ borderTop: '1px solid var(--color-border-subtle, #f1f5f9)', margin: '4px 0' }} />
              <button
                style={{ ...menuBtnStyle, color: 'var(--color-danger-fg, #dc2626)' }}
                role="menuitem"
                onClick={() => {
                  setMenuOpen(false);
                  setDeleteConfirmOpen(true);
                }}
              >
                Delete
              </button>
            </div>
          ) : null}
        </div>
      </div>

      {/* ── Tags row (compact metadata strip) — hidden by default ── */}
      {showTags ? (
        <div
          data-testid="tags-row"
          style={{
            display: 'flex',
            alignItems: 'center',
            gap: 8,
            padding: '6px 16px',
            borderBottom: '1px solid var(--color-border, #e2e8f0)',
            background: 'var(--color-surface-inset, #fafbfc)',
            minHeight: 34,
            flexShrink: 0,
            position: 'sticky',
            top: 44,
            zIndex: 4,
          }}
        >
          <span style={{ fontSize: 11, color: 'var(--color-text-tertiary, #94a3b8)', fontWeight: 600 }}>TAGS</span>
          <TagEditor
            value={definition.tags ?? []}
            onChange={setTags}
            placeholder="add tag…"
          />
        </div>
      ) : null}

      {/* ── Workspace (palette + canvas + right sidebar) ────────── */}
      <div style={workspaceStyle}>
        <PaletteRail
          disabledTypes={disabledTypes}
          contextTypes={definition?.nodes.map((n) => n.type) ?? []}
          serverKinds={serverKinds}
          // A pipeline with no steps is the one case where the palette is the
          // only useful thing on screen. `definition` is null while loading,
          // which is not the same as empty, so the check is explicit.
          isEmptyPipeline={definition ? definition.nodes.length === 0 : false}
        />
        <div style={canvasAreaStyle}>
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
          style={{ ...sidebarStyle, width: sidebarTab === 'debug' ? 560 : sidebarWidth }}
          data-testid="right-sidebar"
        >
          {!(selectedNodeId !== null && sidebarTab === 'config') && (
            <div style={sidebarTabsRowStyle}>
              <button
                type="button"
                style={sidebarTabStyle(sidebarTab === 'config')}
                onClick={() => setSidebarTab('config')}
                data-testid="sidebar-tab-config"
              >
                Config
              </button>
              <button
                type="button"
                style={sidebarTabStyle(sidebarTab === 'runs')}
                onClick={() => setSidebarTab('runs')}
                data-testid="sidebar-tab-runs"
              >
                Runs
              </button>
              {pausedBreakpoint && (
                <button
                  type="button"
                  style={{
                    ...sidebarTabStyle(sidebarTab === 'debug'),
                    color: sidebarTab === 'debug' ? '#d97706' : '#d97706',
                    borderBottom:
                      sidebarTab === 'debug'
                        ? '2px solid #d97706'
                        : '2px solid transparent',
                  }}
                  onClick={() => setSidebarTab('debug')}
                  data-testid="sidebar-tab-debug"
                >
                  Debug
                </button>
              )}
            </div>
          )}
          <div style={sidebarBodyStyle}>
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
                  style={{
                    display: 'flex',
                    flexDirection: 'column',
                    flex: 1,
                    minHeight: 0,
                    fontFamily: 'inherit',
                  }}
                >
                  {/* Header */}
                  <div
                    style={{
                      padding: '10px 12px',
                      background: 'rgba(217, 119, 6, 0.12)',
                      borderBottom: `1px solid ${colors.border}`,
                      display: 'flex',
                      flexDirection: 'column',
                      gap: 2,
                      flexShrink: 0,
                    }}
                  >
                    <span style={{ fontSize: 11, fontWeight: 700, color: '#d97706', letterSpacing: '0.04em', textTransform: 'uppercase' }}>
                      Paused at
                    </span>
                    <span style={{ fontSize: 13, fontWeight: 600, color: colors.textPrimary }}>
                      {lookupStepName(definition, pausedBreakpoint.stepId)}
                    </span>
                    <span style={{ fontSize: 10, color: colors.textTertiary, fontFamily: '"JetBrains Mono", monospace' }}>
                      {pausedBreakpoint.stepId.slice(0, 8)}
                    </span>
                  </div>

                  {/* Action stack — full-width, vertical */}
                  <div
                    style={{
                      display: 'flex',
                      flexDirection: 'column',
                      gap: 6,
                      padding: '10px 12px',
                      borderBottom: `1px solid ${colors.border}`,
                      flexShrink: 0,
                    }}
                  >
                    {canApplyAndContinue && (
                      <button
                        type="button"
                        onClick={handleApplyAndContinue}
                        disabled={applyingPatch}
                        data-testid="breakpoint-apply-continue-btn"
                        style={{
                          width: '100%',
                          padding: '8px 12px',
                          fontSize: 12,
                          fontWeight: 600,
                          background: '#a6e3a1',
                          color: '#1e1e2e',
                          border: 'none',
                          borderRadius: 4,
                          cursor: applyingPatch ? 'wait' : 'pointer',
                          opacity: applyingPatch ? 0.7 : 1,
                          fontFamily: 'inherit',
                        }}
                      >
                        {applyingPatch ? 'Applying…' : 'Apply & Continue'}
                      </button>
                    )}
                    <button
                      type="button"
                      onClick={handleBreakpointContinue}
                      disabled={applyingPatch}
                      data-testid="breakpoint-continue-btn"
                      style={{
                        width: '100%',
                        padding: '8px 12px',
                        fontSize: 12,
                        fontWeight: 600,
                        background: '#d97706',
                        color: '#ffffff',
                        border: 'none',
                        borderRadius: 4,
                        cursor: applyingPatch ? 'not-allowed' : 'pointer',
                        opacity: applyingPatch ? 0.6 : 1,
                        fontFamily: 'inherit',
                      }}
                    >
                      Continue
                    </button>
                    <button
                      type="button"
                      onClick={handleBreakpointStepOver}
                      disabled={applyingPatch}
                      data-testid="breakpoint-step-over-btn"
                      style={{
                        width: '100%',
                        padding: '8px 12px',
                        fontSize: 12,
                        fontWeight: 600,
                        background: 'transparent',
                        color: '#d97706',
                        border: `1px solid #d97706`,
                        borderRadius: 4,
                        cursor: applyingPatch ? 'not-allowed' : 'pointer',
                        opacity: applyingPatch ? 0.6 : 1,
                        fontFamily: 'inherit',
                      }}
                    >
                      Step Over
                    </button>
                    <button
                      type="button"
                      onClick={handleBreakpointResumeAll}
                      disabled={applyingPatch}
                      data-testid="breakpoint-resume-all-btn"
                      style={{
                        width: '100%',
                        padding: '8px 12px',
                        fontSize: 12,
                        fontWeight: 600,
                        background: 'transparent',
                        color: '#d97706',
                        border: `1px solid #d97706`,
                        borderRadius: 4,
                        cursor: applyingPatch ? 'not-allowed' : 'pointer',
                        opacity: applyingPatch ? 0.6 : 1,
                        fontFamily: 'inherit',
                      }}
                    >
                      Resume All
                    </button>
                  </div>

                  {/* ContextInspector — full width, scrollable */}
                  <div
                    style={{
                      flex: 1,
                      minHeight: 0,
                      overflow: 'hidden',
                      borderBottom: `1px solid ${colors.border}`,
                      background: colors.surfaceInset,
                    }}
                  >
                    {pausedRun ? (
                      <ContextInspector
                        run={pausedRun}
                        activeStepId={pausedBreakpoint.stepId}
                        editable
                        onEditBufferChange={handleContextEditBufferChange}
                        resetEditBufferKey={resetEditBufferKey}
                      />
                    ) : (
                      <div style={{ padding: 12, fontSize: 12, color: colors.textTertiary }}>
                        Loading run…
                      </div>
                    )}
                  </div>

                  {/* Patch history — collapsed by default */}
                  <details
                    data-testid="breakpoint-patch-history"
                    style={{
                      flexShrink: 0,
                      borderTop: `1px solid ${colors.border}`,
                      background: colors.surface,
                    }}
                  >
                    <summary
                      style={{
                        cursor: 'pointer',
                        padding: '8px 12px',
                        fontSize: 10,
                        fontWeight: 700,
                        color: colors.textPrimary,
                        letterSpacing: '0.04em',
                        textTransform: 'uppercase',
                        listStyle: 'revert',
                      }}
                    >
                      Patch history ({stepPatches.length})
                    </summary>
                    <div style={{ padding: '8px 12px', maxHeight: 220, overflow: 'auto' }}>
                      {stepPatches.length === 0 ? (
                        <div
                          style={{ fontSize: 11, color: colors.textTertiary, fontStyle: 'italic' }}
                          data-testid="breakpoint-patch-history-empty"
                        >
                          No patches applied yet.
                        </div>
                      ) : (
                        <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
                          {stepPatches.map((p) => {
                            const reverted = !!p.revertedAt;
                            return (
                              <div
                                key={p.patchId}
                                data-testid={`breakpoint-patch-row-${p.patchId}`}
                                style={{
                                  border: `1px solid ${colors.border}`,
                                  borderRadius: 4,
                                  padding: '6px 8px',
                                  background: reverted ? 'rgba(108, 112, 134, 0.1)' : '#11111b',
                                  opacity: reverted ? 0.6 : 1,
                                  display: 'flex',
                                  flexDirection: 'column',
                                  gap: 4,
                                }}
                              >
                                <div
                                  style={{
                                    display: 'flex',
                                    alignItems: 'center',
                                    gap: 4,
                                    fontSize: 10,
                                    color: '#cdd6f4',
                                    flexWrap: 'wrap',
                                  }}
                                >
                                  <span style={{ fontFamily: '"JetBrains Mono", monospace' }}>
                                    {p.patchId.slice(0, 8)}
                                  </span>
                                  {p.unvalidated && (
                                    <span
                                      data-testid={`breakpoint-patch-unvalidated-${p.patchId}`}
                                      title="No validator was registered for this step's node type"
                                      style={{
                                        padding: '0 4px',
                                        fontSize: 9,
                                        fontWeight: 700,
                                        background: 'rgba(250, 179, 135, 0.15)',
                                        color: '#fab387',
                                        borderRadius: 2,
                                      }}
                                    >
                                      ⚠ Unvalidated
                                    </span>
                                  )}
                                  {reverted && (
                                    <span
                                      style={{
                                        padding: '0 4px',
                                        fontSize: 9,
                                        fontWeight: 700,
                                        background: 'rgba(108, 112, 134, 0.2)',
                                        color: '#9399b2',
                                        borderRadius: 2,
                                      }}
                                    >
                                      Reverted
                                    </span>
                                  )}
                                </div>
                                <div style={{ fontSize: 10, color: '#9399b2' }}>
                                  {p.appliedAt}
                                  {p.appliedBy && (
                                    <>
                                      {' · '}
                                      <span style={{ color: '#cdd6f4' }}>{p.appliedBy}</span>
                                    </>
                                  )}
                                </div>
                                {!reverted && (
                                  <button
                                    type="button"
                                    data-testid={`breakpoint-patch-revert-${p.patchId}`}
                                    onClick={() => handleRevertPatch(p.patchId)}
                                    disabled={!revertAllowed || revertingPatchId === p.patchId}
                                    title={
                                      revertAllowed
                                        ? 'Revert this patch'
                                        : 'Run has progressed past this breakpoint — revert no longer allowed'
                                    }
                                    style={{
                                      alignSelf: 'flex-start',
                                      padding: '2px 8px',
                                      fontSize: 10,
                                      fontWeight: 600,
                                      background: 'transparent',
                                      color: revertAllowed ? '#f38ba8' : '#45475a',
                                      border: `1px solid ${revertAllowed ? '#f38ba8' : '#313244'}`,
                                      borderRadius: 3,
                                      cursor:
                                        revertAllowed && revertingPatchId !== p.patchId
                                          ? 'pointer'
                                          : 'not-allowed',
                                      fontFamily: 'inherit',
                                    }}
                                  >
                                    {revertingPatchId === p.patchId ? 'Reverting…' : 'Revert'}
                                  </button>
                                )}
                              </div>
                            );
                          })}
                        </div>
                      )}
                    </div>
                  </details>
                </div>
              );
            })()}
          </div>
        </div>
      </div>

      {/* ── Breakpoint paused indicator (when sidebar is on a non-debug tab) ── */}
      {pausedBreakpoint && sidebarTab !== 'debug' && (
        <button
          type="button"
          data-testid="breakpoint-paused-pill"
          onClick={() => setSidebarTab('debug')}
          style={{
            position: 'fixed',
            top: 100,
            left: '50%',
            transform: 'translateX(-50%)',
            zIndex: 30,
            width: 'max-content',
            height: 30,
            padding: '0 14px',
            background: '#d97706',
            color: '#ffffff',
            border: 'none',
            borderRadius: 999,
            fontSize: 12,
            fontWeight: 600,
            cursor: 'pointer',
            boxShadow: '0 4px 12px rgba(217, 119, 6, 0.3)',
            fontFamily: 'inherit',
            display: 'inline-flex',
            alignItems: 'center',
            gap: 6,
          }}
        >
          <span aria-hidden="true">🟠</span>
          <span>
            Paused at {lookupStepName(definition, pausedBreakpoint.stepId)} — click to debug
          </span>
        </button>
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
        <div style={{ display: 'flex', flexDirection: 'column', gap: 16 }}>
          <p style={{ margin: 0, fontSize: 12, color: colors.textSecondary }}>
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
                style={{ display: 'flex', flexDirection: 'column', gap: 4, fontSize: 12 }}
              >
                <span style={{ fontWeight: 500, color: colors.textPrimary }}>{spec.key}</span>
                <textarea
                  data-autofocus={idx === 0 ? true : undefined}
                  rows={3}
                  style={{
                    resize: 'vertical',
                    padding: '6px 8px',
                    borderRadius: 6,
                    border: `1px solid ${colors.border}`,
                    fontSize: 12,
                    fontFamily: 'inherit',
                  }}
                  value={textVal}
                  onChange={(e) =>
                    setTriggerInputValues((prev) => ({ ...prev, [spec.key]: e.target.value }))
                  }
                />
              </label>
            );
          })}
        </div>
      </Modal>
    </div>
  );
}

