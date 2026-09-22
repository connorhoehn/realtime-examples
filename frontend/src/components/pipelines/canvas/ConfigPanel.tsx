// frontend/src/components/pipelines/canvas/ConfigPanel.tsx
//
// Right slide-over config panel per PIPELINES_PLAN.md §18.4.5 / §19.6.
//
// Opens when a node is selected; closes on Esc, click-outside, or the header
// close button. Body dispatches to per-type *Config components for the Config
// tab; the Runs tab lists runs touching the selected node, and the Docs tab
// renders the per-type guidance copy.
//
// Multi-selection path: if >1 node is selected (passed via `selectedIds`
// prop, typically fed by React Flow selection inside the canvas), the panel
// renders a compact bulk-action pane instead of a single-node config form.

import { useCallback, useContext, useEffect, useMemo, useRef, useState } from 'react';
import type { ReactElement } from 'react';
import { clsx, type ClassValue } from 'clsx';
import { twMerge } from 'tailwind-merge';
import { useNavigate } from 'react-router';
import type {
  NodeData,
  NodeType,
  PipelineNode,
  PipelineRun,
  RunStatus,
} from '../../../types/pipeline';
import { colors } from '../../../constants/styles';
import {
  Button,
  EmptyState,
  IconButton,
  Inline,
  InlinePanel,
  Stack,
  StatusPill,
  type StatusPillState,
} from '@connorhoehn/ui-components';
import { usePipelineEditor } from '../context/PipelineEditorContext';
import { PipelineRunsContext } from '../context/PipelineRunsContext';
import { formatDuration } from '../utils/formatTime';
import TriggerConfig from '../nodes/trigger/TriggerConfig';
import LLMConfig from '../nodes/llm/LLMConfig';
import AgentConfig from '../nodes/agent/AgentConfig';
import TransformConfig from '../nodes/transform/TransformConfig';
import ConditionConfig from '../nodes/condition/ConditionConfig';
import ActionConfig from '../nodes/action/ActionConfig';
import ForkConfig from '../nodes/fork/ForkConfig';
import JoinConfig from '../nodes/join/JoinConfig';
import ApprovalConfig from '../nodes/approval/ApprovalConfig';
import ServerStepConfig from '../nodes/server-step/ServerStepConfig';
import {
  VisionConfig,
  ScatterConfig,
  CropConfig,
  AdjustBwConfig,
  AdjustLayerConfig,
  SaveConfig,
  // Sharp transforms
  ResizeConfig,
  TransformGeoConfig,
  FormatConvertConfig,
  SharpenConfig,
  WatermarkConfig,
  // Generative AI
  GenerateConfig,
  VariationConfig,
  EditPromptConfig,
  UpscaleConfig,
  DimensionsConfig,
  // Chained vision
  VisionClassifyConfig,
  VisionDescribeConfig,
  VisionTagConfig,
  VisionExtractTextConfig,
  // Source
  ImageSourceConfig,
} from '@connorhoehn/ui-components/pipelines';
import { metaFor, isServerStepKind } from '../nodes/typeMeta';
import NodeSummary from './NodeSummary';
import docsContent from '../nodes/docsContent';
import { useStepKinds } from '../hooks/useStepKinds';
import { useAuthedImageUrl } from '../../../hooks/useAuthedAttachmentSrc';

function cn(...inputs: ClassValue[]) {
  return twMerge(clsx(inputs));
}

// ---------------------------------------------------------------------------
// Per-type icon + display name (matches NodePalette).
// ---------------------------------------------------------------------------


type Tab = 'config' | 'runs' | 'docs';

// ---------------------------------------------------------------------------
// Runs tab helpers — kept inline (and small) per the Phase 2 brief: don't
// over-refactor PipelineRunsPanel just to share these. The shared formatTime
// utilities cover duration formatting.
// ---------------------------------------------------------------------------

const RUNS_TAB_LIMIT = 20;

function relativeTime(iso: string): string {
  const d = Date.now() - new Date(iso).getTime();
  if (Number.isNaN(d)) return '—';
  if (d < 60_000) return 'just now';
  if (d < 3_600_000) return `${Math.floor(d / 60_000)}m ago`;
  if (d < 86_400_000) return `${Math.floor(d / 3_600_000)}h ago`;
  if (d < 259_200_000) return `${Math.floor(d / 86_400_000)}d ago`;
  return new Date(iso).toLocaleDateString();
}

/** Maps a run status onto <StatusPill>'s fixed state vocabulary + label. */
function statusBadge(s: RunStatus): { state: StatusPillState; label: string } {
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
      return { state: 'neutral', label: 'Pending' };
    case 'awaiting_approval':
      return { state: 'warning', label: 'Awaiting' };
    case 'paused_at_breakpoint':
      return { state: 'warning', label: 'Paused' };
    case 'stuck':
      return { state: 'warning', label: 'Stuck' };
    default:
      return { state: 'neutral', label: s };
  }
}

/**
 * Filter the global runs map to runs that actually touched `nodeId` and
 * belong to `pipelineId`. We include a run if either:
 *   - `run.steps[nodeId]` exists (the executor reached this node), OR
 *   - `run.error?.nodeId === nodeId` (the run failed before steps were
 *     recorded, but the failure is attributed to this node).
 * Sorted newest-first by `startedAt`; capped at `RUNS_TAB_LIMIT` to keep
 * the panel light.
 */
function selectRunsForNode(
  runs: Record<string, PipelineRun>,
  pipelineId: string | undefined,
  nodeId: string,
): PipelineRun[] {
  if (!pipelineId) return [];
  const matched: PipelineRun[] = [];
  for (const run of Object.values(runs)) {
    if (run.pipelineId !== pipelineId) continue;
    const touched =
      Object.prototype.hasOwnProperty.call(run.steps, nodeId) ||
      run.error?.nodeId === nodeId;
    if (touched) matched.push(run);
  }
  matched.sort((a, b) => b.startedAt.localeCompare(a.startedAt));
  return matched.slice(0, RUNS_TAB_LIMIT);
}

export interface ConfigPanelProps {
  /**
   * React Flow's current selected node IDs. If omitted or of length ≤ 1 the
   * panel falls back to `selectedNodeId` from the editor context.
   */
  selectedIds?: string[];
}

// ---------------------------------------------------------------------------
// Sidebar tab row — equal-width Config/Runs/Docs tabs filling the panel's
// full width. Not a match for the shared <Tabs> component: Tabs' items size
// to their content inside an `inline-flex` row, and it has no per-item
// className hook to force a `flex-1` fill — PipelineEditorPage's own
// Config/Runs/Debug sidebar tabs hit the same wall and hand-roll this same
// recipe for the same reason.
// ---------------------------------------------------------------------------

const TAB_BASE =
  'flex-1 border-none border-b-2 bg-transparent font-[inherit] text-xs font-semibold cursor-pointer';

function tabClass(active: boolean): string {
  return cn(TAB_BASE, active ? 'border-primary text-text-primary' : 'border-transparent text-text-secondary');
}

// ---------------------------------------------------------------------------
// Dispatch to per-type Config. Each *Config expects `{ data, onChange }`.
// Typed as a loose component to tolerate sibling-agent stubs that may not
// yet declare the full props shape.
// ---------------------------------------------------------------------------

type AnyConfig = (props: {
  data: NodeData;
  onChange: (patch: Partial<NodeData>) => void;
}) => ReactElement;

const CONFIGS: Record<NodeType, AnyConfig> = {
  trigger: TriggerConfig as unknown as AnyConfig,
  llm: LLMConfig as unknown as AnyConfig,
  agent: AgentConfig as unknown as AnyConfig,
  transform: TransformConfig as unknown as AnyConfig,
  condition: ConditionConfig as unknown as AnyConfig,
  action: ActionConfig as unknown as AnyConfig,
  // MCP-tool palette entry rides the Action config — same node shape, just a
  // discoverability shortcut. Until ui-components ships a dedicated McpToolConfig
  // the Action panel covers its `actionType: mcp-tool` subtype.
  'mcp-tool': ActionConfig as unknown as AnyConfig,
  fork: ForkConfig as unknown as AnyConfig,
  join: JoinConfig as unknown as AnyConfig,
  approval: ApprovalConfig as unknown as AnyConfig,
  'image:vision-analyze': VisionConfig as unknown as AnyConfig,
  scatter: ScatterConfig as unknown as AnyConfig,
  'image:crop': CropConfig as unknown as AnyConfig,
  'image:adjust-bw': AdjustBwConfig as unknown as AnyConfig,
  'image:adjust-layer': AdjustLayerConfig as unknown as AnyConfig,
  'image:save': SaveConfig as unknown as AnyConfig,
  // Sharp transforms
  'image:resize':         ResizeConfig as unknown as AnyConfig,
  'image:transform':      TransformGeoConfig as unknown as AnyConfig,
  'image:format-convert': FormatConvertConfig as unknown as AnyConfig,
  'image:sharpen':        SharpenConfig as unknown as AnyConfig,
  'image:watermark':      WatermarkConfig as unknown as AnyConfig,
  // Generative AI
  'image:generate':       GenerateConfig as unknown as AnyConfig,
  'image:variation':      VariationConfig as unknown as AnyConfig,
  'image:edit-prompt':    EditPromptConfig as unknown as AnyConfig,
  'image:upscale':        UpscaleConfig as unknown as AnyConfig,
  // Dimensions inspection
  'image:dimensions':     DimensionsConfig as unknown as AnyConfig,
  // Chained vision
  'image:vision-classify':     VisionClassifyConfig as unknown as AnyConfig,
  'image:vision-describe':     VisionDescribeConfig as unknown as AnyConfig,
  'image:vision-tag':          VisionTagConfig as unknown as AnyConfig,
  'image:vision-extract-text': VisionExtractTextConfig as unknown as AnyConfig,
  // Source
  'image-source': ImageSourceConfig as unknown as AnyConfig,
};


function renderConfig(
  node: PipelineNode,
  onChange: (patch: Partial<NodeData>) => void,
): ReactElement {
  const Config = (CONFIGS as Partial<Record<string, AnyConfig>>)[node.type]
    ?? (ServerStepConfig as unknown as AnyConfig);
  return <Config data={node.data} onChange={onChange} />;
}

// ---------------------------------------------------------------------------
// Component
// ---------------------------------------------------------------------------

export default function ConfigPanel({ selectedIds }: ConfigPanelProps) {
  // platform-api's GET /api/images/:id sits under the app's global
  // `requireAuth`, and a bare <img> sends no bearer — so every thumbnail here
  // is a 401 in any deployment that authenticates. It looks fine locally only
  // because dev runs SKIP_AUTH=true. ui-components states the contract it
  // cannot keep on its own: "the URL must work with a bare <img> tag", which
  // makes resolving it the host's job.
  const getImageUrl = useAuthedImageUrl();

  const {
    definition,
    selectedNodeId,
    setSelectedNodeId,
    updateNodeData,
    removeNode,
    duplicateNodes,
  } = usePipelineEditor();

  const [tab, setTab] = useState<Tab>('config');
  const panelRef = useRef<HTMLDivElement | null>(null);
  const tabsRef = useRef<HTMLDivElement | null>(null);

  // Effective selection: multi-select wins when passed; else single from ctx.
  const effectiveIds = useMemo(() => {
    if (selectedIds && selectedIds.length > 1) return selectedIds;
    if (selectedNodeId) return [selectedNodeId];
    return [];
  }, [selectedIds, selectedNodeId]);

  const isMulti = effectiveIds.length > 1;
  const open = effectiveIds.length > 0;

  const selectedNode = useMemo<PipelineNode | null>(() => {
    if (isMulti || effectiveIds.length === 0 || !definition) return null;
    return definition.nodes.find((n) => n.id === effectiveIds[0]) ?? null;
  }, [definition, effectiveIds, isMulti]);

  // The server's own entry for this kind: description, reads and emits, each
  // written from the handler or the executor. Never throws and never blocks —
  // the catalog is an annotation, and a panel that works beats an accurate
  // report about why it could not annotate itself.
  const { describe: describeKind } = useStepKinds();
  const kindInfo = selectedNode ? describeKind(selectedNode.type) : null;

  // PipelineRunsContext is read directly so the panel still mounts cleanly
  // when no provider is in scope (storybook / isolated tests). When the
  // provider is present, this gives the Runs tab access to the in-memory
  // run map produced by the WebSocket fold reducer.
  const runsCtx = useContext(PipelineRunsContext);
  const navigate = useNavigate();
  const pipelineId = definition?.id;
  const nodeRuns = useMemo<PipelineRun[]>(
    () =>
      selectedNode && runsCtx
        ? selectRunsForNode(runsCtx.runs, pipelineId, selectedNode.id)
        : [],
    [runsCtx, pipelineId, selectedNode],
  );

  const close = useCallback(() => {
    setSelectedNodeId(null);
  }, [setSelectedNodeId]);

  // Reset tab to 'config' when selection changes to a different node.
  useEffect(() => {
    setTab('config');
  }, [effectiveIds.join(',')]);

  // Escape to close.
  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.stopPropagation();
        close();
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [open, close]);

  // Click-outside to close (panel click = inside; anything else outside).
  useEffect(() => {
    if (!open) return;
    const onPointerDown = (e: MouseEvent) => {
      const el = panelRef.current;
      if (!el) return;
      if (e.target instanceof Node && el.contains(e.target)) return;
      // Let the canvas's own onPaneClick handle clearing selection — but if
      // the user clicks chrome outside the panel (top bar, palette, etc.)
      // we still close. The canvas will separately fire onPaneClick which
      // also calls setSelectedNodeId(null), so this is idempotent.
      if (!(e.target instanceof Element)) return;
      // Heuristic: don't close if the click lands inside a palette draggable.
      if (e.target.closest('[data-node-type]')) return;
      close();
    };
    // `mousedown` so we fire before the canvas's own click handling.
    window.addEventListener('mousedown', onPointerDown);
    return () => window.removeEventListener('mousedown', onPointerDown);
  }, [open, close]);

  // If nothing selected, render the collapsed frame (still in the DOM so the
  // CSS transition can animate).
  const meta = selectedNode ? metaFor(selectedNode.type) : null;

  const handleDelete = () => {
    if (isMulti) {
      for (const id of effectiveIds) removeNode(id);
    } else if (selectedNode) {
      removeNode(selectedNode.id);
    }
  };

  const handleDuplicate = () => {
    if (effectiveIds.length === 0) return;
    duplicateNodes(effectiveIds);
  };

  const onChange = (patch: Partial<NodeData>) => {
    if (!selectedNode) return;
    updateNodeData(selectedNode.id, patch);
  };

  return (
    // InlinePanel doesn't forward a `ref` (unlike Stack/Button/IconButton in
    // this version), so an unstyled flex passthrough wrapper carries the
    // click-outside listener's target — InlinePanel itself still owns all
    // the visual chrome. The host sidebar (PipelineEditorPage) already draws
    // its own border-l/bg-surface around this slot, hence `border-l-0` (same
    // reasoning as PipelineRunsPanel's InlinePanel usage).
    <div ref={panelRef} className="flex min-h-0 flex-1 flex-col" data-testid="config-panel">
      <InlinePanel className="border-l-0">
        {isMulti ? (
          // ---------------------------------------------------------------
          // Multi-select pane
          // ---------------------------------------------------------------
          <>
            <Inline as="div" align="center" gap="sm" className="h-11 shrink-0 border-b border-border pl-3.5 pr-3">
              <span className="text-base" aria-hidden>⧉</span>
              <div className="flex-1 text-[13px] font-semibold text-text-primary">
                {effectiveIds.length} nodes selected
              </div>
              <IconButton aria-label="Close" variant="ghost" size="sm" onClick={close}>
                ×
              </IconButton>
            </Inline>
            <Stack gap="md" className="flex-1 overflow-y-auto p-4">
              <div className="text-xs leading-[1.5] text-text-secondary">
                Bulk actions apply to every selected node. Individual node
                configuration is only shown for single selections.
              </div>
              <Inline gap="sm">
                <Button variant="danger" size="sm" onClick={handleDelete}>
                  Delete all
                </Button>
                <Button variant="secondary" size="sm" onClick={handleDuplicate}>
                  Duplicate all
                </Button>
              </Inline>
            </Stack>
          </>
        ) : selectedNode && meta ? (
          // ---------------------------------------------------------------
          // Single-node pane
          // ---------------------------------------------------------------
          <>
            <Inline as="div" align="center" gap="sm" className="h-11 shrink-0 border-b border-border pl-3.5 pr-3">
              <span className="text-lg leading-none" aria-hidden>{meta.icon}</span>
              <div className="flex-1 text-[13px] font-semibold text-text-primary">
                {meta.name}
              </div>
              <IconButton aria-label="Close" variant="ghost" size="sm" onClick={close}>
                ×
              </IconButton>
            </Inline>
            <div
              ref={tabsRef}
              role="tablist"
              aria-label="Node configuration tabs"
              className="flex h-9 shrink-0 border-b border-border"
              onKeyDown={(e) => {
                // Roving tabindex: ←/→ move focus between tabs, Home/End jump
                // to first/last, space/enter activate the focused tab.
                const order: Tab[] = ['config', 'runs', 'docs'];
                const idx = order.indexOf(tab);
                let next: Tab | null = null;
                if (e.key === 'ArrowRight') next = order[(idx + 1) % order.length];
                else if (e.key === 'ArrowLeft') next = order[(idx - 1 + order.length) % order.length];
                else if (e.key === 'Home') next = order[0];
                else if (e.key === 'End') next = order[order.length - 1];
                if (next) {
                  e.preventDefault();
                  setTab(next);
                  const btn = tabsRef.current?.querySelector<HTMLButtonElement>(
                    `[data-tab="${next}"]`,
                  );
                  btn?.focus();
                }
              }}
            >
              {(['config', 'runs', 'docs'] as Tab[]).map((key) => {
                const active = tab === key;
                const label = key === 'config' ? 'Config' : key === 'runs' ? 'Runs' : 'Docs';
                return (
                  <button
                    key={key}
                    type="button"
                    role="tab"
                    aria-selected={active}
                    tabIndex={active ? 0 : -1}
                    data-tab={key}
                    className={tabClass(active)}
                    onClick={() => setTab(key)}
                  >
                    {label}
                  </button>
                );
              })}
            </div>
            <div className="flex-1 overflow-y-auto">
              {tab === 'config' && (
                <>
                  <NodeSummary
                    nodeType={selectedNode.type}
                    docs={meta.docs}
                    isServerStep={isServerStepKind(selectedNode.type)}
                  />
                  {renderConfig(selectedNode, onChange)}
                </>
              )}
              {tab === 'runs' && (
                <div data-testid="config-panel-runs-tab">
                  {nodeRuns.length === 0 ? (
                    <EmptyState
                      size="sm"
                      title="No runs yet"
                      description={
                        definition?.status === 'published'
                          ? 'Click ▶ Run in the toolbar to see results here.'
                          : 'Publish this pipeline first, then run it to see results here.'
                      }
                    />
                  ) : (
                    <ul className="m-0 list-none p-0">
                      {nodeRuns.map((run) => {
                        const badge = statusBadge(run.status);
                        const step = run.steps[selectedNode.id];
                        // For vision-analyze nodes, pull the input
                        // imageId off the step's vision slot OR its
                        // output payload (one or the other is set
                        // depending on whether the run is live or
                        // historical). Drives the row's thumbnail.
                        const visionImageId = (() => {
                          if (selectedNode.type !== 'image:vision-analyze') return null;
                          if (step?.vision?.imageId) return step.vision.imageId;
                          const out = step?.output as { imageId?: unknown } | undefined;
                          return typeof out?.imageId === 'string' ? out.imageId : null;
                        })();
                        const handleNavigateToRun = () => {
                          if (!pipelineId) return;
                          navigate(`/pipelines/${pipelineId}/runs/${run.id}`);
                        };
                        return (
                          <li
                            key={run.id}
                            data-testid={`config-panel-run-row-${run.id}`}
                            role="button"
                            tabIndex={0}
                            aria-label={`View run ${run.id.slice(0, 8)}, status ${badge.label}`}
                            onClick={handleNavigateToRun}
                            onKeyDown={(e) => {
                              if (e.key === 'Enter') {
                                handleNavigateToRun();
                              } else if (e.key === ' ') {
                                e.preventDefault();
                                handleNavigateToRun();
                              }
                            }}
                            className="flex cursor-pointer items-start gap-2.5 border-b border-border px-4 py-2.5 transition-colors hover:bg-surface-hover"
                          >
                            {visionImageId && (
                              // eslint-disable-next-line jsx-a11y/alt-text
                              <img
                                src={getImageUrl(visionImageId)}
                                alt={`Run ${run.id.slice(0, 8)} input`}
                                className="h-10 w-10 shrink-0 rounded border border-border object-cover"
                              />
                            )}
                            <div className="min-w-0 flex-1">
                              <Inline align="center" gap="sm">
                                <StatusPill
                                  state={badge.state}
                                  label={badge.label}
                                  size="sm"
                                  aria-label={`Status: ${badge.label}`}
                                />
                                <span className="font-mono text-xs text-text-secondary">
                                  {run.id.slice(0, 8)}
                                </span>
                                <span className="ml-auto text-[11px] text-text-tertiary">
                                  {relativeTime(run.startedAt)}
                                </span>
                              </Inline>
                              <Inline align="center" gap="sm" className="mt-1 text-[11px] text-text-tertiary">
                                <span>{formatDuration(step?.durationMs ?? run.durationMs)}</span>
                                {step?.status && step.status !== run.status && (
                                  <span className="ml-auto">node: {step.status}</span>
                                )}
                              </Inline>
                            </div>
                          </li>
                        );
                      })}
                    </ul>
                  )}
                </div>
              )}
              {tab === 'docs' && (
                <div
                  className="pipeline-docs-pane p-4 text-[13px] leading-[1.4] text-text-primary"
                >
                  {/* Scoped prose styles — we use inline <style> instead of CSS
                      modules to keep this file self-contained (see §19.5).
                      Stays a raw stylesheet rather than composites: it targets
                      <h4>/<p>/<ul>/<li>/<code> rendered by docsContent.tsx (74
                      call sites), which is out of scope for this migration. */}
                  <style>{`
                    .pipeline-docs-pane h4 {
                      font-size: 14px;
                      font-weight: 600;
                      color: ${colors.textPrimary};
                      margin: 16px 0 8px;
                      padding-bottom: 4px;
                      border-bottom: 1px solid ${colors.border};
                    }
                    .pipeline-docs-pane h4:first-child {
                      margin-top: 0;
                    }
                    .pipeline-docs-pane p {
                      margin: 0 0 8px;
                    }
                    .pipeline-docs-pane ul {
                      margin: 0 0 8px;
                      padding-left: 18px;
                    }
                    .pipeline-docs-pane li {
                      margin-bottom: 4px;
                    }
                    .pipeline-docs-pane code {
                      font-size: 12px;
                      color: ${colors.textSecondary};
                      font-family: ui-monospace, SFMono-Regular, Menlo, monospace;
                    }
                  `}</style>
                  {/* The contract, from the server's own step-kind catalog.
                      Every one of those entries is written from the handler or
                      the executor, so it is the source that cannot drift from
                      what actually runs — unlike the prose below it, which
                      accumulated thirteen wrong claims about context paths and
                      defaults before this audit. Shown first for that reason,
                      and shown even when there is no prose at all: a kind with
                      no entry here used to render "No docs available". */}
                  {kindInfo ? (
                    <div data-testid="docs-contract">
                      {/* The prose below opens with its own "What it does", so
                          the catalog's one-liner would be the same sentence
                          twice. It leads only when there is no prose at all. */}
                      {docsContent[selectedNode.type] ? null : (
                        <>
                          <h4>What it does</h4>
                          <p>{kindInfo.description}</p>
                        </>
                      )}
                      {kindInfo.reads ? (
                        <>
                          <h4>Reads</h4>
                          <p>{kindInfo.reads}</p>
                        </>
                      ) : null}
                      {kindInfo.emits ? (
                        <>
                          <h4>Emits</h4>
                          <p>{kindInfo.emits}</p>
                        </>
                      ) : null}
                    </div>
                  ) : null}
                  {docsContent[selectedNode.type] ??
                    (kindInfo ? null : (
                      <p className="text-text-secondary">
                        No docs available for this node type.
                      </p>
                    ))}
                </div>
              )}
            </div>
            <Inline as="div" justify="between" align="center" gap="sm" className="h-10 shrink-0 border-t border-border px-3">
              <Button variant="danger" size="sm" onClick={handleDelete}>
                <Inline as="span" gap="xs">
                  <span aria-hidden>🗑</span>
                  <span>Delete node</span>
                </Inline>
              </Button>
              <Button variant="secondary" size="sm" onClick={handleDuplicate}>
                <Inline as="span" gap="xs">
                  <span aria-hidden>⧉</span>
                  <span>Duplicate</span>
                </Inline>
              </Button>
            </Inline>
          </>
        ) : null}
      </InlinePanel>
    </div>
  );
}
