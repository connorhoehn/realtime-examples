import type { RunStatus } from '../../../types/pipeline';

export function statusChipVariant(
  status: RunStatus,
): { label: string; bg: string; fg: string } {
  switch (status) {
    case 'completed':
      return { label: 'Completed', bg: '#f0fdf4', fg: '#16a34a' };
    case 'failed':
      return { label: 'Failed', bg: '#fef2f2', fg: '#dc2626' };
    case 'cancelled':
      return { label: 'Cancelled', bg: '#f1f5f9', fg: '#475569' };
    case 'awaiting_approval':
      return { label: 'Awaiting approval', bg: '#fffbeb', fg: '#d97706' };
    case 'running':
      return { label: 'Running', bg: '#eff6ff', fg: '#2563eb' };
    case 'pending':
      return { label: 'Pending', bg: '#f1f5f9', fg: '#475569' };
    case 'paused_at_breakpoint':
      return { label: 'Paused', bg: '#fffbeb', fg: '#d97706' };
    default:
      return { label: status, bg: '#f1f5f9', fg: '#475569' };
  }
}
