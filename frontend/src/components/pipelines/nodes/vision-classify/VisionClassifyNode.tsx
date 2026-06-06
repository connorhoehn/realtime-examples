// frontend/src/components/pipelines/nodes/vision-classify/VisionClassifyNode.tsx
// DEPRECATED: re-imported from @connorhoehn/ui-components/pipelines after migration commit a8d6e21.
//
// image:vision-classify node — classifies image into a label set.
// Body shows label + confidence badge once output lands.

import { type CSSProperties } from 'react';
import { Handle, Position, type NodeProps, type Node } from '@xyflow/react';
import BaseNode, { type NodeExecutionState } from '../BaseNode';
import type { ImageVisionClassifyNodeData } from '../../../../types/pipeline';
import { colors } from '../../../../constants/styles';
import { useLatestStepForNode } from '../../context/PipelineRunsContext';

type VisionClassifyData = ImageVisionClassifyNodeData & {
  _state?: NodeExecutionState;
  _hasBreakpoint?: boolean;
  _pausedAtBreakpoint?: boolean;
} & Record<string, unknown>;

type VisionClassifyFlowNode = Node<VisionClassifyData, 'image:vision-classify'>;

const handleStyle: CSSProperties = {
  background: colors.borderEmphasis,
  width: 10,
  height: 10,
};

type ClassifyOutput = { extracted?: { label?: string; confidence?: number } };

export default function VisionClassifyNode(props: NodeProps<VisionClassifyFlowNode>) {
  const { id, data, selected } = props;

  const liveStep = useLatestStepForNode(id);
  const liveState: NodeExecutionState | undefined =
    liveStep?.status === 'cancelled' ? 'failed' : (liveStep?.status as NodeExecutionState | undefined);
  const replayState = data._state && data._state !== 'idle' ? data._state : undefined;
  const state: NodeExecutionState = replayState ?? liveState ?? data._state ?? 'idle';

  const output = liveStep?.output as ClassifyOutput | undefined;
  const label = output?.extracted?.label;
  const confidence = output?.extracted?.confidence;

  const labelsPreview = (data.labels ?? []).slice(0, 4).join(', ');

  const body = label ? (
    <div style={{ display: 'flex', alignItems: 'center', gap: 6, padding: '2px 0' }}>
      <span
        style={{
          fontSize: 12,
          fontWeight: 600,
          color: colors.textPrimary,
          background: colors.surfaceInset,
          border: `1px solid ${colors.border}`,
          borderRadius: 4,
          padding: '2px 8px',
        }}
        data-testid="classify-label"
      >
        {label}
      </span>
      {confidence != null && (
        <span
          style={{
            fontSize: 11,
            color: colors.textTertiaryStrong,
            fontFamily: 'ui-monospace, SFMono-Regular, Menlo, monospace',
          }}
          data-testid="classify-confidence"
        >
          {(confidence * 100).toFixed(0)}%
        </span>
      )}
    </div>
  ) : (
    <span style={{ fontSize: 11, color: colors.textTertiaryStrong, fontStyle: 'italic' }}>
      {labelsPreview ? `Labels: ${labelsPreview}` : 'No labels configured'}
    </span>
  );

  const model = data.model ?? 'claude-haiku-4-5';

  return (
    <BaseNode
      icon="🏷"
      subtitle={model}
      state={state}
      body={body}
      selected={selected}
      ariaLabel={`Vision Classify node, model: ${model}, state: ${state}`}
      hasBreakpoint={data._hasBreakpoint}
      pausedAtBreakpoint={data._pausedAtBreakpoint}
    >
      <Handle type="target" position={Position.Left}  id="in"    style={handleStyle} />
      <Handle type="source" position={Position.Right} id="out"   style={handleStyle} />
      <Handle type="source" position={Position.Right} id="error" style={{ ...handleStyle, bottom: 8, top: 'auto' }} />
    </BaseNode>
  );
}
