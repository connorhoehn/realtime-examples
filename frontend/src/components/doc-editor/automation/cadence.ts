// The cadences a person picks from, and the cron each one is. A doc bot is
// "every weekday morning" to the person and `0 9 * * 1-5` to the scheduler;
// the presets keep the second from ever being typed for the common cases.

export interface CadencePreset {
  id: string;
  label: string;
  cron: string;
}

export const CADENCE_PRESETS: readonly CadencePreset[] = [
  { id: 'every15', label: 'Every 15 minutes', cron: '*/15 * * * *' },
  { id: 'hourly', label: 'Every hour', cron: '7 * * * *' },
  { id: 'daily', label: 'Every day at 9:00', cron: '0 9 * * *' },
  { id: 'weekdays', label: 'Weekdays at 9:00', cron: '0 9 * * 1-5' },
  { id: 'weekly', label: 'Mondays at 9:00', cron: '0 9 * * 1' },
];

export const CUSTOM_CADENCE = 'custom';

/** The preset's label for a cron, or the cron itself when none matches. */
export function describeCadence(cron: string): string {
  return CADENCE_PRESETS.find((p) => p.cron === cron)?.label ?? cron;
}

/** "in 12 minutes", "tomorrow 9:00" — when the next run is, for a human. */
export function describeNextRun(iso: string | null, now: Date = new Date()): string {
  if (!iso) return 'never';
  const at = new Date(iso);
  const ms = at.getTime() - now.getTime();
  if (ms < 60_000) return 'within a minute';
  const min = Math.round(ms / 60_000);
  if (min < 60) return `in ${min} minute${min === 1 ? '' : 's'}`;
  const sameDay = at.toDateString() === now.toDateString();
  const time = at.toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' });
  if (sameDay) return `today at ${time}`;
  const tomorrow = new Date(now); tomorrow.setDate(now.getDate() + 1);
  if (at.toDateString() === tomorrow.toDateString()) return `tomorrow at ${time}`;
  return `${at.toLocaleDateString([], { weekday: 'short', month: 'short', day: 'numeric' })} at ${time}`;
}
