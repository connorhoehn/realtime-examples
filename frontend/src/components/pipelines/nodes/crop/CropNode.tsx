// frontend/src/components/pipelines/nodes/crop/CropNode.tsx
// DEPRECATED: re-imported from @connorhoehn/ui-components/pipelines after migration commit a8d6e21.
//
// Image crop node — crops a region from a source image using bbox coords
// pulled from pipeline context. Dispatched server-side by platform-api's
// CropStepHandler. Typically wired after a Scatter node to produce one
// cropped output image per detected region.
//
// Body: inline thumbnail of the first produced crop pulled from
// `liveStep.images[0]`. Falls back to a "No crop yet" placeholder.
// Footer: bbox coordinates when known from the step output.
//
// NOTE on scatter-arm awareness: useLatestStepForNode(id) looks up
// the bare nodeId key (e.g. 'crop'). In a scatter context, per-arm
// executions are keyed as 'crop:1', 'crop:2', etc. The hook will
// therefore return null for in-flight scatter arms until Phase 2
// ships virtual-children / arm-aware run projection.
// TODO: virtual-children in Phase 2 — expose first-found arm image
//       here by scanning 'crop:1'..'crop:N' step keys.

import { type CSSProperties } from 'react';
import { Handle, Position, type NodeProps, type Node } from '@xyflow/react';
import BaseNode, { type NodeExecutionState } from '../BaseNode';
import type { ImageCropNodeData } from '../../../../types/pipeline';
import { colors } from '../../../../constants/styles';
import { useLatestStepForNode } from '../../context/PipelineRunsContext';
import { imageDisplayUrl } from '../../../../lib/imageUpload';

type CropData = ImageCropNodeData & {
  _state?: NodeExecutionState;
  _hasBreakpoint?: boolean;
  _pausedAtBreakpoint?: boolean;
} & Record<string, unknown>;

type CropFlowNode = Node<CropData, 'image:crop'>;

const handleStyle: CSSProperties = {
  background: colors.borderEmphasis,
  width: 10,
  height: 10,
};

function formatBbox(
  bbox: { x: number; y: number; width: number; height: number } | undefined,
): string | null {
  if (!bbox) return null;
  const x2 = bbox.x + bbox.width;
  const y2 = bbox.y + bbox.height;
  return `[${bbox.x},${bbox.y} → ${x2},${y2}]`;
}

export default function CropNode(props: NodeProps<CropFlowNode>) {
  const { id, data, selected } = props;

  const liveStep = useLatestStepForNode(id);
  const liveState: NodeExecutionState | undefined =
    liveStep?.status === 'cancelled' ? 'failed' : (liveStep?.status as NodeExecutionState | undefined);
  const replayState = data._state && data._state !== 'idle' ? data._state : undefined;
  const state: NodeExecutionState = replayState ?? liveState ?? data._state ?? 'idle';

  // Pull first produced image from the step's images array (DC Phase 0).
  const firstImage = liveStep?.images?.[0] ?? null;

  // Pull bbox from the step output for the footer.
  type StepOutput = { bbox?: { x: number; y: number; width: number; height: number } } | undefined;
  const stepOutput = liveStep?.output as StepOutput;
  const bboxStr = formatBbox(firstImage?.bbox ?? stepOutput?.bbox);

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

  const body = firstImage ? (
    // eslint-disable-next-line jsx-a11y/alt-text
    <img
      src={imageDisplayUrl(firstImage.imageId)}
      alt="Crop output"
      style={thumbStyle}
      data-testid="crop-output-thumb"
    />
  ) : (
    <div style={placeholderStyle} data-testid="crop-placeholder">
      No crop yet
    </div>
  );

  const footer = bboxStr ? (
    <span
      style={{
        fontFamily: 'ui-monospace, SFMono-Regular, Menlo, monospace',
        fontSize: 11,
        color: colors.textTertiaryStrong,
      }}
      data-testid="crop-bbox-coords"
    >
      {bboxStr}
    </span>
  ) : undefined;

  const subtitle = 'image:crop';
  const ariaLabel = `Crop node, source: ${data.sourceImagePath ?? 'default'}, state: ${state}`;

  return (
    <BaseNode
      icon="✂"
      subtitle={subtitle}
      state={state}
      body={body}
      footer={footer}
      selected={selected}
      ariaLabel={ariaLabel}
      hasBreakpoint={data._hasBreakpoint}
      pausedAtBreakpoint={data._pausedAtBreakpoint}
    >
      <Handle type="target" position={Position.Left}  id="in"  style={handleStyle} />
      <Handle type="source" position={Position.Right} id="out" style={handleStyle} />
    </BaseNode>
  );
}
