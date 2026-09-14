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
import type { CSSProperties, ReactElement } from 'react';
import { useNavigate } from 'react-router';
import type {
  NodeData,
  NodeType,
  PipelineNode,
  PipelineRun,
  RunStatus,
} from '../../../types/pipeline';
import { chipStyle, colors } from '../../../constants/styles';
import { usePrefersReducedMotion } from '@connorhoehn/ui-components/hooks';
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
import docsContent from '../nodes/docsContent';
import { useAuthedImageUrl } from '../../../hooks/useAuthedAttachmentSrc';

// ---------------------------------------------------------------------------
// Per-type icon + display name (matches NodePalette).
// ---------------------------------------------------------------------------

const TYPE_META: Record<NodeType, { icon: string; name: string; docs: string }> = {
  trigger: {
    icon: '⚡',
    name: 'Trigger',
    docs: 'The entry point of the pipeline. Configure how the pipeline is started — manually, on a document event, on a schedule, or via webhook.',
  },
  llm: {
    icon: '🧠',
    name: 'LLM',
    docs: 'Calls an LLM model with a system + user prompt. Supports variable substitution from pipeline context (e.g. {{context.document.body}}).',
  },
  agent: {
    icon: '🤖',
    name: 'Agent',
    docs: 'Runs a real Claude agent loop — multiple turns with tool use — instead of a single completion. Tools are DEFAULT-DENY: with an empty allowlist the agent gets no tools at all and the step is just an expensive LLM call. Bounded by maxTurns and timeoutMs; a breach fails the step rather than hanging.',
  },
  transform: {
    icon: '🔧',
    name: 'Transform',
    docs: 'Reshape or extract data from pipeline context using JSONPath, template strings, or sandboxed JavaScript.',
  },
  condition: {
    icon: '🔀',
    name: 'Condition',
    docs: 'Branch the pipeline on a boolean expression. The `true` output runs on match, the `false` output otherwise.',
  },
  action: {
    icon: '🎯',
    name: 'Action',
    docs: 'Produce a side effect — update a document, post a comment, notify a user, hit a webhook, or invoke an MCP tool.',
  },
  'mcp-tool': {
    icon: '🛠',
    name: 'MCP Tool',
    docs: 'Invoke a registered MCP (Model Context Protocol) tool by name. Same execution path as an Action with actionType: mcp-tool; surfaced as a palette shortcut.',
  },
  fork: {
    icon: '🍴',
    name: 'Fork',
    docs: 'Split execution into N parallel branches. Use with a Join to wait for all branches to complete.',
  },
  join: {
    icon: '🔗',
    name: 'Join',
    docs: 'Wait for multiple parallel branches to complete and merge their outputs. Supports all / any / n-of-m modes.',
  },
  approval: {
    icon: '✅',
    name: 'Approval',
    docs: 'Pause the pipeline and wait for a human to approve or reject. Supports n-of-m approvers and timeout fallbacks.',
  },
  'image:vision-analyze': {
    icon: '📷',
    name: 'Vision',
    docs: 'Analyze an image with a multimodal LLM. Pulls bytes from the pipeline-images blob store by jsonpath, calls the Anthropic Messages API, and emits the structured result.',
  },
  scatter: {
    icon: '⑂',
    name: 'Scatter',
    docs: 'Fan out execution over an array in context, spawning one concurrent arm per item. Per-arm step records are keyed as <nodeId>:1, <nodeId>:2, etc. Use after a Vision extract step to process each detected region.',
  },
  'image:crop': {
    icon: '✂',
    name: 'Crop',
    docs: 'Crop a rectangular region from a source image using a bounding-box from context. Typically wired after a Scatter node. Optionally persists the cropped image to the blob store.',
  },
  'image:adjust-bw': {
    icon: '◐',
    name: 'Adjust B/W',
    docs: 'Convert a source image to black and white using a configurable greyscale algorithm (luminosity, average, or desaturate) with an optional contrast multiplier.',
  },
  'image:adjust-layer': {
    icon: '𝍩',
    name: 'Adjust Layers',
    docs: 'Apply a composable stack of colour and filter adjustments: brightness, contrast, saturation, hue rotation, and Gaussian blur. Operations are applied top-to-bottom in the configured order.',
  },
  'image:save': {
    icon: '⬇',
    name: 'Save Image',
    docs: 'Write a produced image to a named file in the artifact store. The filename template supports {{scatter.item.label}}, {{scatter.index}}, and {{scatter.parentImageId}} substitutions.',
  },
  // Sharp transforms
  'image:resize': {
    icon: '⤢',
    name: 'Resize',
    docs: 'Resize an image to target width and height using sharp. Configurable fit mode (cover / contain / fill / inside / outside), with optional background fill and without-enlargement guard.',
  },
  'image:transform': {
    icon: '↻',
    name: 'Transform',
    docs: 'Apply a chain of geometric operations to an image: rotate by any angle, flip top-to-bottom, or flop left-to-right. Operations are applied in order.',
  },
  'image:format-convert': {
    icon: '⇌',
    name: 'Format Convert',
    docs: 'Convert an image to JPEG, PNG, WebP, or AVIF. Configurable quality (1–100), lossless mode (WebP/AVIF), and EXIF stripping.',
  },
  'image:sharpen': {
    icon: '◈',
    name: 'Sharpen',
    docs: 'Apply unsharp-mask sharpening via sharp. Sigma controls the Gaussian mask width; m1/m2 tune flat vs. jagged area levels. All params are optional — defaults produce a gentle pass.',
  },
  'image:watermark': {
    icon: '⊕',
    name: 'Watermark',
    docs: 'Composite an overlay image onto a source image using gravity-based placement. Configurable opacity and pixel offset from the gravity anchor.',
  },
  // Generative AI
  'image:generate': {
    icon: '✦',
    name: 'Generate',
    docs: 'Generate an image from a text prompt using Amazon Bedrock Titan Image Generator. When numImages > 1 the step fans out with one arm per image.',
  },
  'image:variation': {
    icon: '⊞',
    name: 'Variation',
    docs: 'Generate N variations of a source image using Amazon Nova Canvas. Always fans out — each variation is a separate arm downstream. Similarity controls how close to the original the variations are.',
  },
  'image:edit-prompt': {
    icon: '✎',
    name: 'Edit Prompt',
    docs: 'Inpaint or outpaint a region of a source image using Amazon Nova Canvas. White pixels in the mask = edit region, black = preserve. Omit the mask for outpainting.',
  },
  'image:upscale': {
    icon: '⤢',
    name: 'Upscale',
    docs: 'Produce a higher-resolution image from a source image, optionally guided by a text prompt. Image in, image out. maxEdge bounds the longest edge of the output.',
  },
  // Dimensions inspection
  'image:dimensions': {
    icon: '⛶',
    name: 'Dimensions',
    docs: 'Inspect a source image and emit its dimensions (width / height / aspect) as structured data. Outputs data, not an image. maxEdge hints how the image is bounded.',
  },
  // Chained vision
  'image:vision-classify': {
    icon: '🏷',
    name: 'Vision Classify',
    docs: 'Classify an image into one of a provided label set using a multimodal LLM (default: Haiku). Returns { label, confidence } in output.extracted.',
  },
  'image:vision-describe': {
    icon: '💬',
    name: 'Vision Describe',
    docs: 'Generate a natural-language caption of an image using a multimodal LLM (default: Haiku). Returns { caption } in output.extracted.',
  },
  'image:vision-tag': {
    icon: '🔖',
    name: 'Vision Tag',
    docs: 'Extract a ranked tag set from an image using a multimodal LLM (default: Haiku). Optionally constrained to a candidate vocabulary. Returns { tags: string[] } in output.extracted.',
  },
  'image:vision-extract-text': {
    icon: '📝',
    name: 'Vision Extract Text',
    docs: 'Extract text from an image (OCR) using a multimodal LLM (default: Sonnet for accuracy). Returns { text, lines } in output.extracted.',
  },
  // Source
  'image-source': {
    icon: '🖼',
    name: 'Image Source',
    docs: 'Inject an existing image from the blob store into the pipeline context by its imageId. Acts as a source node — no input handle.',
  },
};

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

function statusBadge(s: RunStatus): { style: CSSProperties; label: string } {
  switch (s) {
    case 'completed':
      return { style: chipStyle('success'), label: 'Completed' };
    case 'rejected':
      return { style: chipStyle('danger'), label: 'Rejected' };
    case 'failed':
      return { style: chipStyle('danger'), label: 'Failed' };
    case 'cancelled':
      return { style: chipStyle('neutral'), label: 'Cancelled' };
    case 'running':
      return { style: chipStyle('info'), label: 'Running' };
    case 'pending':
      return { style: chipStyle('neutral'), label: 'Pending' };
    case 'awaiting_approval':
      return { style: chipStyle('warning'), label: 'Awaiting' };
    case 'paused_at_breakpoint':
      return { style: chipStyle('warning'), label: 'Paused' };
    case 'stuck':
      return { style: chipStyle('warning'), label: 'Stuck' };
    default:
      return { style: chipStyle('neutral'), label: s };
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
// Styles
// ---------------------------------------------------------------------------

const wrapStyle = (_open: boolean, _reduceMotion: boolean): CSSProperties => ({
  // When rendered inside the right sidebar, fill the parent flex container.
  // The absolute positioning is no longer needed — the sidebar owns the
  // width/height and border.
  display: 'flex',
  flexDirection: 'column',
  flex: 1,
  minHeight: 0,
  background: 'var(--color-surface, #ffffff)',
});

const headerStyle: CSSProperties = {
  height: 44,
  padding: '0 12px 0 14px',
  display: 'flex',
  alignItems: 'center',
  gap: 8,
  borderBottom: '1px solid var(--color-border, #e2e8f0)',
  flexShrink: 0,
};

const tabsRowStyle: CSSProperties = {
  height: 36,
  display: 'flex',
  borderBottom: '1px solid var(--color-border, #e2e8f0)',
  flexShrink: 0,
};

const tabStyle = (active: boolean): CSSProperties => ({
  flex: 1,
  border: 'none',
  background: 'transparent',
  fontSize: 12,
  fontWeight: 600,
  color: active ? '#0f172a' : '#64748b',
  borderBottom: active ? '2px solid #646cff' : '2px solid transparent',
  cursor: 'pointer',
  fontFamily: 'inherit',
});

const bodyStyle: CSSProperties = {
  flex: 1,
  overflowY: 'auto',
};

const footerStyle: CSSProperties = {
  height: 40,
  padding: '0 12px',
  display: 'flex',
  alignItems: 'center',
  justifyContent: 'space-between',
  gap: 8,
  borderTop: '1px solid var(--color-border, #e2e8f0)',
  flexShrink: 0,
};

const deleteBtnStyle: CSSProperties = {
  padding: '6px 10px',
  fontSize: 12,
  fontWeight: 600,
  background: 'transparent',
  color: 'var(--color-danger-fg, #dc2626)',
  border: '1px solid transparent',
  borderRadius: 6,
  cursor: 'pointer',
  fontFamily: 'inherit',
};

const duplicateBtnStyle: CSSProperties = {
  padding: '6px 10px',
  fontSize: 12,
  fontWeight: 600,
  background: 'var(--color-surface-hover, #f1f5f9)',
  color: 'var(--color-text-primary, #0f172a)',
  border: '1px solid var(--color-border, #e2e8f0)',
  borderRadius: 6,
  cursor: 'pointer',
  fontFamily: 'inherit',
};

const closeBtnStyle: CSSProperties = {
  width: 28,
  height: 28,
  padding: 0,
  background: 'transparent',
  border: 'none',
  color: 'var(--color-text-secondary, #64748b)',
  fontSize: 18,
  lineHeight: 1,
  cursor: 'pointer',
  borderRadius: 4,
  fontFamily: 'inherit',
};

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

// A kind neither table knows: platform-api's consumer-registered step kinds
// (`recording:resolve`, `transcription:transcribe`, `document:apply`) arrive
// in `node.type` and are not `NodeType`. Both lookups came back undefined and
// the panel blanked on selection. They get the server-step pane and a
// server-step header instead.
const SERVER_STEP_META = (kind: string) => ({
  icon: '⚙',
  name: kind,
  docs: 'A step the server registered with the executor. Its inputs and outputs are fixed; the name, retries and whether it may be skipped are configurable here.',
});

function metaFor(type: NodeType): { icon: string; name: string; docs: string } {
  return (TYPE_META as Partial<Record<string, { icon: string; name: string; docs: string }>>)[type]
    ?? SERVER_STEP_META(type);
}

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
  const reduceMotion = usePrefersReducedMotion();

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
    <div ref={panelRef} style={wrapStyle(open, reduceMotion)} data-testid="config-panel">
      {isMulti ? (
        // ---------------------------------------------------------------
        // Multi-select pane
        // ---------------------------------------------------------------
        <>
          <div style={headerStyle}>
            <span style={{ fontSize: 16 }} aria-hidden>⧉</span>
            <div style={{ flex: 1, fontSize: 13, fontWeight: 600, color: 'var(--color-text-primary, #0f172a)' }}>
              {effectiveIds.length} nodes selected
            </div>
            <button type="button" onClick={close} style={closeBtnStyle} aria-label="Close">
              ×
            </button>
          </div>
          <div style={{ ...bodyStyle, padding: 16, display: 'flex', flexDirection: 'column', gap: 12 }}>
            <div style={{ fontSize: 12, color: 'var(--color-text-secondary, #64748b)', lineHeight: 1.5 }}>
              Bulk actions apply to every selected node. Individual node
              configuration is only shown for single selections.
            </div>
            <div style={{ display: 'flex', gap: 8 }}>
              <button type="button" onClick={handleDelete} style={{ ...deleteBtnStyle, border: '1px solid #fecaca' }}>
                Delete all
              </button>
              <button type="button" onClick={handleDuplicate} style={duplicateBtnStyle}>
                Duplicate all
              </button>
            </div>
          </div>
        </>
      ) : selectedNode && meta ? (
        // ---------------------------------------------------------------
        // Single-node pane
        // ---------------------------------------------------------------
        <>
          <div style={headerStyle}>
            <span style={{ fontSize: 18, lineHeight: 1 }} aria-hidden>{meta.icon}</span>
            <div style={{ flex: 1, fontSize: 13, fontWeight: 600, color: 'var(--color-text-primary, #0f172a)' }}>
              {meta.name}
            </div>
            <button type="button" onClick={close} style={closeBtnStyle} aria-label="Close">
              ×
            </button>
          </div>
          <div
            ref={tabsRef}
            role="tablist"
            aria-label="Node configuration tabs"
            style={tabsRowStyle}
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
                  style={tabStyle(active)}
                  onClick={() => setTab(key)}
                >
                  {label}
                </button>
              );
            })}
          </div>
          <div style={bodyStyle}>
            {tab === 'config' && renderConfig(selectedNode, onChange)}
            {tab === 'runs' && (
              <div data-testid="config-panel-runs-tab">
                {nodeRuns.length === 0 ? (
                  <div style={{ padding: 24, fontSize: 12, color: 'var(--color-text-secondary, #64748b)', lineHeight: 1.5 }}>
                    {definition?.status === 'published'
                      ? 'Click ▶ Run in the toolbar to see results here.'
                      : 'Publish this pipeline first, then run it to see results here.'}
                  </div>
                ) : (
                  <ul
                    style={{
                      listStyle: 'none',
                      margin: 0,
                      padding: 0,
                    }}
                  >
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
                          onMouseEnter={(e) => {
                            (e.currentTarget as HTMLElement).style.background =
                              colors.surfaceHover;
                          }}
                          onMouseLeave={(e) => {
                            (e.currentTarget as HTMLElement).style.background =
                              'transparent';
                          }}
                          style={{
                            padding: '10px 16px',
                            borderBottom: `1px solid ${colors.border}`,
                            cursor: 'pointer',
                            display: 'flex',
                            gap: 10,
                            alignItems: 'flex-start',
                          }}
                        >
                          {visionImageId && (
                            // eslint-disable-next-line jsx-a11y/alt-text
                            <img
                              src={getImageUrl(visionImageId)}
                              alt={`Run ${run.id.slice(0, 8)} input`}
                              style={{
                                width: 40,
                                height: 40,
                                objectFit: 'cover',
                                borderRadius: 4,
                                border: `1px solid ${colors.border}`,
                                flexShrink: 0,
                              }}
                            />
                          )}
                          <div style={{ flex: 1, minWidth: 0 }}>
                            <div
                              style={{
                                display: 'flex',
                                alignItems: 'center',
                                gap: 8,
                              }}
                            >
                              <span
                                aria-label={`Status: ${badge.label}`}
                                style={badge.style}
                              >
                                {badge.label}
                              </span>
                              <span
                                style={{
                                  fontSize: 12,
                                  color: colors.textSecondary,
                                  fontFamily: 'monospace',
                                }}
                              >
                                {run.id.slice(0, 8)}
                              </span>
                              <span
                                style={{
                                  marginLeft: 'auto',
                                  fontSize: 11,
                                  color: colors.textTertiary,
                                }}
                              >
                                {relativeTime(run.startedAt)}
                              </span>
                            </div>
                            <div
                              style={{
                                display: 'flex',
                                alignItems: 'center',
                                gap: 8,
                                marginTop: 4,
                                fontSize: 11,
                                color: colors.textTertiary,
                              }}
                            >
                              <span>{formatDuration(step?.durationMs ?? run.durationMs)}</span>
                              {step?.status && step.status !== run.status && (
                                <span style={{ marginLeft: 'auto' }}>
                                  node: {step.status}
                                </span>
                              )}
                            </div>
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
                className="pipeline-docs-pane"
                style={{
                  padding: 16,
                  fontSize: 13,
                  color: colors.textPrimary,
                  lineHeight: 1.4,
                }}
              >
                {/* Scoped prose styles — we use inline <style> instead of CSS
                    modules to keep this file self-contained (see §19.5). */}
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
                {docsContent[selectedNode.type] ?? (
                  <p style={{ color: colors.textSecondary }}>
                    No docs available for this node type.
                  </p>
                )}
              </div>
            )}
          </div>
          <div style={footerStyle}>
            <button type="button" onClick={handleDelete} style={deleteBtnStyle}>
              🗑 Delete node
            </button>
            <button type="button" onClick={handleDuplicate} style={duplicateBtnStyle}>
              ⧉ Duplicate
            </button>
          </div>
        </>
      ) : null}
    </div>
  );
}
