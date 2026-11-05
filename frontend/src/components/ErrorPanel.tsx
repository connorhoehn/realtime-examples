// frontend/src/components/ErrorPanel.tsx
//
// ErrorPanel — always-visible dev tool component that accumulates and displays
// all gateway errors since page load. Newest errors appear first.
//
// Imports ERROR_CODE_DESCRIPTIONS from shared errorCodes module.
//
// Migrated off inline styles onto ui-components composites + Tailwind token
// classes. Each error renders as an InlineAlert tone="error" — the same
// danger-bg/border/fg tokens the hand-rolled box used to paint manually — sat
// in a Stack for the scrolling list. Read-only accumulator: no dismiss/retry
// affordance exists on this data (GatewayError carries no retry handle), so
// none was added.

import { InlineAlert, Stack } from '@connorhoehn/ui-components/shared';
import { ERROR_CODE_DESCRIPTIONS } from './errorCodes';
import type { GatewayError } from '../types/gateway';

// ---------------------------------------------------------------------------
// Component
// ---------------------------------------------------------------------------

interface Props {
  errors: GatewayError[];   // all errors since page load, newest first
}

export function ErrorPanel({ errors }: Props) {
  return (
    <div className="mt-4 border-t border-border pt-4">
      <h3 className="m-0 mb-2 text-sm">
        Errors{' '}
        <span className={`font-normal ${errors.length > 0 ? 'text-danger-fg' : 'text-text-tertiary'}`}>
          ({errors.length})
        </span>
      </h3>

      {errors.length === 0 ? (
        <p className="text-sm text-text-tertiary">No errors.</p>
      ) : (
        <Stack gap="xs" className="max-h-[200px] overflow-y-auto">
          {errors.map((error, index) => (
            <InlineAlert key={`${error.timestamp}-${error.code}-${index}`} tone="error" className="font-mono">
              <strong>[{error.code}]</strong>{' '}
              <span className="text-text-secondary">
                {ERROR_CODE_DESCRIPTIONS[error.code] ?? error.message}
              </span>
              <div className="mt-1 text-[0.7rem] text-text-tertiary">
                {new Date(error.timestamp).toLocaleTimeString()}
              </div>
            </InlineAlert>
          ))}
        </Stack>
      )}
    </div>
  );
}
