// frontend/src/components/pipelines/canvas/ErrorOverlay.tsx
//
// Error drill-down overlay for failed pipeline nodes. When a run fails, this
// popover anchors near the failed node on the canvas showing error details:
// category badge, error message, failed nodeId, optional collapsible stack
// trace, "Copy error details" and "Retry from here" actions.

import { useState, useCallback, type CSSProperties } from 'react';
import {
  Button,
  Card,
  Chip,
  CodeBlock,
  IconButton,
  Inline,
  Stack,
  type ChipTone,
} from '@connorhoehn/ui-components/shared';
import type { ErrorCategory, PipelineRunError } from '../../../types/pipeline';

// ---------------------------------------------------------------------------
// Props
// ---------------------------------------------------------------------------

export interface ErrorOverlayProps {
  error: PipelineRunError;
  /** Screen-space coordinates to anchor the popover near the failed node. */
  anchor: { x: number; y: number };
  onDismiss: () => void;
  onRetry?: () => void;
}

// ---------------------------------------------------------------------------
// Category badge tone mapping
// ---------------------------------------------------------------------------

// LLM failures read as the most severe (danger/red); timeout and network
// issues share the warning family (both were warm orange/amber in the old
// hex map); a validation problem is a step down (caution/yellow); a
// registry conflict is a config problem rather than a runtime one and gets
// its own accent color; unknown falls back to neutral.
const CATEGORY_TONE: Record<ErrorCategory, ChipTone> = {
  LLMError: 'danger',
  TimeoutError: 'warning',
  NetworkError: 'warning',
  ValidationError: 'caution',
  RegistryConflict: 'accent',
  // A refusal is a decision, not a fault: the step said no to the request.
  Refused: 'caution',
  ModelAuth: 'caution',
  UnknownError: 'neutral',
};

function categoryLabel(cat: ErrorCategory): string {
  switch (cat) {
    case 'LLMError':         return 'LLM Error';
    case 'TimeoutError':     return 'Timeout';
    case 'NetworkError':     return 'Network Error';
    case 'ValidationError':  return 'Validation Error';
    case 'RegistryConflict': return 'Registry Conflict';
    case 'Refused':          return 'Refused';
    case 'ModelAuth':        return 'Model sign-in';
    case 'UnknownError':     return 'Unknown Error';
    default:                 return String(cat);
  }
}

// ---------------------------------------------------------------------------
// Component
// ---------------------------------------------------------------------------

export default function ErrorOverlay({ error, anchor, onDismiss, onRetry }: ErrorOverlayProps) {
  const [stackOpen, setStackOpen] = useState(false);
  const [copied, setCopied] = useState(false);

  const category = error.errorCategory ?? 'UnknownError';
  const tone = CATEGORY_TONE[category] ?? CATEGORY_TONE.UnknownError;

  const handleCopy = useCallback(async () => {
    const details = [
      `Error Category: ${category}`,
      `Node ID: ${error.nodeId}`,
      `Message: ${error.message}`,
      error.stack ? `\nStack Trace:\n${error.stack}` : '',
    ]
      .filter(Boolean)
      .join('\n');

    try {
      if (typeof navigator !== 'undefined' && navigator.clipboard?.writeText) {
        await navigator.clipboard.writeText(details);
        setCopied(true);
        setTimeout(() => setCopied(false), 2000);
      }
    } catch {
      // Clipboard unavailable — silently ignore.
    }
  }, [error, category]);

  const handleRetry = useCallback(() => {
    onRetry?.();
  }, [onRetry]);

  // Position the overlay near the anchor with a slight offset to avoid
  // covering the node itself, clamped to the viewport. The clamp result is
  // the only thing that varies per render, so it's the only thing carried
  // through a style prop — as CSS custom properties the token classes below
  // read from, not literal geometry.
  const top = Math.min(anchor.y + 8, window.innerHeight - 440);
  const left = Math.min(anchor.x + 12, window.innerWidth - 360);
  const anchorVars = {
    '--overlay-top': `${Math.max(8, top)}px`,
    '--overlay-left': `${Math.max(8, left)}px`,
  } as CSSProperties;

  return (
    <Card
      padding="none"
      style={anchorVars}
      className="fixed left-[var(--overlay-left)] top-[var(--overlay-top)] z-[100] w-[340px] max-h-[420px] overflow-y-auto font-[inherit] text-text-primary shadow-[0_12px_32px_rgba(15,23,42,0.18),0_2px_6px_rgba(15,23,42,0.08)]"
      data-testid="error-overlay"
      role="dialog"
      aria-label={`Error details for node ${error.nodeId}`}
    >
      {/* Header */}
      <Inline
        as="div"
        align="center"
        justify="between"
        gap="sm"
        className="border-b border-border px-3.5 pb-2.5 pt-3"
      >
        <Chip tone={tone} size="sm" data-testid="error-category-badge">
          {categoryLabel(category)}
        </Chip>
        <IconButton
          aria-label="Dismiss error overlay"
          variant="ghost"
          size="sm"
          onClick={onDismiss}
        >
          ×
        </IconButton>
      </Inline>

      {/* Body */}
      <Stack gap="sm" className="px-3.5 py-3">
        <div className="text-[13px] leading-[1.5] text-text-primary">{error.message}</div>

        <Inline as="div" align="center" gap="xs" className="text-[11px] text-text-tertiary">
          <span>Failed node:</span>
          <Chip tone="neutral" size="xs" mono>
            {error.nodeId}
          </Chip>
        </Inline>

        {error.stack && (
          <div>
            <Button
              variant="link"
              size="sm"
              onClick={() => setStackOpen((v) => !v)}
              data-testid="error-stack-toggle"
            >
              {stackOpen ? '▾' : '▸'} Stack trace
            </Button>
            {stackOpen && (
              <CodeBlock
                code={error.stack}
                language="text"
                copyButton={false}
                className="mt-1.5 max-h-40 overflow-y-auto text-[10px]"
                data-testid="error-stack-content"
              />
            )}
          </div>
        )}
      </Stack>

      {/* Footer actions */}
      <Inline gap="sm" className="border-t border-border px-3.5 pb-3 pt-2.5">
        <Button variant="secondary" size="sm" onClick={handleCopy} data-testid="error-copy-btn">
          {copied ? 'Copied!' : 'Copy error details'}
        </Button>
        {onRetry && category !== 'Refused' && category !== 'ModelAuth' && (
          <Button variant="primary" size="sm" onClick={handleRetry} data-testid="error-retry-btn">
            Retry from here
          </Button>
        )}
      </Inline>
    </Card>
  );
}
