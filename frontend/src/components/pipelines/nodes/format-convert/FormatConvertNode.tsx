// frontend/src/components/pipelines/nodes/format-convert/FormatConvertNode.tsx
// DEPRECATED: re-imported from @connorhoehn/ui-components/pipelines after migration commit a8d6e21.
//
// image:format-convert node — converts image format via sharp.
// Body shows format chip; thumbnail when produced.

import { type CSSProperties } from 'react';
import { Handle, Position, type NodeProps, type Node } from '@xyflow/react';
import BaseNode, { type NodeExecutionState } from '../BaseNode';
import type { ImageFormatConvertNodeData } from '../../../../types/pipeline';
import { colors } from '../../../../constants/styles';
import { useLatestStepForNode } from '../../context/PipelineRunsContext';
import { imageDisplayUrl } from '../../../../lib/imageUpload';

type FormatConvertData = ImageFormatConvertNodeData & {
  _state?: NodeExecutionState;
  _hasBreakpoint?: boolean;
  _pausedAtBreakpoint?: boolean;
} & Record<string, unknown>;

type FormatConvertFlowNode = Node<FormatConvertData, 'image:format-convert'>;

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

function formatChipLabel(data: ImageFormatConvertNodeData): string {
  const fmt = data.format?.toUpperCase() ?? '?';
  const quality = data.lossless ? 'lossless' : data.quality != null ? `q${data.quality}` : '';
  return quality ? `${fmt} ${quality}` : fmt;
}

export default function FormatConvertNode(props: NodeProps<FormatConvertFlowNode>) {
  const { id, data, selected } = props;

  const liveStep = useLatestStepForNode(id);
  const liveState: NodeExecutionState | undefined =
    liveStep?.status === 'cancelled' ? 'failed' : (liveStep?.status as NodeExecutionState | undefined);
  const replayState = data._state && data._state !== 'idle' ? data._state : undefined;
  const state: NodeExecutionState = replayState ?? liveState ?? data._state ?? 'idle';

  const firstImage = liveStep?.images?.[0] ?? null;
  const chipLabel = data.format ? formatChipLabel(data) : null;

  const body = firstImage ? (
    // eslint-disable-next-line jsx-a11y/alt-text
    <img
      src={imageDisplayUrl(firstImage.imageId)}
      alt="Format convert output"
      style={thumbStyle}
      data-testid="format-convert-output-thumb"
    />
  ) : (
    <div style={placeholderStyle} data-testid="format-convert-placeholder">
      {chipLabel ?? 'No format set'}
    </div>
  );

  const footer = chipLabel ? (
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
      {chipLabel}
    </span>
  ) : undefined;

  return (
    <BaseNode
      icon="⇌"
      subtitle="image:format-convert"
      state={state}
      body={body}
      footer={footer}
      selected={selected}
      ariaLabel={`Format Convert node, format: ${data.format ?? 'unset'}, state: ${state}`}
      hasBreakpoint={data._hasBreakpoint}
      pausedAtBreakpoint={data._pausedAtBreakpoint}
    >
      <Handle type="target" position={Position.Left}  id="in"    style={handleStyle} />
      <Handle type="source" position={Position.Right} id="out"   style={handleStyle} />
      <Handle type="source" position={Position.Right} id="error" style={{ ...handleStyle, bottom: 8, top: 'auto' }} />
    </BaseNode>
  );
}
