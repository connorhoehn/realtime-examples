import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { CSSProperties, DragEvent, MouseEvent } from 'react';
import {
  Background,
  BackgroundVariant,
  Controls,
  MiniMap,
  ReactFlow,
  ReactFlowProvider,
  useEdgesState,
  useNodesInitialized,
  useNodesState,
  useReactFlow,
} from '@xyflow/react';
import type {
  Connection,
  Edge,
  EdgeChange,
  Node,
  NodeChange,
  NodeTypes,
  OnConnect,
} from '@xyflow/react';
import '@xyflow/react/dist/style.css';

import type { NodeType, PipelineEdge, PipelineNode } from '../../../types/pipeline';
import { usePipelineEditor } from '../context/PipelineEditorContext';
import { explainHandleConnection } from '../validation/handleCompatibility';
import { wouldCreateCycle } from '../validation/detectCycles';
import { explainPayloadConnection } from '../validation/payloadTypes';
import { useStepKinds } from '../hooks/useStepKinds';
import { nodeTypes as registeredNodeTypes, SERVER_STEP_RF_TYPE } from '../nodes';
import { colors } from '../../../constants/styles';
import { AnimatedEdge } from '@connorhoehn/ui-components/pipelines';
import { payloadForEdge } from './edgePayload';
import QuickInsertPopover from './QuickInsertPopover';
import { useDevEditorBridge } from '../dev/useDevEditorBridge';
import { useCanvasKeyboard } from './useCanvasKeyboard';
import CanvasContextMenu from './CanvasContextMenu';
import QuickInsertLayer from './QuickInsertLayer';
import CanvasToolbar from './CanvasToolbar';
import { useScatterChildren } from '../hooks/useScatterChildren';
import { topologicalNodeOrder } from './topologicalNodeOrder';

// Re-exported for the callers that have always imported it from here.
export { topologicalNodeOrder };
import { useAutoLayoutOnLoad } from './layout/useAutoLayout';
import { FRAME_PADDING } from './layout/frameGraph';

export function isEditableTarget(el: EventTarget | null): boolean {
  if (!el || !(el instanceof HTMLElement)) return false;
  const tag = el.tagName;
  if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT') return true;
  if (el.isContentEditable) return true;
  return false;
}

interface CanvasNodeData extends Record<string, unknown> {
  nodeType: NodeType;
}

const edgeTypes = { animated: AnimatedEdge };

const controlsStyleOverrides = `
  .react-flow__controls button {
    background: transparent;
    border-bottom: 1px solid ${colors.border};
    color: ${colors.textSecondary};
  }
  .react-flow__controls button:hover {
    background: ${colors.surfaceHover};
    color: ${colors.textPrimary};
  }
  .react-flow__controls button:last-child {
    border-bottom: none;
  }
  .react-flow__controls-interactive.active {
    color: ${colors.primary};
  }
  @keyframes node-error-pulse {
    0%, 100% { box-shadow: 0 0 0 0 rgba(220, 38, 38, 0.5); }
    50%      { box-shadow: 0 0 0 8px rgba(220, 38, 38, 0); }
  }
  .react-flow__node.node-error {
    border-radius: 8px;
    box-shadow: 0 0 0 3px rgba(220, 38, 38, 0.3);
    animation: node-error-pulse 2s ease-in-out infinite;
  }
  @media (prefers-reduced-motion: reduce) {
    .react-flow__node.node-error {
      animation: none;
      box-shadow: 0 0 0 3px rgba(220, 38, 38, 0.4);
    }
  }
  @keyframes node-replay-active-pulse {
    0%, 100% { box-shadow: 0 0 0 3px rgba(37, 99, 235, 0.35); }
    50%      { box-shadow: 0 0 0 6px rgba(37, 99, 235, 0.15); }
  }
  .react-flow__node.node-replay-active {
    border-radius: 8px;
    box-shadow: 0 0 0 3px rgba(37, 99, 235, 0.35);
    animation: node-replay-active-pulse 1.5s ease-in-out infinite;
  }
  .react-flow__node.node-replay-completed {
    border-radius: 8px;
    box-shadow: 0 0 0 3px rgba(22, 163, 74, 0.3);
  }
  .react-flow__node.node-replay-failed {
    border-radius: 8px;
    box-shadow: 0 0 0 3px rgba(220, 38, 38, 0.3);
  }
  @media (prefers-reduced-motion: reduce) {
    .react-flow__node.node-replay-active {
      animation: none;
      box-shadow: 0 0 0 3px rgba(37, 99, 235, 0.4);
    }
  }
`;

const resolvedNodeTypes = registeredNodeTypes as unknown as NodeTypes;

/**
 * The "there is more pipeline than you can see" line.
 *
 * Top-centre rather than bottom, so it does not collide with the connection
 * hint and reads as a property of the view rather than of an action.
 */
const clipNoticeStyle: CSSProperties = {
  position: 'absolute',
  left: '50%',
  transform: 'translateX(-50%)',
  top: 12,
  zIndex: 6,
  display: 'flex',
  alignItems: 'center',
  gap: 10,
  maxWidth: '80%',
  padding: '6px 10px 6px 12px',
  borderRadius: 999,
  border: `1px solid ${colors.border}`,
  background: colors.surface,
  boxShadow: '0 2px 8px rgba(0,0,0,0.10)',
  color: colors.textSecondary,
  fontSize: 12,
  lineHeight: 1.4,
};

const clipNoticeButtonStyle: CSSProperties = {
  border: `1px solid ${colors.border}`,
  background: colors.surfacePanel,
  color: colors.textPrimary,
  borderRadius: 999,
  padding: '3px 10px',
  fontSize: 12,
  fontWeight: 600,
  fontFamily: 'inherit',
  cursor: 'pointer',
  whiteSpace: 'nowrap',
};

/** The "that connection isn't allowed, and here is why" line. */
const connectionHintStyle: CSSProperties = {
  position: 'absolute',
  left: '50%',
  transform: 'translateX(-50%)',
  bottom: 16,
  zIndex: 6,
  maxWidth: '80%',
  padding: '7px 12px',
  borderRadius: 6,
  border: `1px solid ${colors.border}`,
  background: colors.surface,
  boxShadow: '0 2px 8px rgba(0,0,0,0.10)',
  color: colors.textPrimary,
  fontSize: 12,
  lineHeight: 1.4,
  textAlign: 'center',
};

/**
 * The React Flow type a definition node draws as.
 *
 * platform-api registers its own step kinds with the executor and writes them
 * into `node.type` — `recording:resolve`, `transcription:transcribe`,
 * `document:apply`. Nothing in `nodeTypes` answers to those, and React Flow's
 * fallback for an unknown type is its bare `default` card: no ports, so every
 * edge into or out of the step failed to resolve and a published, running
 * pipeline drew as a row of disconnected boxes. Those kinds draw as the
 * server-step card instead; the real kind stays in `data.type` / `data.nodeType`.
 */
export function rfTypeFor(type: string): string {
  return type in registeredNodeTypes ? type : SERVER_STEP_RF_TYPE;
}

/**
 * Where a node sits when the definition does not say.
 *
 * A definition written by an agent is steps and wiring; geometry is the one
 * part of it an agent has no reason to care about and no good way to compute.
 * Such a definition saved, PUBLISHED, and then opened to a completely blank
 * canvas — React Flow drops a node with no `position`, so nothing rendered,
 * `nodesInitialized` never fired, and the auto-layout that exists precisely for
 * this waited forever for measurements of nodes that were never drawn.
 *
 * Putting them all at the origin breaks that deadlock: they render, stacked,
 * which `assessLayout` already recognises and `layeredLayout` already fixes.
 */
const ORIGIN = { x: 0, y: 0 } as const;

export function toRFNode(n: PipelineNode): Node {
  return {
    id: n.id,
    type: rfTypeFor(n.type),
    position: n.position ?? { ...ORIGIN },
    data: { ...n.data, nodeType: n.type } as CanvasNodeData,
  };
}

function toRFEdge(e: {
  id: string;
  source: string;
  sourceHandle: string;
  target: string;
  targetHandle: string;
}): Edge {
  const labelFor =
    e.sourceHandle === 'true' ||
    e.sourceHandle === 'false' ||
    e.sourceHandle === 'approved' ||
    e.sourceHandle === 'rejected' ||
    e.sourceHandle === 'error' ||
    /^branch-\d+$/.test(e.sourceHandle)
      ? e.sourceHandle
      : undefined;
  return {
    id: e.id,
    source: e.source,
    sourceHandle: e.sourceHandle,
    target: e.target,
    targetHandle: e.targetHandle,
    type: 'animated',
    data: { state: 'default', label: labelFor },
  };
}

interface NodeContextMenuState {
  nodeId: string;
  x: number;
  y: number;
}

interface CanvasInnerProps {
  onFilterLog?: (nodeId: string) => void;
  errorNodeId?: string | null;
  onErrorNodePosition?: (pos: { x: number; y: number } | null) => void;
  replayEdgeStates?: Record<string, string>;
  replayNodeClasses?: Record<string, string>;
  breakpoints?: Set<string>;
  onToggleBreakpoint?: (nodeId: string) => void;
  pausedAtNodeId?: string | null;
}

function CanvasInner({ onFilterLog, errorNodeId, onErrorNodePosition, replayEdgeStates, replayNodeClasses, breakpoints, onToggleBreakpoint, pausedAtNodeId }: CanvasInnerProps) {
  const {
    definition,
    addNode,
    setPositions,
    addEdge: addDefEdge,
    removeEdge: removeDefEdge,
    removeNode,
    duplicateNodes,
    selectedNodeId,
    setSelectedNodeId,
    updateNodeData,
  } = usePipelineEditor();

  const { screenToFlowPosition, fitView, getNodes, getViewport, setViewport } =
    useReactFlow();

  useDevEditorBridge({
    addNode,
    addEdge: addDefEdge,
    updateNodeData,
    getDefinition: () => definition,
  });

  // Heal unusable stored layouts on arrival. `setPositions` persists via
  // `savePipelinePositionsOnly`, so this does not mark the pipeline dirty — the
  // pipeline simply opens readable and stays that way.
  // Read at call time rather than on render: the pane resizes with the window
  // and with the right rail opening, and the layout should use whatever width it
  // has when it actually runs.
  const getCanvasWidth = useCallback(
    () => containerRef.current?.getBoundingClientRect().width ?? 0,
    [],
  );

  const nodesInitialized = useNodesInitialized();
  // Whether the opening view had to clip the graph to keep labels readable.
  //
  // Clipping is the right default — a legible half of a pipeline beats a whole
  // one rendered as grey smudges — but on its own it is a lie of omission: the
  // eleven-step Content Moderation pipeline opens showing six steps and looks
  // exactly like a pipeline with six steps. Saying so, with a way to see the
  // rest, is the difference between a considered default and a bug.
  const [clipped, setClipped] = useState(false);
  const handleFramed = useCallback((result: { clipped: boolean }) => {
    setClipped(result.clipped);
  }, []);

  /** Show the whole graph, zoom floor and all, because it was asked for. */
  const showEverything = useCallback(() => {
    fitView({ padding: FRAME_PADDING, duration: 240, minZoom: 0.05 });
    setClipped(false);
  }, [fitView]);

  useAutoLayoutOnLoad({
    definition,
    setPositions,
    fitView,
    getNodes,
    getViewport,
    setViewport,
    nodesInitialized,
    getCanvasWidth,
    onFramed: handleFramed,
  });

  const [nodes, setNodes, onNodesChange] = useNodesState<Node>([]);
  const [edges, setEdges, onEdgesChange] = useEdgesState<Edge>([]);

  const [showMiniMap, setShowMiniMap] = useState(true);
  const [showControls, setShowControls] = useState(true);
  const containerRef = useRef<HTMLDivElement | null>(null);
  const clipboardRef = useRef<string | null>(null);

  const [quickInsert, setQuickInsert] = useState<{
    anchor: { x: number; y: number };
    flowPosition: { x: number; y: number };
  } | null>(null);

  const [nodeMenu, setNodeMenu] = useState<NodeContextMenuState | null>(null);

  const handleNodeContextMenu = useCallback(
    (e: MouseEvent, node: Node) => {
      e.preventDefault();
      setNodeMenu({ nodeId: node.id, x: e.clientX, y: e.clientY });
    },
    [],
  );

  const handleFilterLogFromMenu = useCallback(() => {
    if (!nodeMenu) return;
    onFilterLog?.(nodeMenu.nodeId);
    setNodeMenu(null);
  }, [nodeMenu, onFilterLog]);

  const handleCopyNodeId = useCallback(() => {
    if (!nodeMenu) return;
    const id = nodeMenu.nodeId;
    if (typeof navigator !== 'undefined' && navigator.clipboard?.writeText) {
      void navigator.clipboard.writeText(id).catch(() => {});
    }
    setNodeMenu(null);
  }, [nodeMenu]);

  const handleToggleBreakpointFromMenu = useCallback(() => {
    if (!nodeMenu) return;
    onToggleBreakpoint?.(nodeMenu.nodeId);
    setNodeMenu(null);
  }, [nodeMenu, onToggleBreakpoint]);

  const handleDuplicateFromMenu = useCallback(() => {
    if (!nodeMenu) return;
    const newIds = duplicateNodes([nodeMenu.nodeId]);
    if (newIds.length > 0) setSelectedNodeId(newIds[0]);
    setNodeMenu(null);
  }, [nodeMenu, duplicateNodes, setSelectedNodeId]);

  const handleDismissMenu = useCallback(() => setNodeMenu(null), []);

  useEffect(() => {
    if (!definition) {
      setNodes([]);
      setEdges([]);
      return;
    }
    setNodes((current) => {
      const byId = new Map(current.map((n) => [n.id, n]));
      return definition.nodes.map((n) => {
        const prev = byId.get(n.id);
        const next = toRFNode(n);
        if (breakpoints && breakpoints.size > 0) {
          (next.data as Record<string, unknown>)._hasBreakpoint = breakpoints.has(n.id);
        }
        if (pausedAtNodeId) {
          (next.data as Record<string, unknown>)._pausedAtBreakpoint = (n.id === pausedAtNodeId);
        }
        return prev ? { ...prev, ...next, selected: prev.selected } : next;
      });
    });
    setEdges(() => definition.edges.map(toRFEdge));
  }, [definition, breakpoints, pausedAtNodeId, setNodes, setEdges]);

  useEffect(() => {
    if (!errorNodeId) {
      onErrorNodePosition?.(null);
      return;
    }
    setNodes((curr) =>
      curr.map((n) => ({
        ...n,
        className: n.id === errorNodeId ? 'node-error' : (n.className?.replace('node-error', '').trim() || undefined),
      })),
    );
    requestAnimationFrame(() => {
      const container = containerRef.current;
      if (!container) return;
      const wrapper = container.querySelector<HTMLElement>(
        `.react-flow__node[data-id="${CSS.escape(errorNodeId)}"]`,
      );
      if (!wrapper) {
        onErrorNodePosition?.(null);
        return;
      }
      const rect = wrapper.getBoundingClientRect();
      onErrorNodePosition?.({ x: rect.right, y: rect.top + rect.height / 2 });
    });
  }, [errorNodeId, setNodes, onErrorNodePosition]);

  useEffect(() => {
    if (!replayNodeClasses) return;
    setNodes((curr) =>
      curr.map((n) => {
        const replayClass = replayNodeClasses[n.id] ?? '';
        const errorClass = (n.id === errorNodeId) ? 'node-error' : '';
        const combined = [errorClass, replayClass].filter(Boolean).join(' ') || undefined;
        let replayState: string | undefined;
        if (replayClass === 'node-replay-active') replayState = 'running';
        else if (replayClass === 'node-replay-completed') replayState = 'completed';
        else if (replayClass === 'node-replay-failed') replayState = 'failed';
        const data = { ...(n.data as Record<string, unknown>) };
        if (replayState) {
          data._state = replayState;
        } else {
          data._state = 'idle';
        }
        return { ...n, className: combined, data };
      }),
    );
  }, [replayNodeClasses, errorNodeId, setNodes]);

  useEffect(() => {
    if (!replayEdgeStates) return;
    setEdges((curr) =>
      curr.map((e) => {
        const state = replayEdgeStates[e.id];
        if (!state) return e;
        const data = (e.data ?? {}) as Record<string, unknown>;
        if (data.state === state) return e;
        return { ...e, data: { ...data, state } };
      }),
    );
  }, [replayEdgeStates, setEdges]);

  // Scatter virtual-children projection — derived from the live run state.
  // Virtuals are READ-ONLY: not draggable, not deletable, not persisted.
  // The hook re-derives only when arm count changes (stable across token /
  // image events) so the canvas doesn't churn during streaming output.
  const virtuals = useScatterChildren(definition, nodes);

  // Stable merged arrays for ReactFlow. Virtual nodes/edges are appended
  // AFTER the canonical ones so RF renders them on top in the same z-stack
  // (matters for the animated edge layer's overlap with virtual ones).
  const mergedNodes = useMemo<Node[]>(
    () => (virtuals.nodes.length === 0 ? nodes : [...nodes, ...virtuals.nodes]),
    [nodes, virtuals.nodes],
  );
  const mergedEdges = useMemo<Edge[]>(
    () => (virtuals.edges.length === 0 ? edges : [...edges, ...virtuals.edges]),
    [edges, virtuals.edges],
  );

  // -------------------------------------------------------------------------
  // Edge payload/volume decoration (NODE-VISUALS-AUDIT §3.4, Wave B3).
  //
  // Derived at render time — NEVER persisted into the saved definition —
  // so existing saved pipelines get typed edges for free:
  //   - `payload` from the source node type + sourceHandle (edgePayload.ts).
  //     Virtual scatter-arm nodes carry `data.nodeType`, so arm-internal
  //     edges resolve their payload the same way as canonical ones.
  //   - `volume` (×N pill + width scaling) on the canonical out-edges of
  //     fan-out sources: the live run's arm count when known
  //     (useScatterChildren.armCounts), else image:generate's configured
  //     numImages. Virtual scatter→arm edges each carry ONE item, so they
  //     never get volume.
  // -------------------------------------------------------------------------
  const nodeTypeById = useMemo(() => {
    const m = new Map<string, string>();
    for (const n of mergedNodes) {
      const t = (n.data as { nodeType?: string } | undefined)?.nodeType ?? n.type;
      if (t) m.set(n.id, t);
    }
    return m;
  }, [mergedNodes]);

  const designFanout = useMemo(() => {
    const m = new Map<string, number>();
    for (const n of definition?.nodes ?? []) {
      if (n.type !== 'image:generate') continue;
      const num = (n.data as { numImages?: number }).numImages;
      if (typeof num === 'number' && num >= 2) m.set(n.id, num);
    }
    return m;
  }, [definition]);

  const positionById = useMemo(
    () => new Map(mergedNodes.map((n) => [n.id, n.position])),
    [mergedNodes],
  );

  const decoratedEdges = useMemo<Edge[]>(
    () =>
      mergedEdges.map((e) => {
        const data = (e.data ?? {}) as Record<string, unknown>;
        const payload = payloadForEdge(nodeTypeById.get(e.source), e.sourceHandle);
        const volume =
          data.virtual === true || e.sourceHandle === 'error'
            ? undefined
            : virtuals.armCounts.get(e.source) ?? designFanout.get(e.source);

        // An edge whose target sits LEFT of its source is either a wrap — the
        // layout ran out of width and started a new row — or a genuine loop
        // back. Either way it leaves the right side of one node and comes back
        // into the left side of another, which smoothstep draws as a path all
        // the way around the row. At full weight that outline reads as a box
        // enclosing the row rather than as a connection, so these are drawn
        // dashed and muted: present, followable, and clearly not structure.
        const from = positionById.get(e.source);
        const to = positionById.get(e.target);
        const isReturn = !!from && !!to && to.x < from.x;

        const next: Edge = isReturn
          ? {
              ...e,
              type: 'smoothstep',
              style: {
                stroke: colors.borderEmphasis,
                strokeWidth: 1.5,
                strokeDasharray: '5 5',
              },
            }
          : e;

        if (next === e && data.payload === payload && data.volume === volume) return e;
        return { ...next, data: { ...data, payload, volume } };
      }),
    [mergedEdges, nodeTypeById, designFanout, virtuals.armCounts, positionById],
  );

  const handleNodesChange = useCallback(
    (changes: NodeChange[]) => {
      // Suppress virtual-node changes BEFORE they reach RF's local state —
      // virtuals are projection-only and React Flow shouldn't try to track
      // their drag/selection state in its internal `nodes` slot.
      const realChanges = virtuals.virtualNodeIds.size === 0
        ? changes
        : changes.filter(
            (c) =>
              !(
                (c.type === 'position' ||
                  c.type === 'remove' ||
                  c.type === 'select' ||
                  c.type === 'dimensions' ||
                  c.type === 'replace') &&
                'id' in c &&
                virtuals.virtualNodeIds.has((c as { id: string }).id)
              ),
          );
      onNodesChange(realChanges);
      const settled: Array<{ id: string; position: { x: number; y: number } }> = [];
      const removed: string[] = [];
      for (const c of realChanges) {
        if (c.type === 'position' && c.position && c.dragging === false) {
          settled.push({ id: c.id, position: c.position });
        } else if (c.type === 'remove') {
          removed.push(c.id);
        }
      }
      if (settled.length) setPositions(settled);
      for (const id of removed) removeNode(id);
    },
    [onNodesChange, setPositions, removeNode, virtuals.virtualNodeIds],
  );

  const handleEdgesChange = useCallback(
    (changes: EdgeChange[]) => {
      const realChanges = virtuals.virtualEdgeIds.size === 0
        ? changes
        : changes.filter(
            (c) =>
              !(
                'id' in c &&
                virtuals.virtualEdgeIds.has((c as { id: string }).id)
              ),
          );
      onEdgesChange(realChanges);
      for (const c of realChanges) {
        if (c.type === 'remove') removeDefEdge(c.id);
      }
    },
    [onEdgesChange, removeDefEdge, virtuals.virtualEdgeIds],
  );

  // What the server says each registered kind's handles are. Used so a kind
  // that routes on something other than `out`/`error` — `llm:judge.fail` — is
  // not refused on the strength of an assumption.
  const { describe: describeKind } = useStepKinds();
  const handlesFor = useCallback(
    (type: string) => {
      const info = describeKind(type);
      if (!info) return undefined;
      return { outputs: info.outputs, inputs: info.inputs };
    },
    [describeKind],
  );
  // Likewise for what a kind takes in and hands on: the declaration beats this
  // repo's own reading of kinds that live on the server.
  const payloadFor = useCallback(
    (type: string) => {
      const info = describeKind(type);
      if (!info || (!info.consumes && !info.produces)) return undefined;
      return { consumes: info.consumes, produces: info.produces };
    },
    [describeKind],
  );

  const verdictFor = useCallback(
    (
      params: Edge | Connection,
      /** Edges to judge against; a reconnect passes the set WITHOUT the edge
       *  being moved, so re-seating one is not refused for clashing with itself. */
      against?: PipelineEdge[],
    ): { ok: true } | { ok: false; reason: string } => {
      if (!definition) return { ok: false, reason: 'No pipeline loaded.' };
      if (!params.source || !params.target) {
        return { ok: false, reason: 'That connection has no end.' };
      }
      const sourceNode = definition.nodes.find((n) => n.id === params.source);
      const targetNode = definition.nodes.find((n) => n.id === params.target);
      if (!sourceNode || !targetNode) {
        return { ok: false, reason: 'One end of that connection is not on the canvas.' };
      }

      const handles = explainHandleConnection(
        sourceNode.type,
        params.sourceHandle ?? 'out',
        targetNode.type,
        params.targetHandle ?? 'in',
        sourceNode.id,
        targetNode.id,
        handlesFor,
      );
      if (!handles.ok) return handles;

      if (wouldCreateCycle(definition.nodes, against ?? definition.edges, {
        source: params.source,
        target: params.target,
      })) {
        return {
          ok: false,
          reason: 'That would make a loop, and a pipeline has to finish.',
        };
      }

      // Last, because it is the only rule that has to read the graph: what a
      // handle emits can depend on what reaches it through pass-through steps.
      return explainPayloadConnection(
        sourceNode.id,
        params.sourceHandle ?? 'out',
        targetNode.id,
        definition.nodes,
        against ?? definition.edges,
        payloadFor,
      );
    },
    [definition, handlesFor, payloadFor],
  );

  const handleConnect: OnConnect = useCallback(
    (params: Connection) => {
      if (!params.source || !params.target) return;
      // `verdictFor` already resolved both ends and applied every rule; the
      // drop only has to record the refusal so onConnectEnd can say it.
      const verdict = verdictFor(params);
      if (!verdict.ok) {
        lastRefusal.current = verdict.reason;
        return;
      }
      madeConnection.current = true;
      addDefEdge({
        source: params.source,
        sourceHandle: params.sourceHandle ?? 'out',
        target: params.target,
        targetHandle: params.targetHandle ?? 'in',
      });
    },
    [verdictFor, addDefEdge],
  );

  // Why the last candidate connection was refused. React Flow calls
  // `isValidConnection` continuously while a drag hovers a handle, and a
  // refusal is silent — the edge just springs back. Remembering the reason
  // lets onConnectEnd say it once, when the drag is actually over.
  const lastRefusal = useRef<string | null>(null);
  const madeConnection = useRef(false);

  // Shown on the canvas rather than in the app's toast stack: the message
  // belongs where the drag just happened, and the canvas is rendered in places
  // that have no ToastProvider above them (its own tests among them).
  const [connectionHint, setConnectionHint] = useState<string | null>(null);
  useEffect(() => {
    if (!connectionHint) return;
    const timer = setTimeout(() => setConnectionHint(null), 5000);
    return () => clearTimeout(timer);
  }, [connectionHint]);

  // The whole verdict on a candidate edge: handle rules first, then whether
  // adding it would close a loop. Shared so the hover check and the drop agree.
  const isValidConnection = useCallback(
    (params: Edge | Connection): boolean => {
      const verdict = verdictFor(params);
      lastRefusal.current = verdict.ok ? null : verdict.reason;
      return verdict.ok;
    },
    [verdictFor],
  );

  const handleConnectStart = useCallback(() => {
    lastRefusal.current = null;
    madeConnection.current = false;
  }, []);

  // Say why, once, when a drag ends without an edge. Dropping on empty canvas
  // is not an error — people do it to cancel — so only a refusal we actually
  // recorded is worth mentioning.
  const handleConnectEnd = useCallback(() => {
    const reason = lastRefusal.current;
    lastRefusal.current = null;
    if (madeConnection.current || !reason) return;
    setConnectionHint(reason);
  }, []);

  // Moving an edge's end rather than deleting it and drawing a new one.
  // React Flow renders the drag anchors itself, in its edge wrapper, as soon as
  // an onReconnect handler exists — the custom edge component is not involved.
  const handleReconnect = useCallback(
    (oldEdge: Edge, next: Connection) => {
      if (!definition) return;
      const verdict = verdictFor(next, definition.edges.filter((e) => e.id !== oldEdge.id));
      if (!verdict.ok) {
        setConnectionHint(verdict.reason);
        return;
      }
      removeDefEdge(oldEdge.id);
      addDefEdge({
        source: next.source as string,
        sourceHandle: next.sourceHandle ?? 'out',
        target: next.target as string,
        targetHandle: next.targetHandle ?? 'in',
      });
    },
    [definition, verdictFor, removeDefEdge, addDefEdge],
  );

  const handleNodeClick = useCallback(
    (_: MouseEvent, node: Node) => {
      setSelectedNodeId(node.id);
    },
    [setSelectedNodeId],
  );

  const handlePaneClick = useCallback(() => {
    setSelectedNodeId(null);
  }, [setSelectedNodeId]);

  const handlePaneDoubleClick = useCallback(
    (e: MouseEvent<HTMLDivElement>) => {
      const target = e.target as HTMLElement | null;
      if (!target) return;
      const isPane =
        target.classList.contains('react-flow__pane') ||
        target.classList.contains('react-flow__renderer') ||
        target.classList.contains('react-flow__viewport') ||
        target.classList.contains('react-flow');
      if (!isPane) return;
      e.preventDefault();
      const flowPosition = screenToFlowPosition({ x: e.clientX, y: e.clientY });
      setQuickInsert({
        anchor: { x: e.clientX, y: e.clientY },
        flowPosition,
      });
    },
    [screenToFlowPosition],
  );

  const handleQuickInsertClose = useCallback(() => setQuickInsert(null), []);

  const handleQuickInsertInsert = useCallback(
    (type: NodeType, position: { x: number; y: number }) => {
      addNode(type, position);
    },
    [addNode],
  );

  const quickInsertDisabledTypes = useMemo<NodeType[]>(() => {
    if (!definition) return [];
    return definition.nodes.some((n) => n.type === 'trigger') ? ['trigger'] : [];
  }, [definition]);

  const handleDragOver = useCallback((e: DragEvent<HTMLDivElement>) => {
    e.preventDefault();
    e.dataTransfer.dropEffect = 'move';
  }, []);

  const handleDrop = useCallback(
    (e: DragEvent<HTMLDivElement>) => {
      e.preventDefault();
      const raw = e.dataTransfer.getData('application/reactflow');
      if (!raw) return;
      let parsed: { nodeType?: string } | null = null;
      try {
        parsed = JSON.parse(raw) as { nodeType?: string };
      } catch {
        return;
      }
      const nodeType = parsed?.nodeType as NodeType | undefined;
      if (!nodeType) return;
      const position = screenToFlowPosition({
        x: e.clientX,
        y: e.clientY,
      });
      addNode(nodeType, position);
    },
    [addNode, screenToFlowPosition],
  );

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (isEditableTarget(e.target)) return;
      if (e.metaKey || e.ctrlKey || e.altKey) return;
      if (e.key === 'm' || e.key === 'M') {
        setShowMiniMap((x) => !x);
        return;
      }
      if (e.key === 'c' || e.key === 'C') {
        setShowControls((x) => !x);
        return;
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, []);

  useCanvasKeyboard({
    definition,
    selectedNodeId,
    setSelectedNodeId,
    removeNode,
    removeDefEdge,
    setNodes,
    setEdges,
    setPositions,
    duplicateNodes,
    clipboardRef,
    containerRef,
  });

  const containerStyle = useMemo<CSSProperties>(
    () => ({
      flex: 1,
      minWidth: 0,
      minHeight: 520,
      position: 'relative',
      background: colors.surfaceInset,
    }),
    [],
  );

  const miniMapNodeColor = useCallback((node: Node): string => {
    const state = (node.data as { _state?: string } | undefined)?._state;
    switch (state) {
      case 'running':
      case 'pending':
        return colors.state.running;
      case 'completed':
        return colors.state.completed;
      case 'failed':
        return colors.state.failed;
      case 'awaiting':
        return colors.state.awaiting;
      default:
        return colors.textTertiary;
    }
  }, []);

  const miniMapStyle = useMemo<CSSProperties>(
    () => ({
      width: 180,
      height: 120,
      background: colors.surface,
      border: `1px solid ${colors.border}`,
      borderRadius: 6,
    }),
    [],
  );

  const controlsStyle = useMemo<CSSProperties>(
    () => ({
      background: colors.surface,
      border: `1px solid ${colors.border}`,
      borderRadius: 6,
      boxShadow: '0 1px 3px rgba(0,0,0,0.06)',
    }),
    [],
  );

  return (
    <div
      ref={containerRef}
      style={containerStyle}
      role="application"
      aria-label="Pipeline editor canvas"
      tabIndex={0}
      data-testid="pipeline-canvas"
      onDragOver={handleDragOver}
      onDrop={handleDrop}
      onDoubleClick={handlePaneDoubleClick}
    >
      <style>{controlsStyleOverrides}</style>
      <ReactFlow
        // The notice describes the OPENING frame. Once the person moves the
        // view themselves it is theirs, and whatever it says about what is
        // off-screen is no longer their question. React Flow passes a null
        // event for programmatic moves — including the fit that raises the
        // notice in the first place — so only a real gesture clears it.
        onMoveStart={(event) => {
          if (event) setClipped(false);
        }}
        nodes={mergedNodes}
        edges={decoratedEdges}
        nodeTypes={resolvedNodeTypes}
        edgeTypes={edgeTypes}
        onNodesChange={handleNodesChange}
        onEdgesChange={handleEdgesChange}
        onConnect={handleConnect}
        onConnectStart={handleConnectStart}
        onConnectEnd={handleConnectEnd}
        onReconnect={handleReconnect}
        reconnectRadius={16}
        isValidConnection={isValidConnection}
        onNodeClick={handleNodeClick}
        onNodeContextMenu={handleNodeContextMenu}
        onPaneClick={handlePaneClick}
        fitView
        snapToGrid
        snapGrid={[16, 16]}
        edgesFocusable
        defaultEdgeOptions={{ type: 'smoothstep' }}
        proOptions={{ hideAttribution: true }}
      >
        <Background
          variant={BackgroundVariant.Dots}
          gap={16}
          size={1}
          color={colors.border}
          bgColor={colors.surfaceInset}
        />
        {showControls ? (
          <Controls
            position="bottom-left"
            showZoom
            showFitView
            showInteractive
            style={controlsStyle}
          />
        ) : null}
        {showMiniMap ? (
          <MiniMap
            position="bottom-right"
            pannable
            zoomable
            style={miniMapStyle}
            maskColor="rgba(15, 23, 42, 0.04)"
            nodeColor={miniMapNodeColor}
            nodeStrokeColor={colors.border}
          />
        ) : null}
      </ReactFlow>
      {quickInsert ? (
        <QuickInsertPopover
          anchor={quickInsert.anchor}
          flowPosition={quickInsert.flowPosition}
          disabledTypes={quickInsertDisabledTypes}
          onClose={handleQuickInsertClose}
          onInsert={handleQuickInsertInsert}
        />
      ) : null}
      <QuickInsertLayer
        definition={definition}
        addNode={addNode}
        screenToFlowPosition={screenToFlowPosition}
        containerRef={containerRef}
      />
      {clipped ? (
        <div style={clipNoticeStyle} role="status" data-testid="canvas-clip-notice">
          <span>Zoomed in to keep step names readable — some steps are off-screen.</span>
          <button
            type="button"
            style={clipNoticeButtonStyle}
            onClick={showEverything}
            data-testid="canvas-show-everything"
          >
            Show all
          </button>
        </div>
      ) : null}
      {connectionHint ? (
        <div style={connectionHintStyle} role="status" data-testid="connection-hint">
          {connectionHint}
        </div>
      ) : null}
      <CanvasToolbar
        definition={definition}
        setPositions={setPositions}
        fitView={fitView}
        getNodes={getNodes}
        getCanvasWidth={getCanvasWidth}
        onArranged={() => setClipped(false)}
      />
      {nodeMenu ? (
        <CanvasContextMenu
          nodeMenu={nodeMenu}
          breakpoints={breakpoints}
          showBreakpointOption={!!onToggleBreakpoint}
          onFilterLog={handleFilterLogFromMenu}
          onCopyNodeId={handleCopyNodeId}
          onDuplicate={handleDuplicateFromMenu}
          onToggleBreakpoint={handleToggleBreakpointFromMenu}
          onDismiss={handleDismissMenu}
        />
      ) : null}
    </div>
  );
}

export interface PipelineCanvasProps {
  onFilterLog?: (nodeId: string) => void;
  errorNodeId?: string | null;
  onErrorNodePosition?: (pos: { x: number; y: number } | null) => void;
  replayEdgeStates?: Record<string, string>;
  replayNodeClasses?: Record<string, string>;
  breakpoints?: Set<string>;
  onToggleBreakpoint?: (nodeId: string) => void;
  pausedAtNodeId?: string | null;
}

export default function PipelineCanvas({ onFilterLog, errorNodeId, onErrorNodePosition, replayEdgeStates, replayNodeClasses, breakpoints, onToggleBreakpoint, pausedAtNodeId }: PipelineCanvasProps = {}) {
  return (
    <ReactFlowProvider>
      <CanvasInner
        onFilterLog={onFilterLog}
        errorNodeId={errorNodeId}
        onErrorNodePosition={onErrorNodePosition}
        replayEdgeStates={replayEdgeStates}
        replayNodeClasses={replayNodeClasses}
        breakpoints={breakpoints}
        onToggleBreakpoint={onToggleBreakpoint}
        pausedAtNodeId={pausedAtNodeId}
      />
    </ReactFlowProvider>
  );
}
