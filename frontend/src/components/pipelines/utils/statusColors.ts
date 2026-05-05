// frontend/src/components/pipelines/utils/statusColors.ts
//
// Status chip color mapping for pipeline runs and steps.

import type { ChipProps } from '@mui/joy';

export type RunStatus =
  | 'pending'
  | 'running'
  | 'succeeded'
  | 'failed'
  | 'canceled'
  | 'awaiting_approval'
  | 'paused_at_breakpoint';

export type StepStatus = 'pending' | 'running' | 'completed' | 'failed' | 'skipped' | 'awaiting';

/**
 * Map run/step status to MUI Joy Chip color variant.
 */
export function statusChipVariant(status: string): ChipProps['color'] {
  switch (status) {
    case 'succeeded':
    case 'completed':
      return 'success';
    case 'failed':
      return 'danger';
    case 'running':
      return 'primary';
    case 'pending':
    case 'awaiting':
    case 'awaiting_approval':
    case 'paused_at_breakpoint':
      return 'warning';
    case 'canceled':
    case 'skipped':
      return 'neutral';
    default:
      return 'neutral';
  }
}

/**
 * Map status to background color (for inline badges without MUI Chip).
 */
export function statusColor(status: string): string {
  switch (status) {
    case 'succeeded':
    case 'completed':
      return '#10b981'; // green-500
    case 'failed':
      return '#ef4444'; // red-500
    case 'running':
      return '#3b82f6'; // blue-500
    case 'pending':
    case 'awaiting':
    case 'awaiting_approval':
    case 'paused_at_breakpoint':
      return '#f59e0b'; // amber-500
    case 'canceled':
    case 'skipped':
      return '#6b7280'; // gray-500
    default:
      return '#6b7280';
  }
}
