// frontend/src/lib/dateOnly.ts
//
// Date-only string handling.
//
// `TaskItem.dueDate`, `InboxDecision.dueDate` and anything backed by an
// `<input type="date">` carry a BARE calendar date — "2026-08-16", no time and
// no zone. The ECMAScript spec parses that form as **UTC midnight**, while
// `toLocaleDateString()` and `getDate()` render in the **local** zone. So for
// every viewer west of Greenwich — this project's own authors included —
// `new Date('2026-08-16').toLocaleDateString()` prints "Aug 15".
//
// The comparison side is worse than the display side. Two separate errors
// stack there:
//
//   1. UTC midnight of the due day is 5pm the PREVIOUS day in US/Pacific, so a
//      naive `due <= now` flags a task overdue about 31 hours early.
//   2. Even in UTC, a due DATE means "by the end of that day". Comparing the
//      day's start against a moment marks a task due *today* as late from
//      00:00 onwards.
//
// Neither failure throws. Both render a confident, wrong answer, and in the
// inbox the wrong answer sorts the item to the top of the list. Route every
// date-only parse through here.
//
// Values that carry a time component are real instants and pass through
// unchanged — this module narrows behaviour for bare dates only.

/** Bare `YYYY-MM-DD` — no `T`, no offset. */
const DATE_ONLY_RE = /^(\d{4})-(\d{2})-(\d{2})$/;

/** True when `iso` is a bare calendar date rather than an instant. */
export function isDateOnly(iso: string | null | undefined): boolean {
  return typeof iso === 'string' && DATE_ONLY_RE.test(iso.trim());
}

/**
 * Parse an ISO date string into a `Date` on the viewer's clock.
 *
 * A date-only string is anchored at LOCAL midnight of that calendar day, so
 * `getDate()` and `toLocaleDateString()` report the day the author typed.
 * Strings carrying a time are handed to `new Date()` unchanged. Returns `null`
 * when unparseable, so callers can fall back to the raw string rather than
 * rendering "Invalid Date".
 */
export function parseIsoDateLocal(iso: string | null | undefined): Date | null {
  if (typeof iso !== 'string') return null;
  const trimmed = iso.trim();
  if (trimmed === '') return null;

  const m = DATE_ONLY_RE.exec(trimmed);
  if (m) {
    const year = Number(m[1]);
    const month = Number(m[2]);
    const day = Number(m[3]);
    if (month < 1 || month > 12 || day < 1 || day > 31) return null;
    const d = new Date(year, month - 1, day);
    // `new Date(99, ...)` means 1999; the four-digit regex allows year 0099.
    d.setFullYear(year, month - 1, day);
    // Rejects overflow — "2026-02-30" would otherwise roll to Mar 2.
    if (d.getMonth() !== month - 1 || d.getDate() !== day) return null;
    return d;
  }

  const d = new Date(trimmed);
  return Number.isNaN(d.getTime()) ? null : d;
}

/** Midnight on the viewer's clock for `ref` (defaults to now). */
export function startOfLocalDay(ref: Date = new Date()): Date {
  const d = new Date(ref.getTime());
  d.setHours(0, 0, 0, 0);
  return d;
}

/**
 * The last representable millisecond of `ref`'s local day.
 *
 * This is the deadline a bare due date actually names: "due Aug 16" is not
 * breached until Aug 16 is over.
 */
export function endOfLocalDay(ref: Date = new Date()): Date {
  const d = new Date(ref.getTime());
  d.setHours(23, 59, 59, 999);
  return d;
}

/**
 * True when `iso` names a calendar day strictly before today on the viewer's
 * clock. Both sides are local midnight, so a task due *today* is never
 * overdue. Unparseable input is not overdue — an unreadable date is not
 * evidence of lateness.
 */
export function isBeforeToday(
  iso: string | null | undefined,
  now: Date = new Date(),
): boolean {
  const d = parseIsoDateLocal(iso);
  if (!d) return false;
  return startOfLocalDay(d).getTime() < startOfLocalDay(now).getTime();
}

/**
 * The instant a due value is breached, in epoch ms, or `NaN` when unparseable.
 *
 * A bare date resolves to the END of its local day; an instant is itself. This
 * is the one function a staleness or sort comparison should call — it is the
 * difference between "late once the day is out" and "late from midnight, in
 * the wrong zone".
 */
export function dueDeadlineMs(iso: string | null | undefined): number {
  const d = parseIsoDateLocal(iso);
  if (!d) return Number.NaN;
  return isDateOnly(iso) ? endOfLocalDay(d).getTime() : d.getTime();
}

/** Short human label — "Aug 16" — falling back to the raw string. */
export function formatDayShort(
  iso: string | null | undefined,
  locale = 'en-US',
): string {
  const d = parseIsoDateLocal(iso);
  if (!d) return typeof iso === 'string' ? iso : '';
  return d.toLocaleDateString(locale, { month: 'short', day: 'numeric' });
}
