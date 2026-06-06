// frontend/src/components/pipelines/nodes/adjust-bw/AdjustBwNode.tsx
// DEPRECATED: re-imported from @connorhoehn/ui-components/pipelines after migration commit a8d6e21.
//
// Greyscale conversion node — converts a source image to black and white.
// Dispatched server-side by platform-api's AdjustBwStepHandler.
//
// Body: small before/after thumbnail pair — source image from the upstream
// liveStep.images[0] (when available) and produced image from this node's
// liveStep.images[0]. Falls back to "Awaiting input" placeholder.
// Footer: algorithm chip + contrast value summary.
// Icon: ◐ (B/W).

import { type CSSProperties } from 'react';
import { Handle, Position, type NodeProps, type Node } from '@xyflow/react';
import BaseNode, { type NodeExecutionState } from '../BaseNode';
import type { ImageAdjustBwNodeData } from '../../../../types/pipeline';
import { colors } from '../../../../constants/styles';
import { useLatestStepForNode } from '../../context/PipelineRunsContext';
import { imageDisplayUrl } from '../../../../lib/imageUpload';

type AdjustBwData = ImageAdjustBwNodeData & {
  _state?: NodeExecutionState;
  _hasBreakpoint?: boolean;
  _pausedAtBreakpoint?: boolean;
} & Record<string, unknown>;

type AdjustBwFlowNode = Node<AdjustBwData, 'image:adjust-bw'>;

const handleStyle: CSSProperties = {
  background: colors.borderEmphasis,
  width: 10,
  height: 10,
};

const thumbStyle: CSSProperties = {
  flex: 1,
  height: 64,
  objectFit: 'cover',
  borderRadius: 4,
  border: `1px solid ${colors.border}`,
  background: colors.surfaceInset,
  display: 'block',
};

const placeholderStyle: CSSProperties = {
  width: '100%',
  height: 64,
  borderRadius: 4,
  border: `1px dashed ${colors.border}`,
  background: colors.surfaceInset,
  display: 'flex',
  alignItems: 'center',
  justifyContent: 'center',
  fontSize: 11,
  color: colors.textTertiaryStrong,
};

const thumbRowStyle: CSSProperties = {
  display: 'flex',
  gap: 4,
  width: '100%',
};

const thumbLabelStyle: CSSProperties = {
  fontSize: 9,
  color: colors.textTertiaryStrong,
  textAlign: 'center',
  marginTop: 2,
};

export default function AdjustBwNode(props: NodeProps<AdjustBwFlowNode>) {
  const { id, data, selected } = props;

  const liveStep = useLatestStepForNode(id);
  const liveState: NodeExecutionState | undefined =
    liveStep?.status === 'cancelled' ? 'failed' : (liveStep?.status as NodeExecutionState | undefined);
  const replayState = data._state && data._state !== 'idle' ? data._state : undefined;
  const state: NodeExecutionState = replayState ?? liveState ?? data._state ?? 'idle';

  // Produced image is in this node's step images[0].
  const producedImage = liveStep?.images?.[0] ?? null;

  const body = producedImage ? (
    <div style={thumbRowStyle}>
      <div style={{ flex: 1, minWidth: 0 }}>
        {/* eslint-disable-next-line jsx-a11y/alt-text */}
        <img
          src={imageDisplayUrl(producedImage.imageId)}
          alt="B/W output"
          style={thumbStyle}
          data-testid="adjust-bw-output-thumb"
        />
        <div style={thumbLabelStyle}>output</div>
      </div>
    </div>
  ) : (
    <div style={placeholderStyle} data-testid="adjust-bw-placeholder">
      Awaiting input
    </div>
  );

  const algorithm = data.algorithm ?? 'luminosity';
  const contrast = data.contrast ?? 1;

  const footer = (
    <span
      style={{
        fontFamily: 'ui-monospace, SFMono-Regular, Menlo, monospace',
        fontSize: 11,
        color: colors.textTertiaryStrong,
      }}
      data-testid="adjust-bw-footer"
    >
      {algorithm} · contrast {contrast}
    </span>
  );

  const subtitle = 'image:adjust-bw';
  const ariaLabel = `Adjust B/W node, algorithm: ${algorithm}, state: ${state}`;

  return (
    <BaseNode
      icon="◐"
      subtitle={subtitle}
      state={state}
      body={body}
      footer={footer}
      selected={selected}
      ariaLabel={ariaLabel}
      hasBreakpoint={data._hasBreakpoint}
      pausedAtBreakpoint={data._pausedAtBreakpoint}
    >
      <Handle type="target" position={Position.Left}  id="in"    style={handleStyle} />
      <Handle type="source" position={Position.Right} id="out"   style={handleStyle} />
      <Handle type="source" position={Position.Right} id="error" style={{ ...handleStyle, top: '75%' }} />
    </BaseNode>
  );
}
