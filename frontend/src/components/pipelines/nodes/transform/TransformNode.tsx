// frontend/src/components/pipelines/nodes/transform/TransformNode.tsx
//
// Transform node — 1 input (`in`), 1 output (`out`). Subtitle is the
// transform type; body shows a truncated mono-font expression snippet.
// See PIPELINES_PLAN.md §5.3 / §18.4.4 / §19.12.

import type { CSSProperties } from 'react';
import { Handle, Position, type NodeProps, type Node } from '@xyflow/react';
import {
  BaseNode,
  categoryFor,
  portCls,
  type NodeExecutionState,
} from '@connorhoehn/ui-components/pipelines';
import type { TransformNodeData } from '../../../../types/pipeline';
import { colors } from '../../../../constants/styles';
import { useRetryFromStep, useLatestStepForNode } from '../../context/PipelineRunsContext';

type TransformData = TransformNodeData & {
  _state?: NodeExecutionState;
  _hasBreakpoint?: boolean;
  _pausedAtBreakpoint?: boolean;
} & Record<string, unknown>;

type TransformFlowNode = Node<TransformData, 'transform'>;

function snippet(expr: string): string {
  if (!expr) return '—';
  const flat = expr.replace(/\s+/g, ' ').trim();
  return flat.length > 60 ? `${flat.slice(0, 60)}…` : flat;
}

export default function TransformNode(props: NodeProps<TransformFlowNode>) {
  const { id, data, selected } = props;
  const liveStep = useLatestStepForNode(id);
  const liveState = liveStep?.status === 'cancelled' ? 'failed' : (liveStep?.status as NodeExecutionState | undefined);
  const replayState = data._state && data._state !== 'idle' ? data._state : undefined;
  const state: NodeExecutionState = replayState ?? liveState ?? data._state ?? 'idle';

  // §17.6 retry-from-here — see TriggerNode for the rationale.
  const retry = useRetryFromStep();
  const onRetry = state === 'failed' ? () => retry(id) : undefined;

  const exprStyle: CSSProperties = {
    fontFamily: 'ui-monospace, SFMono-Regular, Menlo, monospace',
    fontSize: 12,
    color: colors.textPrimary,
    background: colors.surfaceInset,
    padding: '2px 6px',
    borderRadius: 4,
    display: 'inline-block',
    maxWidth: '100%',
    overflow: 'hidden',
    textOverflow: 'ellipsis',
    whiteSpace: 'nowrap',
  };

  return (
    <BaseNode
      icon="✨"
      subtitle={data.transformType}
      state={state}
      category={categoryFor('transform')}
      body={<span style={exprStyle}>{snippet(data.expression)}</span>}
      selected={selected}
      onRetry={onRetry}
      hasBreakpoint={data._hasBreakpoint}
      pausedAtBreakpoint={data._pausedAtBreakpoint}
    >
      <Handle type="target" position={Position.Left}  id="in"  className={portCls('data')} />
      <Handle type="source" position={Position.Right} id="out" className={portCls('data')} />
    </BaseNode>
  );
}
