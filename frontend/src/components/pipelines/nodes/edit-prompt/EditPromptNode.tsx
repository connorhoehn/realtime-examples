// frontend/src/components/pipelines/nodes/edit-prompt/EditPromptNode.tsx
// DEPRECATED: re-imported from @connorhoehn/ui-components/pipelines after migration commit a8d6e21.
//
// image:edit-prompt node — Nova Canvas inpaint/outpaint.
// Body shows thumbnail once produced; placeholder with prompt preview.

import { type CSSProperties } from 'react';
import { Handle, Position, type NodeProps, type Node } from '@xyflow/react';
import BaseNode, { type NodeExecutionState } from '../BaseNode';
import type { ImageEditPromptNodeData } from '../../../../types/pipeline';
import { colors } from '../../../../constants/styles';
import { useLatestStepForNode } from '../../context/PipelineRunsContext';
import { imageDisplayUrl } from '../../../../lib/imageUpload';

type EditPromptData = ImageEditPromptNodeData & {
  _state?: NodeExecutionState;
  _hasBreakpoint?: boolean;
  _pausedAtBreakpoint?: boolean;
} & Record<string, unknown>;

type EditPromptFlowNode = Node<EditPromptData, 'image:edit-prompt'>;

const handleStyle: CSSProperties = {
  background: colors.borderEmphasis,
  width: 10,
  height: 10,
};

const thumbStyle: CSSProperties = {
  width: '100%',
  height: 80,
  objectFit: 'cover',
  borderRadius: 4,
  border: `1px solid ${colors.border}`,
  background: colors.surfaceInset,
  display: 'block',
};

const placeholderStyle: CSSProperties = {
  width: '100%',
  height: 80,
  borderRadius: 4,
  border: `1px dashed ${colors.border}`,
  background: colors.surfaceInset,
  display: 'flex',
  alignItems: 'center',
  justifyContent: 'center',
  padding: '0 8px',
  boxSizing: 'border-box',
  textAlign: 'center',
  fontSize: 11,
  color: colors.textTertiaryStrong,
};

function promptPreview(prompt: string): string {
  if (!prompt || !prompt.trim()) return 'No prompt set';
  return prompt.length > 80 ? `${prompt.slice(0, 77)}…` : prompt;
}

export default function EditPromptNode(props: NodeProps<EditPromptFlowNode>) {
  const { id, data, selected } = props;

  const liveStep = useLatestStepForNode(id);
  const liveState: NodeExecutionState | undefined =
    liveStep?.status === 'cancelled' ? 'failed' : (liveStep?.status as NodeExecutionState | undefined);
  const replayState = data._state && data._state !== 'idle' ? data._state : undefined;
  const state: NodeExecutionState = replayState ?? liveState ?? data._state ?? 'idle';

  const firstImage = liveStep?.images?.[0] ?? null;

  const body = firstImage ? (
    // eslint-disable-next-line jsx-a11y/alt-text
    <img
      src={imageDisplayUrl(firstImage.imageId)}
      alt="Edit output"
      style={thumbStyle}
      data-testid="edit-prompt-output-thumb"
    />
  ) : (
    <div style={placeholderStyle} data-testid="edit-prompt-placeholder">
      {promptPreview(data.prompt)}
    </div>
  );

  const footer = data.maskImagePath ? (
    <span style={{ fontFamily: 'ui-monospace, SFMono-Regular, Menlo, monospace', fontSize: 11, color: colors.textTertiaryStrong }}>
      mask: {data.maskImagePath}
    </span>
  ) : undefined;

  return (
    <BaseNode
      icon="✎"
      subtitle="image:edit-prompt"
      state={state}
      body={body}
      footer={footer}
      selected={selected}
      ariaLabel={`Edit Prompt node, state: ${state}`}
      hasBreakpoint={data._hasBreakpoint}
      pausedAtBreakpoint={data._pausedAtBreakpoint}
    >
      <Handle type="target" position={Position.Left}  id="in"    style={handleStyle} />
      <Handle type="source" position={Position.Right} id="out"   style={handleStyle} />
      <Handle type="source" position={Position.Right} id="error" style={{ ...handleStyle, bottom: 8, top: 'auto' }} />
    </BaseNode>
  );
}
