// frontend/src/components/pipelines/nodes/vision-tag/VisionTagNode.tsx
// DEPRECATED: re-imported from @connorhoehn/ui-components/pipelines after migration commit a8d6e21.
//
// image:vision-tag node — extracts ranked tags from image.
// Body shows top 5 tags as pills once output lands.

import { type CSSProperties } from 'react';
import { Handle, Position, type NodeProps, type Node } from '@xyflow/react';
import BaseNode, { type NodeExecutionState } from '../BaseNode';
import type { ImageVisionTagNodeData } from '../../../../types/pipeline';
import { colors } from '../../../../constants/styles';
import { useLatestStepForNode } from '../../context/PipelineRunsContext';

type VisionTagData = ImageVisionTagNodeData & {
  _state?: NodeExecutionState;
  _hasBreakpoint?: boolean;
  _pausedAtBreakpoint?: boolean;
} & Record<string, unknown>;

type VisionTagFlowNode = Node<VisionTagData, 'image:vision-tag'>;

const handleStyle: CSSProperties = {
  background: colors.borderEmphasis,
  width: 10,
  height: 10,
};

const tagPillStyle: CSSProperties = {
  display: 'inline-block',
  fontSize: 10,
  fontWeight: 600,
  background: colors.surfaceInset,
  border: `1px solid ${colors.border}`,
  borderRadius: 10,
  padding: '1px 7px',
  color: colors.textSecondary,
  whiteSpace: 'nowrap',
};

type TagOutput = { extracted?: { tags?: string[] } };

export default function VisionTagNode(props: NodeProps<VisionTagFlowNode>) {
  const { id, data, selected } = props;

  const liveStep = useLatestStepForNode(id);
  const liveState: NodeExecutionState | undefined =
    liveStep?.status === 'cancelled' ? 'failed' : (liveStep?.status as NodeExecutionState | undefined);
  const replayState = data._state && data._state !== 'idle' ? data._state : undefined;
  const state: NodeExecutionState = replayState ?? liveState ?? data._state ?? 'idle';

  const output = liveStep?.output as TagOutput | undefined;
  const tags = output?.extracted?.tags ?? [];
  const topTags = tags.slice(0, 5);

  const candidatePreview = (data.candidateTags ?? []).slice(0, 3).join(', ');

  const body = topTags.length > 0 ? (
    <div
      style={{ display: 'flex', flexWrap: 'wrap', gap: 4 }}
      data-testid="tag-pills"
    >
      {topTags.map((tag) => (
        <span key={tag} style={tagPillStyle}>
          {tag}
        </span>
      ))}
    </div>
  ) : (
    <span style={{ fontSize: 11, color: colors.textTertiaryStrong, fontStyle: 'italic' }}>
      {candidatePreview ? `Candidates: ${candidatePreview}…` : 'Open-vocabulary tagging'}
    </span>
  );

  const model = data.model ?? 'claude-haiku-4-5';

  return (
    <BaseNode
      icon="🔖"
      subtitle={model}
      state={state}
      body={body}
      selected={selected}
      ariaLabel={`Vision Tag node, model: ${model}, state: ${state}`}
      hasBreakpoint={data._hasBreakpoint}
      pausedAtBreakpoint={data._pausedAtBreakpoint}
    >
      <Handle type="target" position={Position.Left}  id="in"    style={handleStyle} />
      <Handle type="source" position={Position.Right} id="out"   style={handleStyle} />
      <Handle type="source" position={Position.Right} id="error" style={{ ...handleStyle, bottom: 8, top: 'auto' }} />
    </BaseNode>
  );
}
