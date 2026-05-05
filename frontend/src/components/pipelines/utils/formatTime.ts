// frontend/src/components/pipelines/utils/formatTime.ts
//
// Time formatting utilities shared across pipeline components.

/**
 * Format milliseconds as human-readable duration.
 * - <1s: "500ms"
 * - <1m: "5.2s"
 * - ≥1m: "2m 15s"
 */
export function formatDuration(ms?: number): string {
  if (ms == null) return '--';
  if (ms < 1000) return `${ms}ms`;
  if (ms < 60_000) return `${(ms / 1000).toFixed(1)}s`;
  const m = Math.floor(ms / 60_000);
  const s = Math.floor((ms % 60_000) / 1000);
  return `${m}m ${s}s`;
}

/**
 * Format ISO timestamp as relative time.
 * - <1m: "just now"
 * - <1h: "15 min ago"
 * - <1d: "3 hours ago"
 * - ≥1d: "2 days ago"
 */
export function relativeTime(isoString: string): string {
  const ms = Date.now() - new Date(isoString).getTime();
  if (ms < 60_000) return 'just now';
  if (ms < 3600_000) {
    const min = Math.floor(ms / 60_000);
    return `${min} min ago`;
  }
  if (ms < 86400_000) {
    const hours = Math.floor(ms / 3600_000);
    return `${hours} hour${hours === 1 ? '' : 's'} ago`;
  }
  const days = Math.floor(ms / 86400_000);
  return `${days} day${days === 1 ? '' : 's'} ago`;
}

/**
 * Format ISO timestamp as short date+time.
 * Example: "May 5, 9:47 PM"
 */
export function formatDate(isoString: string): string {
  const d = new Date(isoString);
  return d.toLocaleString('en-US', {
    month: 'short',
    day: 'numeric',
    hour: 'numeric',
    minute: '2-digit',
  });
}
