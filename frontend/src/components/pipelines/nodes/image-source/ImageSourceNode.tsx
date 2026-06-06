// frontend/src/components/pipelines/nodes/image-source/ImageSourceNode.tsx
//
// image-source node — injects an existing image into the pipeline context.
// Body shows a placeholder; no processing, just a source.
//
// TODO: delete after ui-components SDK swap stabilises.
// The registry (nodes/index.ts) now imports ImageSourceNode from
// @connorhoehn/ui-components/pipelines. This local copy is the backup.

import { type CSSProperties } from 'react';
import { Handle, Position, type NodeProps, type Node } from '@xyflow/react';
import BaseNode, { type NodeExecutionState } from '../BaseNode';
import type { ImageSourceNodeData } from '../../../../types/pipeline';
import { colors } from '../../../../constants/styles';
import { useLatestStepForNode } from '../../context/PipelineRunsContext';
import { imageDisplayUrl } from '../../../../lib/imageUpload';

type ImageSourceData = ImageSourceNodeData & {
  _state?: NodeExecutionState;
  _hasBreakpoint?: boolean;
  _pausedAtBreakpoint?: boolean;
} & Record<string, unknown>;

type ImageSourceFlowNode = Node<ImageSourceData, 'image-source'>;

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
  fontSize: 11,
  color: colors.textTertiaryStrong,
};

export default function ImageSourceNode(props: NodeProps<ImageSourceFlowNode>) {
  const { id, data, selected } = props;

  const liveStep = useLatestStepForNode(id);
  const liveState: NodeExecutionState | undefined =
    liveStep?.status === 'cancelled' ? 'failed' : (liveStep?.status as NodeExecutionState | undefined);
  const replayState = data._state && data._state !== 'idle' ? data._state : undefined;
  const state: NodeExecutionState = replayState ?? liveState ?? data._state ?? 'idle';

  const imageId = data.imageId;

  const body = imageId ? (
    // eslint-disable-next-line jsx-a11y/alt-text
    <img
      src={imageDisplayUrl(imageId)}
      alt="Source image"
      style={thumbStyle}
      data-testid="image-source-thumb"
    />
  ) : (
    <div style={placeholderStyle} data-testid="image-source-placeholder">
      No image configured
    </div>
  );

  const footer = imageId ? (
    <span style={{ fontFamily: 'ui-monospace, SFMono-Regular, Menlo, monospace', fontSize: 11, color: colors.textTertiaryStrong }}>
      {imageId.slice(0, 16)}…
    </span>
  ) : undefined;

  return (
    <BaseNode
      icon="🖼"
      subtitle="image-source"
      state={state}
      body={body}
      footer={footer}
      selected={selected}
      ariaLabel={`Image Source node, state: ${state}`}
      hasBreakpoint={data._hasBreakpoint}
      pausedAtBreakpoint={data._pausedAtBreakpoint}
    >
      <Handle type="source" position={Position.Right} id="out" style={handleStyle} />
    </BaseNode>
  );
}
