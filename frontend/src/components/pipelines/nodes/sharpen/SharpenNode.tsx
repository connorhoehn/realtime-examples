// frontend/src/components/pipelines/nodes/sharpen/SharpenNode.tsx
// DEPRECATED: re-imported from @connorhoehn/ui-components/pipelines after migration commit a8d6e21.
//
// image:sharpen node — sharpens image via sharp unsharp mask.
// Body shows sigma chip; thumbnail when produced.

import { type CSSProperties } from 'react';
import { Handle, Position, type NodeProps, type Node } from '@xyflow/react';
import BaseNode, { type NodeExecutionState } from '../BaseNode';
import type { ImageSharpenNodeData } from '../../../../types/pipeline';
import { colors } from '../../../../constants/styles';
import { useLatestStepForNode } from '../../context/PipelineRunsContext';
import { imageDisplayUrl } from '../../../../lib/imageUpload';

type SharpenData = ImageSharpenNodeData & {
  _state?: NodeExecutionState;
  _hasBreakpoint?: boolean;
  _pausedAtBreakpoint?: boolean;
} & Record<string, unknown>;

type SharpenFlowNode = Node<SharpenData, 'image:sharpen'>;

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

export default function SharpenNode(props: NodeProps<SharpenFlowNode>) {
  const { id, data, selected } = props;

  const liveStep = useLatestStepForNode(id);
  const liveState: NodeExecutionState | undefined =
    liveStep?.status === 'cancelled' ? 'failed' : (liveStep?.status as NodeExecutionState | undefined);
  const replayState = data._state && data._state !== 'idle' ? data._state : undefined;
  const state: NodeExecutionState = replayState ?? liveState ?? data._state ?? 'idle';

  const firstImage = liveStep?.images?.[0] ?? null;
  const sigmaLabel = data.sigma != null ? `σ ${data.sigma}` : null;

  const body = firstImage ? (
    // eslint-disable-next-line jsx-a11y/alt-text
    <img
      src={imageDisplayUrl(firstImage.imageId)}
      alt="Sharpen output"
      style={thumbStyle}
      data-testid="sharpen-output-thumb"
    />
  ) : (
    <div style={placeholderStyle} data-testid="sharpen-placeholder">
      {sigmaLabel ?? 'Sharpen (default σ)'}
    </div>
  );

  const footer = sigmaLabel ? (
    <span
      style={{
        fontFamily: 'ui-monospace, SFMono-Regular, Menlo, monospace',
        fontSize: 11,
        background: colors.surfaceInset,
        border: `1px solid ${colors.border}`,
        borderRadius: 4,
        padding: '1px 6px',
        color: colors.textSecondary,
      }}
    >
      {sigmaLabel}
    </span>
  ) : undefined;

  return (
    <BaseNode
      icon="◈"
      subtitle="image:sharpen"
      state={state}
      body={body}
      footer={footer}
      selected={selected}
      ariaLabel={`Sharpen node, sigma: ${data.sigma ?? 'default'}, state: ${state}`}
      hasBreakpoint={data._hasBreakpoint}
      pausedAtBreakpoint={data._pausedAtBreakpoint}
    >
      <Handle type="target" position={Position.Left}  id="in"    style={handleStyle} />
      <Handle type="source" position={Position.Right} id="out"   style={handleStyle} />
      <Handle type="source" position={Position.Right} id="error" style={{ ...handleStyle, bottom: 8, top: 'auto' }} />
    </BaseNode>
  );
}
