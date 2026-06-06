// frontend/src/components/pipelines/nodes/vision-describe/VisionDescribeNode.tsx
// DEPRECATED: re-imported from @connorhoehn/ui-components/pipelines after migration commit a8d6e21.
//
// image:vision-describe node — generates image caption via Haiku.
// Body shows first 80 chars of caption once output lands.

import { type CSSProperties } from 'react';
import { Handle, Position, type NodeProps, type Node } from '@xyflow/react';
import BaseNode, { type NodeExecutionState } from '../BaseNode';
import type { ImageVisionDescribeNodeData } from '../../../../types/pipeline';
import { colors } from '../../../../constants/styles';
import { useLatestStepForNode } from '../../context/PipelineRunsContext';

type VisionDescribeData = ImageVisionDescribeNodeData & {
  _state?: NodeExecutionState;
  _hasBreakpoint?: boolean;
  _pausedAtBreakpoint?: boolean;
} & Record<string, unknown>;

type VisionDescribeFlowNode = Node<VisionDescribeData, 'image:vision-describe'>;

const handleStyle: CSSProperties = {
  background: colors.borderEmphasis,
  width: 10,
  height: 10,
};

type DescribeOutput = { extracted?: { caption?: string } };

export default function VisionDescribeNode(props: NodeProps<VisionDescribeFlowNode>) {
  const { id, data, selected } = props;

  const liveStep = useLatestStepForNode(id);
  const liveState: NodeExecutionState | undefined =
    liveStep?.status === 'cancelled' ? 'failed' : (liveStep?.status as NodeExecutionState | undefined);
  const replayState = data._state && data._state !== 'idle' ? data._state : undefined;
  const state: NodeExecutionState = replayState ?? liveState ?? data._state ?? 'idle';

  const output = liveStep?.output as DescribeOutput | undefined;
  const caption = output?.extracted?.caption;

  const captionPreview = caption
    ? caption.length > 80 ? `${caption.slice(0, 77)}…` : caption
    : null;

  const promptPreview = data.userPrompt
    ? data.userPrompt.length > 60 ? `${data.userPrompt.slice(0, 57)}…` : data.userPrompt
    : 'No prompt set';

  const body = captionPreview ? (
    <span
      style={{ fontSize: 11, color: colors.textPrimary, lineHeight: 1.4 }}
      data-testid="describe-caption"
    >
      {captionPreview}
    </span>
  ) : (
    <span style={{ fontSize: 11, color: colors.textTertiaryStrong, fontStyle: 'italic' }}>
      {promptPreview}
    </span>
  );

  const model = data.model ?? 'claude-haiku-4-5';

  return (
    <BaseNode
      icon="💬"
      subtitle={model}
      state={state}
      body={body}
      selected={selected}
      ariaLabel={`Vision Describe node, model: ${model}, state: ${state}`}
      hasBreakpoint={data._hasBreakpoint}
      pausedAtBreakpoint={data._pausedAtBreakpoint}
    >
      <Handle type="target" position={Position.Left}  id="in"    style={handleStyle} />
      <Handle type="source" position={Position.Right} id="out"   style={handleStyle} />
      <Handle type="source" position={Position.Right} id="error" style={{ ...handleStyle, bottom: 8, top: 'auto' }} />
    </BaseNode>
  );
}
