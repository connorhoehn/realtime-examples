// frontend/src/components/pipelines/nodes/vision-extract-text/VisionExtractTextNode.tsx
// DEPRECATED: re-imported from @connorhoehn/ui-components/pipelines after migration commit a8d6e21.
//
// image:vision-extract-text node — OCR / text extraction.
// Body shows line count + first OCR'd line once output lands.

import { type CSSProperties } from 'react';
import { Handle, Position, type NodeProps, type Node } from '@xyflow/react';
import BaseNode, { type NodeExecutionState } from '../BaseNode';
import type { ImageVisionExtractTextNodeData } from '../../../../types/pipeline';
import { colors } from '../../../../constants/styles';
import { useLatestStepForNode } from '../../context/PipelineRunsContext';

type VisionExtractTextData = ImageVisionExtractTextNodeData & {
  _state?: NodeExecutionState;
  _hasBreakpoint?: boolean;
  _pausedAtBreakpoint?: boolean;
} & Record<string, unknown>;

type VisionExtractTextFlowNode = Node<VisionExtractTextData, 'image:vision-extract-text'>;

const handleStyle: CSSProperties = {
  background: colors.borderEmphasis,
  width: 10,
  height: 10,
};

type ExtractTextOutput = { extracted?: { text?: string; lines?: string[] } };

export default function VisionExtractTextNode(props: NodeProps<VisionExtractTextFlowNode>) {
  const { id, data, selected } = props;

  const liveStep = useLatestStepForNode(id);
  const liveState: NodeExecutionState | undefined =
    liveStep?.status === 'cancelled' ? 'failed' : (liveStep?.status as NodeExecutionState | undefined);
  const replayState = data._state && data._state !== 'idle' ? data._state : undefined;
  const state: NodeExecutionState = replayState ?? liveState ?? data._state ?? 'idle';

  const output = liveStep?.output as ExtractTextOutput | undefined;
  const lines = output?.extracted?.lines ?? [];
  const firstLine = lines[0];

  const body = lines.length > 0 ? (
    <div data-testid="extract-text-result">
      <div style={{ fontSize: 11, color: colors.textTertiaryStrong, marginBottom: 2 }}>
        {lines.length} line{lines.length !== 1 ? 's' : ''}
      </div>
      <div
        style={{
          fontFamily: 'ui-monospace, SFMono-Regular, Menlo, monospace',
          fontSize: 11,
          color: colors.textPrimary,
          whiteSpace: 'nowrap',
          overflow: 'hidden',
          textOverflow: 'ellipsis',
        }}
        data-testid="extract-text-first-line"
      >
        {firstLine}
      </div>
    </div>
  ) : (
    <span style={{ fontSize: 11, color: colors.textTertiaryStrong, fontStyle: 'italic' }}>
      Awaiting OCR
    </span>
  );

  const model = data.model ?? 'claude-sonnet-4-6';

  return (
    <BaseNode
      icon="📝"
      subtitle={model}
      state={state}
      body={body}
      selected={selected}
      ariaLabel={`Vision Extract Text node, model: ${model}, state: ${state}`}
      hasBreakpoint={data._hasBreakpoint}
      pausedAtBreakpoint={data._pausedAtBreakpoint}
    >
      <Handle type="target" position={Position.Left}  id="in"    style={handleStyle} />
      <Handle type="source" position={Position.Right} id="out"   style={handleStyle} />
      <Handle type="source" position={Position.Right} id="error" style={{ ...handleStyle, bottom: 8, top: 'auto' }} />
    </BaseNode>
  );
}
