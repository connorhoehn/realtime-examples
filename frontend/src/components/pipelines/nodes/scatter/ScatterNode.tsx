// frontend/src/components/pipelines/nodes/scatter/ScatterNode.tsx
// DEPRECATED: re-imported from @connorhoehn/ui-components/pipelines after migration commit a8d6e21.
//
// Scatter node — fans out execution over an array in context, spawning
// one arm per item. Dispatched server-side by platform-api's
// ScatterStepHandler. The executor emits `pipeline:step:fanout` and
// per-arm StepExecution records keyed as `<nodeId>:1`, `<nodeId>:2`, etc.
//
// One input handle `in`, one output handle `out`.
// Body shows the configured itemsPath and the resolved item count once
// a run has fired. Footer shows the dispatched arm count pill.

import { type CSSProperties } from 'react';
import { Handle, Position, type NodeProps, type Node } from '@xyflow/react';
import BaseNode, { type NodeExecutionState } from '../BaseNode';
import type { ScatterNodeData } from '../../../../types/pipeline';
import { colors } from '../../../../constants/styles';
import { useLatestStepForNode } from '../../context/PipelineRunsContext';

type ScatterData = ScatterNodeData & {
  _state?: NodeExecutionState;
  _hasBreakpoint?: boolean;
  _pausedAtBreakpoint?: boolean;
} & Record<string, unknown>;

type ScatterFlowNode = Node<ScatterData, 'scatter'>;

function truncatePath(path: string): string {
  if (!path) return 'Not configured';
  return path.length > 40 ? `${path.slice(0, 37)}…` : path;
}

const handleStyle: CSSProperties = {
  background: colors.borderEmphasis,
  width: 10,
  height: 10,
};

export default function ScatterNode(props: NodeProps<ScatterFlowNode>) {
  const { id, data, selected } = props;

  const liveStep = useLatestStepForNode(id);
  const liveState: NodeExecutionState | undefined =
    liveStep?.status === 'cancelled' ? 'failed' : (liveStep?.status as NodeExecutionState | undefined);
  const replayState = data._state && data._state !== 'idle' ? data._state : undefined;
  const state: NodeExecutionState = replayState ?? liveState ?? data._state ?? 'idle';

  // Pull resolved item count from the latest step's output when available.
  // The server places the scattered items array under `output.items`.
  const liveOutput = liveStep?.output as { items?: unknown[] } | undefined;
  const itemCount = Array.isArray(liveOutput?.items) ? liveOutput!.items.length : null;

  const body = (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 4 }}>
      <span
        style={{
          fontFamily: 'ui-monospace, SFMono-Regular, Menlo, monospace',
          fontSize: 11,
          color: colors.textSecondary,
          wordBreak: 'break-all',
        }}
      >
        {truncatePath(data.itemsPath ?? '')}
      </span>
      {itemCount !== null && (
        <span style={{ fontSize: 11, color: colors.textTertiaryStrong }}>
          {itemCount} item{itemCount === 1 ? '' : 's'} resolved
        </span>
      )}
    </div>
  );

  // Footer: "Dispatched N arms" pill after a run has fired.
  // The fanout count is the same as itemCount when available.
  const armsCount = itemCount;
  const footer =
    armsCount !== null && state !== 'idle' ? (
      <span
        style={{
          display: 'inline-block',
          fontSize: 11,
          fontWeight: 600,
          color: colors.state.running,
          background: '#eff6ff',
          border: `1px solid ${colors.state.running}`,
          borderRadius: 999,
          padding: '1px 8px',
        }}
      >
        Dispatched {armsCount} arm{armsCount === 1 ? '' : 's'}
      </span>
    ) : undefined;

  const aliasSuffix = data.itemAlias ? ` · alias: ${data.itemAlias}` : '';
  const concurrencySuffix = data.maxConcurrency ? ` · max ${data.maxConcurrency}` : '';
  const subtitle = `scatter${aliasSuffix}${concurrencySuffix}`;
  const ariaLabel = `Scatter node, path: ${data.itemsPath ?? 'not set'}, state: ${state}`;

  return (
    <BaseNode
      icon="⑂"
      subtitle={subtitle}
      state={state}
      body={body}
      footer={footer}
      selected={selected}
      ariaLabel={ariaLabel}
      hasBreakpoint={data._hasBreakpoint}
      pausedAtBreakpoint={data._pausedAtBreakpoint}
    >
      <Handle type="target" position={Position.Left}  id="in"  style={handleStyle} />
      <Handle type="source" position={Position.Right} id="out" style={handleStyle} />
    </BaseNode>
  );
}
