// frontend/src/components/pipelines/nodes/vision/VisionNode.tsx
// DEPRECATED: re-imported from @connorhoehn/ui-components/pipelines after migration commit a8d6e21.
//
// Vision node — 1 input (`in`), 1 output (`out`). Subtitle is the model;
// body shows a peek at the user prompt template; footer is an expandable
// streaming-response preview that mirrors the LLMNode treatment.
//
// Dispatched server-side by platform-api's `VisionStepHandler`
// (registered under the `image:vision-analyze` key in DC-21
// customStepHandlers). The runs context folds the per-token
// `pipeline:image:vision:token` events into `step.vision.response` so
// the footer animates live as the CLI streams tokens.

import { memo, useState, type CSSProperties } from 'react';
import { Handle, Position, type NodeProps, type Node } from '@xyflow/react';
import BaseNode, { type NodeExecutionState } from '../BaseNode';
import type { ImageVisionAnalyzeNodeData } from '../../../../types/pipeline';
import { colors } from '../../../../constants/styles';
import { useRetryFromStep, useLatestStepForNode } from '../../context/PipelineRunsContext';
import { imageDisplayUrl } from '../../../../lib/imageUpload';

type VisionData = ImageVisionAnalyzeNodeData & {
  _state?: NodeExecutionState;
  _hasBreakpoint?: boolean;
  _pausedAtBreakpoint?: boolean;
} & Record<string, unknown>;

type VisionFlowNode = Node<VisionData, 'image:vision-analyze'>;

interface VisionFooterInfo {
  response: string;
  tokensIn?: number;
  tokensOut?: number;
  streaming: boolean;
  awaiting: boolean;
  failure?: { reason: string; error: string };
  /** When known, drives the in-footer thumbnail preview. */
  imageId?: string;
  /** Surfaces once the analyzed event lands; rendered as "$0.003" on the footer. */
  costUsd?: number;
  /** Wave 11.8: retry handler surfaced on failure rows. */
  onRetry?: () => void;
}

function formatCost(usd: number): string {
  if (usd === 0) return '$0';
  if (usd < 0.001) return '<$0.001';
  if (usd < 1) return `$${usd.toFixed(3)}`;
  return `$${usd.toFixed(2)}`;
}

function previewPrompt(template: string): string {
  if (!template || template.trim().length === 0) return 'Not configured';
  const lines = template.split('\n').slice(0, 2);
  const out = lines.join(' ').trim();
  return out.length > 120 ? `${out.slice(0, 117)}…` : out;
}

const VisionResponseFooter = memo(function VisionResponseFooter({ info }: { info: VisionFooterInfo }) {
  const [open, setOpen] = useState(false);

  const toggleBtn: CSSProperties = {
    background: 'transparent', border: 'none', padding: 0, cursor: 'pointer',
    fontFamily: 'inherit', fontSize: 12, color: colors.textSecondary,
    fontWeight: 500, textAlign: 'left',
  };

  const tokensLabel: CSSProperties = {
    marginLeft: 6, fontSize: 11, color: colors.textTertiaryStrong,
  };

  const bodyStyle: CSSProperties = {
    marginTop: 4,
    fontFamily: 'ui-monospace, SFMono-Regular, Menlo, monospace',
    fontSize: 11, lineHeight: 1.4,
    color: colors.textPrimary,
    whiteSpace: 'pre-wrap',
    wordBreak: 'break-word',
    maxHeight: open ? 'none' : '1.4em',
    overflow: 'hidden',
  };

  // sr-only style: visually hidden but readable by screen readers
  const srOnlyStyle: CSSProperties = {
    position: 'absolute', width: 1, height: 1, padding: 0,
    margin: -1, overflow: 'hidden', clip: 'rect(0,0,0,0)',
    whiteSpace: 'nowrap', border: 0,
  };

  const retryBtnStyle: CSSProperties = {
    marginLeft: 8,
    background: 'transparent',
    border: `1px solid ${colors.borderEmphasis}`,
    borderRadius: 4,
    padding: '1px 6px',
    fontSize: 11,
    cursor: 'pointer',
    color: colors.textSecondary,
    fontFamily: 'inherit',
  };

  if (info.failure) {
    const isRefusal = info.failure.reason === 'refusal';
    return (
      <div>
        {/* Wave 12 live region */}
        <output aria-live="polite" style={srOnlyStyle}>
          {isRefusal ? 'Content policy refusal' : `Failure: ${info.failure.reason}`}
        </output>
        <div style={{ display: 'flex', alignItems: 'flex-start', gap: 4 }}>
          <span style={{ ...toggleBtn, color: colors.state.failed }}>
            {isRefusal ? '✕ Content policy refusal' : `✕ ${info.failure.reason}`}
          </span>
          {/* Wave 11.8: Retry button on every failure */}
          {info.onRetry && (
            <button type="button" onClick={info.onRetry} style={retryBtnStyle} title="Retry this step">
              Retry ↺
            </button>
          )}
        </div>
        <div style={{ ...bodyStyle, color: colors.textSecondary }}>
          {info.failure.error}
        </div>
      </div>
    );
  }

  const text = open
    ? info.response
    : info.response.length > 60 ? `${info.response.slice(0, 60)}…` : info.response;

  const showTokens = info.tokensIn != null || info.tokensOut != null;
  const isCompleted = !info.streaming && !info.awaiting && info.response.length > 0;

  // Wave 11.12: current status string for live region
  const liveStatus = info.awaiting
    ? 'Vision: waiting for first token'
    : info.streaming
      ? 'Vision: streaming response'
      : isCompleted
        ? 'Vision: completed'
        : '';

  const thumbStyle: CSSProperties = {
    marginTop: 6,
    width: open ? 160 : 56,
    height: open ? 120 : 56,
    objectFit: 'cover',
    borderRadius: 4,
    border: `1px solid ${colors.border}`,
    background: colors.surfaceInset,
    cursor: 'zoom-in',
    display: 'block',
  };

  return (
    <div>
      {/* Wave 12: live region for screen readers */}
      <output aria-live="polite" style={srOnlyStyle}>{liveStatus}</output>
      <button type="button" onClick={() => setOpen((v) => !v)} style={toggleBtn}>
        {open ? '▾' : '▸'} {info.streaming ? 'Streaming' : 'Response'}
        {/* Wave 11.2: cost-first order */}
        {typeof info.costUsd === 'number' && (
          <span style={tokensLabel} data-testid="vision-cost" title="Cost based on model usage rate">
            · {formatCost(info.costUsd)}
          </span>
        )}
        {showTokens && (
          <span style={tokensLabel}>
            {' '}· {info.tokensIn ?? 0} → {info.tokensOut ?? 0} tokens
          </span>
        )}
        {info.awaiting && (
          <span
            style={{ ...tokensLabel, color: colors.state.running }}
            data-testid="vision-awaiting"
            title="Vision call sent — waiting for the first token"
          >
            · waiting…
          </span>
        )}
        {info.streaming && !info.awaiting && (
          <span style={tokensLabel}>· streaming…</span>
        )}
      </button>
      {/* Wave 11.3: "Run with new image" link when completed + imageId known */}
      {isCompleted && info.imageId && (
        <button
          type="button"
          onClick={() => window.dispatchEvent(new CustomEvent('pipeline:open-run-modal'))}
          style={{
            marginTop: 4,
            display: 'block',
            background: 'transparent',
            border: 'none',
            padding: 0,
            cursor: 'pointer',
            fontSize: 11,
            color: colors.primary,
            fontFamily: 'inherit',
            textDecoration: 'underline',
          }}
        >
          Run with new image →
        </button>
      )}
      {info.imageId && (
        // Inline thumb so the user can confirm at-a-glance which image
        // this step is analyzing. Toggles size with the response collapse
        // so it doesn't crowd the canvas when collapsed.
        // eslint-disable-next-line jsx-a11y/alt-text
        <img
          src={imageDisplayUrl(info.imageId)}
          alt="Vision input"
          style={thumbStyle}
          data-testid="vision-input-thumb"
        />
      )}
      <div
        style={{
          ...bodyStyle,
          display: open ? '-webkit-box' : 'block',
          WebkitLineClamp: open ? 6 : undefined,
          WebkitBoxOrient: open ? ('vertical' as const) : undefined,
        }}
      >
        {text}
      </div>
    </div>
  );
});

export default function VisionNode(props: NodeProps<VisionFlowNode>) {
  const { id, data, selected } = props;

  const liveStep = useLatestStepForNode(id);
  const liveState: NodeExecutionState | undefined =
    liveStep?.status === 'cancelled' ? 'failed' : (liveStep?.status as NodeExecutionState | undefined);
  const replayState = data._state && data._state !== 'idle' ? data._state : undefined;
  const state: NodeExecutionState = replayState ?? liveState ?? data._state ?? 'idle';

  const retry = useRetryFromStep();
  const onRetry = state === 'failed' ? () => retry(id) : undefined;

  const body = (
    <span style={{ fontStyle: 'italic' }}>
      {previewPrompt(data.userPrompt)}
    </span>
  );

  // Translate the runs-context vision slot into a footer-shape.
  // `awaiting` = started fired but no tokens yet; `streaming` = tokens
  // arriving while the step is still running. Both clear after analyzed.
  const liveVision = liveStep?.vision;
  const isStreaming =
    state === 'running' && liveVision !== undefined && liveVision.tokensSeen > 0 && !liveVision.analyzed;
  const isAwaiting =
    state === 'running' && liveVision !== undefined && liveVision.tokensSeen === 0 && !liveVision.failure;
  const footerInfo: VisionFooterInfo | undefined = liveVision
    ? {
        response: liveVision.response,
        tokensIn: liveVision.tokensIn,
        tokensOut: liveVision.tokensOut,
        streaming: isStreaming,
        awaiting: isAwaiting,
        ...(liveVision.failure ? { failure: liveVision.failure } : {}),
        ...(liveVision.imageId ? { imageId: liveVision.imageId } : {}),
        ...(typeof liveVision.costUsd === 'number' ? { costUsd: liveVision.costUsd } : {}),
        ...(onRetry ? { onRetry } : {}),
      }
    : undefined;
  const footer = footerInfo ? <VisionResponseFooter info={footerInfo} /> : undefined;

  const targetHandleStyle: CSSProperties = {
    background: colors.borderEmphasis, width: 10, height: 10,
  };
  const sourceHandleStyle: CSSProperties = {
    background: colors.borderEmphasis, width: 10, height: 10,
  };

  const subtitle = data.model || 'claude-sonnet-4-6';
  const mode = data.outputSchema ? 'extract' : 'caption';
  const ariaLabel = `Vision node, model ${subtitle}, mode ${mode}, state: ${state}`;

  return (
    <BaseNode
      icon="📷"
      subtitle={`${subtitle} · ${mode}`}
      state={state}
      body={body}
      footer={footer}
      selected={selected}
      onRetry={onRetry}
      ariaLabel={ariaLabel}
      hasBreakpoint={data._hasBreakpoint}
      pausedAtBreakpoint={data._pausedAtBreakpoint}
    >
      <Handle type="target" position={Position.Left}  id="in"  style={targetHandleStyle} />
      <Handle type="source" position={Position.Right} id="out" style={sourceHandleStyle} />
    </BaseNode>
  );
}
