// frontend/src/components/pipelines/nodes/variation/VariationNode.tsx
// DEPRECATED: re-imported from @connorhoehn/ui-components/pipelines after migration commit a8d6e21.
//
// image:variation node — Nova Canvas variation generation (always fan-out).
// Body shows variation count badge + first thumbnail when produced.

import { type CSSProperties } from 'react';
import { Handle, Position, type NodeProps, type Node } from '@xyflow/react';
import BaseNode, { type NodeExecutionState } from '../BaseNode';
import type { ImageVariationNodeData } from '../../../../types/pipeline';
import { colors } from '../../../../constants/styles';
import { useLatestStepForNode } from '../../context/PipelineRunsContext';
import { imageDisplayUrl } from '../../../../lib/imageUpload';

type VariationData = ImageVariationNodeData & {
  _state?: NodeExecutionState;
  _hasBreakpoint?: boolean;
  _pausedAtBreakpoint?: boolean;
} & Record<string, unknown>;

type VariationFlowNode = Node<VariationData, 'image:variation'>;

const handleStyle: CSSProperties = {
  background: colors.borderEmphasis,
  width: 10,
  height: 10,
};

const thumbStyle: CSSProperties = {
  width: '100%',
  height: 72,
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

export default function VariationNode(props: NodeProps<VariationFlowNode>) {
  const { id, data, selected } = props;

  const liveStep = useLatestStepForNode(id);
  const liveState: NodeExecutionState | undefined =
    liveStep?.status === 'cancelled' ? 'failed' : (liveStep?.status as NodeExecutionState | undefined);
  const replayState = data._state && data._state !== 'idle' ? data._state : undefined;
  const state: NodeExecutionState = replayState ?? liveState ?? data._state ?? 'idle';

  const firstImage = liveStep?.images?.[0] ?? null;
  const numVariations = data.numVariations ?? 1;

  const badge = (
    <span
      style={{
        display: 'inline-block',
        fontSize: 10,
        fontWeight: 600,
        background: colors.surfaceInset,
        border: `1px solid ${colors.border}`,
        borderRadius: 4,
        padding: '1px 6px',
        color: colors.textSecondary,
        marginBottom: 4,
      }}
    >
      ×{numVariations} variation{numVariations !== 1 ? 's' : ''}
    </span>
  );

  const body = (
    <div>
      {badge}
      {firstImage ? (
        // eslint-disable-next-line jsx-a11y/alt-text
        <img
          src={imageDisplayUrl(firstImage.imageId)}
          alt="Variation output"
          style={thumbStyle}
          data-testid="variation-output-thumb"
        />
      ) : (
        <div style={placeholderStyle} data-testid="variation-placeholder">
          Awaiting input
        </div>
      )}
    </div>
  );

  const footer = data.similarity != null ? (
    <span style={{ fontFamily: 'ui-monospace, SFMono-Regular, Menlo, monospace', fontSize: 11, color: colors.textTertiaryStrong }}>
      similarity {data.similarity}
    </span>
  ) : undefined;

  return (
    <BaseNode
      icon="⊞"
      subtitle="image:variation"
      state={state}
      body={body}
      footer={footer}
      selected={selected}
      ariaLabel={`Variation node, ${numVariations} variations, state: ${state}`}
      hasBreakpoint={data._hasBreakpoint}
      pausedAtBreakpoint={data._pausedAtBreakpoint}
    >
      <Handle type="target" position={Position.Left}  id="in"    style={handleStyle} />
      <Handle type="source" position={Position.Right} id="out"   style={handleStyle} />
      <Handle type="source" position={Position.Right} id="error" style={{ ...handleStyle, bottom: 8, top: 'auto' }} />
    </BaseNode>
  );
}
