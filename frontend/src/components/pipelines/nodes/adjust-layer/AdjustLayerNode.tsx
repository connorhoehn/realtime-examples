// frontend/src/components/pipelines/nodes/adjust-layer/AdjustLayerNode.tsx
// DEPRECATED: re-imported from @connorhoehn/ui-components/pipelines after migration commit a8d6e21.
//
// Layered image adjustment node — applies a composable stack of colour/filter
// operations to a source image. Dispatched server-side by platform-api's
// AdjustLayerStepHandler.
//
// Body: rendered thumbnail when produced; otherwise a compact list of layer
// chips showing the configured operations.
// Footer: layer count.
// Icon: 𝍩 (stacked layers).

import { type CSSProperties } from 'react';
import { Handle, Position, type NodeProps, type Node } from '@xyflow/react';
import BaseNode, { type NodeExecutionState } from '../BaseNode';
import type { ImageAdjustLayerNodeData, AdjustLayer } from '../../../../types/pipeline';
import { colors } from '../../../../constants/styles';
import { useLatestStepForNode } from '../../context/PipelineRunsContext';
import { imageDisplayUrl } from '../../../../lib/imageUpload';

type AdjustLayerData = ImageAdjustLayerNodeData & {
  _state?: NodeExecutionState;
  _hasBreakpoint?: boolean;
  _pausedAtBreakpoint?: boolean;
} & Record<string, unknown>;

type AdjustLayerFlowNode = Node<AdjustLayerData, 'image:adjust-layer'>;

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
  borderRadius: 4,
  border: `1px dashed ${colors.border}`,
  background: colors.surfaceInset,
  padding: 6,
  display: 'flex',
  flexWrap: 'wrap',
  gap: 4,
  minHeight: 32,
};

const emptyPlaceholderStyle: CSSProperties = {
  ...placeholderStyle,
  alignItems: 'center',
  justifyContent: 'center',
  fontSize: 11,
  color: colors.textTertiaryStrong,
};

const chipInlineStyle: CSSProperties = {
  fontSize: 10,
  fontFamily: 'ui-monospace, SFMono-Regular, Menlo, monospace',
  background: colors.surfaceHover,
  border: `1px solid ${colors.border}`,
  color: colors.textSecondary,
  borderRadius: 4,
  padding: '1px 5px',
};

function layerLabel(layer: AdjustLayer): string {
  switch (layer.kind) {
    case 'brightness': return `brightness ${layer.value}`;
    case 'contrast':   return `contrast ${layer.value}`;
    case 'saturation': return `sat ${layer.value}`;
    case 'hue':        return `hue ${layer.degrees}°`;
    case 'blur':       return `blur ${layer.radiusPx}px`;
  }
}

export default function AdjustLayerNode(props: NodeProps<AdjustLayerFlowNode>) {
  const { id, data, selected } = props;

  const liveStep = useLatestStepForNode(id);
  const liveState: NodeExecutionState | undefined =
    liveStep?.status === 'cancelled' ? 'failed' : (liveStep?.status as NodeExecutionState | undefined);
  const replayState = data._state && data._state !== 'idle' ? data._state : undefined;
  const state: NodeExecutionState = replayState ?? liveState ?? data._state ?? 'idle';

  const producedImage = liveStep?.images?.[0] ?? null;
  const layers = data.layers ?? [];

  const body = producedImage ? (
    // eslint-disable-next-line jsx-a11y/alt-text
    <img
      src={imageDisplayUrl(producedImage.imageId)}
      alt="Adjust output"
      style={thumbStyle}
      data-testid="adjust-layer-output-thumb"
    />
  ) : layers.length > 0 ? (
    <div style={placeholderStyle} data-testid="adjust-layer-chips">
      {layers.map((layer, idx) => (
        <span key={idx} style={chipInlineStyle}>
          {layerLabel(layer)}
        </span>
      ))}
    </div>
  ) : (
    <div style={emptyPlaceholderStyle} data-testid="adjust-layer-placeholder">
      Awaiting input
    </div>
  );

  const footer = (
    <span
      style={{ fontSize: 11, color: colors.textTertiaryStrong }}
      data-testid="adjust-layer-footer"
    >
      {layers.length} layer{layers.length === 1 ? '' : 's'}
    </span>
  );

  const subtitle = 'image:adjust-layer';
  const ariaLabel = `Adjust Layer node, ${layers.length} layer${layers.length === 1 ? '' : 's'}, state: ${state}`;

  return (
    <BaseNode
      icon="𝍩"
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
