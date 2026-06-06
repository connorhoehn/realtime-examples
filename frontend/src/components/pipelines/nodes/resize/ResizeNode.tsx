// frontend/src/components/pipelines/nodes/resize/ResizeNode.tsx
// DEPRECATED: re-imported from @connorhoehn/ui-components/pipelines after migration commit a8d6e21.
// This local copy is no longer used by the registry (nodes/index.ts). Safe to delete once
// any direct imports in the codebase are removed.
//
// image:resize node — resizes an image via sharp.resize().
// Body shows target dimensions once configured; inline thumbnail when produced.

import { type CSSProperties } from 'react';
import { Handle, Position, type NodeProps, type Node } from '@xyflow/react';
import BaseNode, { type NodeExecutionState } from '../BaseNode';
import type { ImageResizeNodeData } from '../../../../types/pipeline';
import { colors } from '../../../../constants/styles';
import { useLatestStepForNode } from '../../context/PipelineRunsContext';
import { imageDisplayUrl } from '../../../../lib/imageUpload';

type ResizeData = ImageResizeNodeData & {
  _state?: NodeExecutionState;
  _hasBreakpoint?: boolean;
  _pausedAtBreakpoint?: boolean;
} & Record<string, unknown>;

type ResizeFlowNode = Node<ResizeData, 'image:resize'>;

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

export default function ResizeNode(props: NodeProps<ResizeFlowNode>) {
  const { id, data, selected } = props;

  const liveStep = useLatestStepForNode(id);
  const liveState: NodeExecutionState | undefined =
    liveStep?.status === 'cancelled' ? 'failed' : (liveStep?.status as NodeExecutionState | undefined);
  const replayState = data._state && data._state !== 'idle' ? data._state : undefined;
  const state: NodeExecutionState = replayState ?? liveState ?? data._state ?? 'idle';

  const firstImage = liveStep?.images?.[0] ?? null;

  const dimsLabel = data.width != null && data.height != null
    ? `→ ${data.width}×${data.height}`
    : data.width != null
      ? `→ ${data.width}w`
      : data.height != null
        ? `→ ${data.height}h`
        : null;

  const body = firstImage ? (
    // eslint-disable-next-line jsx-a11y/alt-text
    <img
      src={imageDisplayUrl(firstImage.imageId)}
      alt="Resize output"
      style={thumbStyle}
      data-testid="resize-output-thumb"
    />
  ) : (
    <div style={placeholderStyle} data-testid="resize-placeholder">
      {dimsLabel ?? 'No image yet'}
    </div>
  );

  const footer = dimsLabel ? (
    <span style={{ fontFamily: 'ui-monospace, SFMono-Regular, Menlo, monospace', fontSize: 11, color: colors.textTertiaryStrong }}>
      {dimsLabel}{data.fit ? ` · ${data.fit}` : ''}
    </span>
  ) : undefined;

  return (
    <BaseNode
      icon="⤢"
      subtitle="image:resize"
      state={state}
      body={body}
      footer={footer}
      selected={selected}
      ariaLabel={`Resize node, state: ${state}`}
      hasBreakpoint={data._hasBreakpoint}
      pausedAtBreakpoint={data._pausedAtBreakpoint}
    >
      <Handle type="target" position={Position.Left}  id="in"    style={handleStyle} />
      <Handle type="source" position={Position.Right} id="out"   style={handleStyle} />
      <Handle type="source" position={Position.Right} id="error" style={{ ...handleStyle, bottom: 8, top: 'auto' }} />
    </BaseNode>
  );
}
