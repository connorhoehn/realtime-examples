// frontend/src/components/ErrorDisplay.tsx
//
// ErrorDisplay — shows the single most recent gateway error, or nothing.
//
// Migrated off inline styles onto ui-components composites + Tailwind token
// classes, following ErrorPanel: the same InlineAlert tone="error" — the
// danger-bg/border/fg tokens the hand-rolled box used to paint manually.

import { InlineAlert } from '@connorhoehn/ui-components/shared';
import type { GatewayError } from '../types/gateway';
import { ERROR_CODE_DESCRIPTIONS } from './errorCodes';

interface Props {
  error: GatewayError | null;
}

export function ErrorDisplay({ error }: Props) {
  if (!error) return null;
  const description = ERROR_CODE_DESCRIPTIONS[error.code] ?? error.message;
  return (
    <InlineAlert tone="error" className="mt-2 font-mono">
      <strong>[{error.code}]</strong>{' '}
      <span className="text-text-secondary">{description}</span>
      <div className="mt-1 text-xs text-text-tertiary">
        {new Date(error.timestamp).toLocaleTimeString()}
      </div>
    </InlineAlert>
  );
}
