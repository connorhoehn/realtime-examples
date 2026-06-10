// frontend/src/components/pipelines/nodes/condition/ConditionNode.tsx
//
// Condition node — 1 input (`in`), 2 outputs (`true` green, `false` orange).
// Subtitle = label or 'condition'; body shows the expression snippet.
// See PIPELINES_PLAN.md §5.4 / §18.4.4 / §19.12.

import type { CSSProperties } from 'react';
import { Handle, Position, type NodeProps, type Node } from '@xyflow/react';
import {
  BaseNode,
  categoryFor,
  portCls,
  type NodeExecutionState,
} from '@connorhoehn/ui-components/pipelines';
import type { ConditionNodeData } from '../../../../types/pipeline';
import { colors } from '../../../../constants/styles';
import { useRetryFromStep, useLatestStepForNode } from '../../context/PipelineRunsContext';

type ConditionData = ConditionNodeData & {
  _state?: NodeExecutionState;
  _hasBreakpoint?: boolean;
  _pausedAtBreakpoint?: boolean;
} & Record<string, unknown>;

type ConditionFlowNode = Node<ConditionData, 'condition'>;

function snippet(expr: string): string {
  if (!expr) return '—';
  const flat = expr.replace(/\s+/g, ' ').trim();
  return flat.length > 60 ? `${flat.slice(0, 60)}…` : flat;
}

export default function ConditionNode(props: NodeProps<ConditionFlowNode>) {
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
      icon="❓"
      subtitle={data.label || 'condition'}
      state={state}
      category={categoryFor('condition')}
      body={<span style={exprStyle}>{snippet(data.expression)}</span>}
      selected={selected}
      onRetry={onRetry}
      hasBreakpoint={data._hasBreakpoint}
      pausedAtBreakpoint={data._pausedAtBreakpoint}
    >
      <Handle type="target" position={Position.Left}  id="in"    className={portCls('data')} />
      <Handle type="source" position={Position.Right} id="true"  className={portCls('control')} style={{ top: '40%' }} />
      <Handle type="source" position={Position.Right} id="false" className={portCls('control')} style={{ top: '60%' }} />
    </BaseNode>
  );
}
