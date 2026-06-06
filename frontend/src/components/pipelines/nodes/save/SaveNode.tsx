// frontend/src/components/pipelines/nodes/save/SaveNode.tsx
//
// Image save node — writes a produced image to a named file in the artifact
// store. Dispatched server-side by platform-api's SaveStepHandler.
//
// TODO: delete after ui-components SDK swap stabilises.
// The registry (nodes/index.ts) now imports SaveNode from
// @connorhoehn/ui-components/pipelines. This local copy is the backup.
//
// Body: produced thumbnail + filename badge when resolved. Falls back to
// placeholder.
// Footer: filename template summary.
// Icon: ⬇ (save/download).

import { type CSSProperties } from 'react';
import { Handle, Position, type NodeProps, type Node } from '@xyflow/react';
import BaseNode, { type NodeExecutionState } from '../BaseNode';
import type { ImageSaveNodeData } from '../../../../types/pipeline';
import { colors } from '../../../../constants/styles';
import { useLatestStepForNode } from '../../context/PipelineRunsContext';
import { imageDisplayUrl } from '../../../../lib/imageUpload';

type SaveData = ImageSaveNodeData & {
  _state?: NodeExecutionState;
  _hasBreakpoint?: boolean;
  _pausedAtBreakpoint?: boolean;
} & Record<string, unknown>;

type SaveFlowNode = Node<SaveData, 'image:save'>;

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

const filenameBadgeStyle: CSSProperties = {
  marginTop: 4,
  fontSize: 10,
  fontFamily: 'ui-monospace, SFMono-Regular, Menlo, monospace',
  color: colors.textTertiaryStrong,
  overflow: 'hidden',
  textOverflow: 'ellipsis',
  whiteSpace: 'nowrap',
};

export default function SaveNode(props: NodeProps<SaveFlowNode>) {
  const { id, data, selected } = props;

  const liveStep = useLatestStepForNode(id);
  const liveState: NodeExecutionState | undefined =
    liveStep?.status === 'cancelled' ? 'failed' : (liveStep?.status as NodeExecutionState | undefined);
  const replayState = data._state && data._state !== 'idle' ? data._state : undefined;
  const state: NodeExecutionState = replayState ?? liveState ?? data._state ?? 'idle';

  const producedImage = liveStep?.images?.[0] ?? null;

  // The step output may carry the resolved filename.
  type StepOutput = { filename?: string } | undefined;
  const stepOutput = liveStep?.output as StepOutput;
  const resolvedFilename = stepOutput?.filename ?? null;

  const body = producedImage ? (
    <div>
      {/* eslint-disable-next-line jsx-a11y/alt-text */}
      <img
        src={imageDisplayUrl(producedImage.imageId)}
        alt="Saved image"
        style={thumbStyle}
        data-testid="save-output-thumb"
      />
      {resolvedFilename && (
        <div style={filenameBadgeStyle} data-testid="save-filename-badge" title={resolvedFilename}>
          {resolvedFilename}
        </div>
      )}
    </div>
  ) : (
    <div style={placeholderStyle} data-testid="save-placeholder">
      Awaiting input
    </div>
  );

  const template = data.filenameTemplate ?? 'crop-{{scatter.index}}.png';
  const truncated = template.length > 28 ? `${template.slice(0, 25)}…` : template;

  const footer = (
    <span
      style={{
        fontFamily: 'ui-monospace, SFMono-Regular, Menlo, monospace',
        fontSize: 11,
        color: colors.textTertiaryStrong,
      }}
      data-testid="save-footer"
      title={template}
    >
      {truncated}
    </span>
  );

  const subtitle = 'image:save';
  const ariaLabel = `Save node, template: ${template}, state: ${state}`;

  return (
    <BaseNode
      icon="⬇"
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
