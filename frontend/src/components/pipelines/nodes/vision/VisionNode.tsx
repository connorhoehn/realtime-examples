// frontend/src/components/pipelines/nodes/vision/VisionNode.tsx
//
// Vision node — 1 input (`in`), 1 output (`out`). Subtitle is the model;
// body shows a peek at the user prompt template. Matches the LLMNode
// presentation pattern so the canvas stays visually consistent.
//
// Dispatched server-side by platform-api's `VisionStepHandler`
// (registered under the `image:vision-analyze` key in DC-21
// customStepHandlers — see registerVisionHandlers.ts).

import type { CSSProperties } from 'react';
import { Handle, Position, type NodeProps, type Node } from '@xyflow/react';
import BaseNode, { type NodeExecutionState } from '../BaseNode';
import type { ImageVisionAnalyzeNodeData } from '../../../../types/pipeline';
import { colors } from '../../../../constants/styles';
import { useRetryFromStep, useLatestStepForNode } from '../../context/PipelineRunsContext';

type VisionData = ImageVisionAnalyzeNodeData & {
  _state?: NodeExecutionState;
  _hasBreakpoint?: boolean;
  _pausedAtBreakpoint?: boolean;
} & Record<string, unknown>;

type VisionFlowNode = Node<VisionData, 'image:vision-analyze'>;

function previewPrompt(template: string): string {
  if (!template || template.trim().length === 0) return 'Not configured';
  const lines = template.split('\n').slice(0, 2);
  const out = lines.join(' ').trim();
  return out.length > 120 ? `${out.slice(0, 117)}…` : out;
}

export default function VisionNode(props: NodeProps<VisionFlowNode>) {
  const { id, data, selected } = props;

  const liveStep = useLatestStepForNode(id);
  const liveState: NodeExecutionState | undefined =
    liveStep?.status === 'cancelled' ? 'failed' : (liveStep?.status as NodeExecutionState | undefined);
  const replayState = data._state && data._state !== 'idle' ? data._state : undefined;
  const state: NodeExecutionState = replayState ?? liveState ?? data._state ?? 'idle';

  const retry = useRetryFromStep();
  const onRetry = state === 'failed' ? () => retry(id) : undefined;

  const body = (
    <span style={{ fontStyle: 'italic' }}>
      {previewPrompt(data.userPrompt)}
    </span>
  );

  const targetHandleStyle: CSSProperties = {
    background: colors.borderEmphasis, width: 10, height: 10,
  };
  const sourceHandleStyle: CSSProperties = {
    background: colors.borderEmphasis, width: 10, height: 10,
  };

  const subtitle = data.model || 'claude-sonnet-4-6';
  const mode = data.outputSchema ? 'extract' : 'caption';
  const ariaLabel = `Vision node, model ${subtitle}, mode ${mode}, state: ${state}`;

  return (
    <BaseNode
      icon="📷"
      subtitle={`${subtitle} · ${mode}`}
      state={state}
      body={body}
      selected={selected}
      onRetry={onRetry}
      ariaLabel={ariaLabel}
      hasBreakpoint={data._hasBreakpoint}
      pausedAtBreakpoint={data._pausedAtBreakpoint}
    >
      <Handle type="target" position={Position.Left}  id="in"  style={targetHandleStyle} />
      <Handle type="source" position={Position.Right} id="out" style={sourceHandleStyle} />
    </BaseNode>
  );
}
