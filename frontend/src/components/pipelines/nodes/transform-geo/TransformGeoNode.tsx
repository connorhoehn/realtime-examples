// frontend/src/components/pipelines/nodes/transform-geo/TransformGeoNode.tsx
// DEPRECATED: re-imported from @connorhoehn/ui-components/pipelines after migration commit a8d6e21.
//
// image:transform node — applies a chain of geometric ops (rotate / flip / flop).
// Body lists the ops in order once configured; thumbnail when image produced.

import { type CSSProperties } from 'react';
import { Handle, Position, type NodeProps, type Node } from '@xyflow/react';
import BaseNode, { type NodeExecutionState } from '../BaseNode';
import type { ImageTransformNodeData, GeometricOp } from '../../../../types/pipeline';
import { colors } from '../../../../constants/styles';
import { useLatestStepForNode } from '../../context/PipelineRunsContext';
import { imageDisplayUrl } from '../../../../lib/imageUpload';

type TransformGeoData = ImageTransformNodeData & {
  _state?: NodeExecutionState;
  _hasBreakpoint?: boolean;
  _pausedAtBreakpoint?: boolean;
} & Record<string, unknown>;

type TransformGeoFlowNode = Node<TransformGeoData, 'image:transform'>;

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

function opLabel(op: GeometricOp): string {
  switch (op.op) {
    case 'rotate': return `rotate ${op.degrees}°`;
    case 'flip':   return 'flip ↕';
    case 'flop':   return 'flop ↔';
  }
}

export default function TransformGeoNode(props: NodeProps<TransformGeoFlowNode>) {
  const { id, data, selected } = props;

  const liveStep = useLatestStepForNode(id);
  const liveState: NodeExecutionState | undefined =
    liveStep?.status === 'cancelled' ? 'failed' : (liveStep?.status as NodeExecutionState | undefined);
  const replayState = data._state && data._state !== 'idle' ? data._state : undefined;
  const state: NodeExecutionState = replayState ?? liveState ?? data._state ?? 'idle';

  const firstImage = liveStep?.images?.[0] ?? null;
  const ops = data.operations ?? [];

  const opsPreview = ops.length > 0
    ? ops.map(opLabel).join('  ›  ')
    : null;

  const body = firstImage ? (
    // eslint-disable-next-line jsx-a11y/alt-text
    <img
      src={imageDisplayUrl(firstImage.imageId)}
      alt="Transform output"
      style={thumbStyle}
      data-testid="transform-geo-output-thumb"
    />
  ) : (
    <div style={placeholderStyle} data-testid="transform-geo-placeholder">
      {opsPreview ?? 'No ops configured'}
    </div>
  );

  const footer = opsPreview ? (
    <span style={{ fontFamily: 'ui-monospace, SFMono-Regular, Menlo, monospace', fontSize: 11, color: colors.textTertiaryStrong }}>
      {opsPreview}
    </span>
  ) : undefined;

  return (
    <BaseNode
      icon="↻"
      subtitle="image:transform"
      state={state}
      body={body}
      footer={footer}
      selected={selected}
      ariaLabel={`Transform node, ops: ${ops.length}, state: ${state}`}
      hasBreakpoint={data._hasBreakpoint}
      pausedAtBreakpoint={data._pausedAtBreakpoint}
    >
      <Handle type="target" position={Position.Left}  id="in"    style={handleStyle} />
      <Handle type="source" position={Position.Right} id="out"   style={handleStyle} />
      <Handle type="source" position={Position.Right} id="error" style={{ ...handleStyle, bottom: 8, top: 'auto' }} />
    </BaseNode>
  );
}
