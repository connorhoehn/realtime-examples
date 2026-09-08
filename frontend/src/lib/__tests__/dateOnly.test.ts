// frontend/src/lib/__tests__/dateOnly.test.ts
//
// These run under TZ=America/Los_Angeles (vite.config sets it for the suite);
// every assertion below passes trivially in UTC and fails on the pre-fix code
// in any western zone, which is the whole point.

import { describe, it, expect } from 'vitest';
import {
  dueDeadlineMs,
  endOfLocalDay,
  formatDayShort,
  isBeforeToday,
  isDateOnly,
  parseIsoDateLocal,
  startOfLocalDay,
} from '../dateOnly';

const TZ_IS_WESTERN = new Date('2026-08-16T00:00:00Z').getDate() === 15;

describe('parseIsoDateLocal', () => {
  it('anchors a bare date at LOCAL midnight, not UTC midnight', () => {
    const d = parseIsoDateLocal('2026-08-16')!;
    expect(d.getFullYear()).toBe(2026);
    expect(d.getMonth()).toBe(7);
    expect(d.getDate()).toBe(16);
    expect(d.getHours()).toBe(0);
  });

  it('leaves a value carrying a time as the instant it names', () => {
    const iso = '2026-08-16T18:30:00Z';
    expect(parseIsoDateLocal(iso)!.getTime()).toBe(Date.parse(iso));
  });

  it('rejects an overflowing day rather than rolling it into the next month', () => {
    expect(parseIsoDateLocal('2026-02-30')).toBeNull();
    expect(parseIsoDateLocal('2026-13-01')).toBeNull();
  });

  it('returns null for junk so callers can show the raw string', () => {
    expect(parseIsoDateLocal('')).toBeNull();
    expect(parseIsoDateLocal('not a date')).toBeNull();
    expect(parseIsoDateLocal(null)).toBeNull();
    expect(parseIsoDateLocal(undefined)).toBeNull();
  });
});

describe('formatDayShort', () => {
  it('prints the day the author typed', () => {
    expect(formatDayShort('2026-08-16')).toBe('Aug 16');
  });

  it.runIf(TZ_IS_WESTERN)('is the day the naive parse gets wrong', () => {
    // The bug this module exists to prevent, stated as an assertion.
    expect(new Date('2026-08-16').toLocaleDateString('en-US', {
      month: 'short', day: 'numeric',
    })).toBe('Aug 15');
    expect(formatDayShort('2026-08-16')).toBe('Aug 16');
  });

  it('falls back to the raw string rather than "Invalid Date"', () => {
    expect(formatDayShort('whenever')).toBe('whenever');
  });
});

describe('isBeforeToday', () => {
  const now = new Date(2026, 7, 16, 9, 0, 0); // Aug 16, 9am local

  it('is false for a task due today, all day long', () => {
    expect(isBeforeToday('2026-08-16', now)).toBe(false);
    expect(isBeforeToday('2026-08-16', new Date(2026, 7, 16, 23, 59))).toBe(false);
  });

  it('is true only once the day is past', () => {
    expect(isBeforeToday('2026-08-15', now)).toBe(true);
    expect(isBeforeToday('2026-08-17', now)).toBe(false);
  });

  it('treats an unreadable date as no evidence of lateness', () => {
    expect(isBeforeToday('soon', now)).toBe(false);
    expect(isBeforeToday(null, now)).toBe(false);
  });
});

describe('dueDeadlineMs', () => {
  it('resolves a bare date to the END of its local day', () => {
    expect(dueDeadlineMs('2026-08-16')).toBe(
      endOfLocalDay(new Date(2026, 7, 16)).getTime(),
    );
  });

  it('leaves an instant alone', () => {
    const iso = '2026-08-16T18:30:00Z';
    expect(dueDeadlineMs(iso)).toBe(Date.parse(iso));
  });

  it.runIf(TZ_IS_WESTERN)('is not late while the due day is still running', () => {
    // Date.parse('2026-08-16') is 5pm on the 15th in US/Pacific, so the naive
    // comparison called this overdue ~31 hours early.
    const duringTheDay = new Date(2026, 7, 16, 12, 0).getTime();
    expect(Date.parse('2026-08-16') <= duringTheDay).toBe(true);      // the bug
    expect(dueDeadlineMs('2026-08-16') <= duringTheDay).toBe(false);  // the fix
  });

  it('is NaN for junk, so a caller can tell "no deadline" from "midnight"', () => {
    expect(Number.isNaN(dueDeadlineMs('whenever'))).toBe(true);
    expect(Number.isNaN(dueDeadlineMs(null))).toBe(true);
  });
});

describe('startOfLocalDay / endOfLocalDay / isDateOnly', () => {
  it('bracket the same calendar day', () => {
    const ref = new Date(2026, 7, 16, 13, 45, 30, 250);
    expect(startOfLocalDay(ref).getHours()).toBe(0);
    expect(endOfLocalDay(ref).getHours()).toBe(23);
    expect(endOfLocalDay(ref).getTime() - startOfLocalDay(ref).getTime())
      .toBe(24 * 3600_000 - 1);
    expect(startOfLocalDay(ref).getDate()).toBe(endOfLocalDay(ref).getDate());
  });

  it('distinguishes a calendar day from an instant', () => {
    expect(isDateOnly('2026-08-16')).toBe(true);
    expect(isDateOnly('2026-08-16T00:00:00Z')).toBe(false);
    expect(isDateOnly(null)).toBe(false);
  });
});
