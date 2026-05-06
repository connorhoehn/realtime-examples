// frontend/src/components/pipelines/cron/__tests__/cronUtils.test.ts
//
// Tests for parseCron (parse), matchesCron (match), and nextFires (schedule)
// from cronUtils.ts. Pure functions — no mocking required.

import { describe, it, expect } from 'vitest';
import { parseCron, matchesCron, nextFires } from '../cronUtils';

// ---------------------------------------------------------------------------
// parseCron — invalid inputs
// ---------------------------------------------------------------------------

describe('parseCron — invalid inputs', () => {
  it('returns null for non-string', () => {
    // @ts-expect-error intentional
    expect(parseCron(null)).toBeNull();
    // @ts-expect-error intentional
    expect(parseCron(42)).toBeNull();
  });

  it('returns null for empty string', () => {
    expect(parseCron('')).toBeNull();
  });

  it('returns null for fewer than 5 fields', () => {
    expect(parseCron('* * * *')).toBeNull();
  });

  it('returns null for more than 5 fields', () => {
    expect(parseCron('* * * * * *')).toBeNull();
  });

  it('returns null for out-of-range minute (60)', () => {
    expect(parseCron('60 * * * *')).toBeNull();
  });

  it('returns null for out-of-range hour (24)', () => {
    expect(parseCron('0 24 * * *')).toBeNull();
  });

  it('returns null for out-of-range day-of-month (0 or 32)', () => {
    expect(parseCron('0 0 0 * *')).toBeNull();
    expect(parseCron('0 0 32 * *')).toBeNull();
  });

  it('returns null for out-of-range month (0 or 13)', () => {
    expect(parseCron('0 0 1 0 *')).toBeNull();
    expect(parseCron('0 0 1 13 *')).toBeNull();
  });

  it('returns null for out-of-range day-of-week (7)', () => {
    expect(parseCron('0 0 * * 7')).toBeNull();
  });

  it('returns null for non-numeric field', () => {
    expect(parseCron('abc * * * *')).toBeNull();
  });

  it('returns null for step of zero (*/0)', () => {
    expect(parseCron('*/0 * * * *')).toBeNull();
  });

  it('returns null for bad range (a > b)', () => {
    expect(parseCron('0 0 15-10 * *')).toBeNull();
  });
});

// ---------------------------------------------------------------------------
// parseCron — valid wildcard and step
// ---------------------------------------------------------------------------

describe('parseCron — wildcards and step', () => {
  it('parses "* * * * *"', () => {
    const r = parseCron('* * * * *');
    expect(r).not.toBeNull();
    expect(r!.minute.match).toBe('*');
    expect(r!.hour.match).toBe('*');
  });

  it('parses step "*/5" for minute', () => {
    const r = parseCron('*/5 * * * *');
    expect(r!.minute.match).toBe('*');
    expect(r!.minute.step).toBe(5);
  });

  it('parses step "*/2" for hour', () => {
    const r = parseCron('0 */2 * * *');
    expect(r!.hour.match).toBe('*');
    expect(r!.hour.step).toBe(2);
  });
});

// ---------------------------------------------------------------------------
// parseCron — numeric, list, range
// ---------------------------------------------------------------------------

describe('parseCron — numeric / list / range fields', () => {
  it('parses a single numeric minute', () => {
    const r = parseCron('30 0 * * *');
    expect(r!.minute.match).toEqual([30]);
  });

  it('parses a comma-separated list', () => {
    const r = parseCron('0,15,30,45 * * * *');
    expect(r!.minute.match).toEqual([0, 15, 30, 45]);
  });

  it('deduplicates list entries', () => {
    const r = parseCron('5,5,10 * * * *');
    expect(r!.minute.match).toEqual([5, 10]);
  });

  it('parses a range A-B', () => {
    const r = parseCron('0 9-17 * * *');
    expect(r!.hour.match).toEqual([9, 10, 11, 12, 13, 14, 15, 16, 17]);
  });

  it('parses day-of-week 0-5', () => {
    const r = parseCron('0 8 * * 0-5');
    expect(r!.dayOfWeek.match).toEqual([0, 1, 2, 3, 4, 5]);
  });

  it('parses month as single value', () => {
    const r = parseCron('0 0 1 1 *');
    expect(r!.month.match).toEqual([1]);
  });
});

// ---------------------------------------------------------------------------
// matchesCron — basic matching
// ---------------------------------------------------------------------------

describe('matchesCron — exact minute and hour', () => {
  it('matches when minute and hour match exactly', () => {
    const cron = parseCron('30 14 * * *')!;
    // 2025-06-15 14:30:00 Sunday
    const date = new Date(2025, 5, 15, 14, 30, 0);
    expect(matchesCron(cron, date)).toBe(true);
  });

  it('does not match on wrong minute', () => {
    const cron = parseCron('30 14 * * *')!;
    const date = new Date(2025, 5, 15, 14, 31, 0);
    expect(matchesCron(cron, date)).toBe(false);
  });

  it('does not match on wrong hour', () => {
    const cron = parseCron('30 14 * * *')!;
    const date = new Date(2025, 5, 15, 15, 30, 0);
    expect(matchesCron(cron, date)).toBe(false);
  });
});

describe('matchesCron — step fields', () => {
  it('matches every 15 minutes at multiples of 15', () => {
    const cron = parseCron('*/15 * * * *')!;
    expect(matchesCron(cron, new Date(2025, 0, 1, 0, 0))).toBe(true);
    expect(matchesCron(cron, new Date(2025, 0, 1, 0, 15))).toBe(true);
    expect(matchesCron(cron, new Date(2025, 0, 1, 0, 30))).toBe(true);
    expect(matchesCron(cron, new Date(2025, 0, 1, 0, 45))).toBe(true);
  });

  it('does not match */15 at non-multiples', () => {
    const cron = parseCron('*/15 * * * *')!;
    expect(matchesCron(cron, new Date(2025, 0, 1, 0, 1))).toBe(false);
    expect(matchesCron(cron, new Date(2025, 0, 1, 0, 29))).toBe(false);
  });

  it('matches every 2 hours starting from 0', () => {
    const cron = parseCron('0 */2 * * *')!;
    expect(matchesCron(cron, new Date(2025, 0, 1, 0, 0))).toBe(true);
    expect(matchesCron(cron, new Date(2025, 0, 1, 2, 0))).toBe(true);
    expect(matchesCron(cron, new Date(2025, 0, 1, 1, 0))).toBe(false);
  });
});

describe('matchesCron — day-of-week and day-of-month', () => {
  it('matches Monday only (dow=1)', () => {
    const cron = parseCron('0 9 * * 1')!;
    // 2025-06-09 is a Monday
    expect(matchesCron(cron, new Date(2025, 5, 9, 9, 0))).toBe(true);
    // 2025-06-10 is a Tuesday
    expect(matchesCron(cron, new Date(2025, 5, 10, 9, 0))).toBe(false);
  });

  it('matches 1st of month', () => {
    const cron = parseCron('0 0 1 * *')!;
    expect(matchesCron(cron, new Date(2025, 2, 1, 0, 0))).toBe(true);
    expect(matchesCron(cron, new Date(2025, 2, 2, 0, 0))).toBe(false);
  });

  it('matches specific month (December)', () => {
    const cron = parseCron('0 0 * 12 *')!;
    expect(matchesCron(cron, new Date(2025, 11, 15, 0, 0))).toBe(true);
    expect(matchesCron(cron, new Date(2025, 0, 15, 0, 0))).toBe(false);
  });
});

// ---------------------------------------------------------------------------
// nextFires
// ---------------------------------------------------------------------------

describe('nextFires', () => {
  it('returns empty array for count=0', () => {
    const cron = parseCron('* * * * *')!;
    expect(nextFires(cron, new Date(), 0)).toEqual([]);
  });

  it('returns empty array for count < 0', () => {
    const cron = parseCron('* * * * *')!;
    expect(nextFires(cron, new Date(), -1)).toEqual([]);
  });

  it('starts from the next whole minute after from', () => {
    const cron = parseCron('* * * * *')!;
    const from = new Date(2025, 0, 1, 10, 5, 30); // 10:05:30
    const fires = nextFires(cron, from, 1);
    expect(fires).toHaveLength(1);
    // Should fire at 10:06:00, not 10:05:xx
    expect(fires[0].getMinutes()).toBe(6);
  });

  it('finds 3 hourly fire times', () => {
    const cron = parseCron('0 * * * *')!;
    const from = new Date(2025, 0, 1, 10, 0, 0);
    const fires = nextFires(cron, from, 3);
    expect(fires).toHaveLength(3);
    expect(fires[0].getHours()).toBe(11);
    expect(fires[1].getHours()).toBe(12);
    expect(fires[2].getHours()).toBe(13);
  });

  it('returns at most count results', () => {
    const cron = parseCron('*/10 * * * *')!;
    const from = new Date(2025, 0, 1, 0, 0, 0);
    const fires = nextFires(cron, from, 5);
    expect(fires).toHaveLength(5);
  });

  it('returns fewer results for an impossible expression (Feb 31)', () => {
    // Feb 31 never occurs — should return 0 results within the year cap
    const cron = parseCron('0 0 31 2 *')!;
    const from = new Date(2025, 0, 1, 0, 0, 0);
    const fires = nextFires(cron, from, 5);
    expect(fires.length).toBeLessThan(5);
  });

  it('returns Date objects (not modified by subsequent cursor advancement)', () => {
    const cron = parseCron('0 * * * *')!;
    const from = new Date(2025, 0, 1, 10, 0, 0);
    const fires = nextFires(cron, from, 2);
    expect(fires[0]).toBeInstanceOf(Date);
    expect(fires[1]).toBeInstanceOf(Date);
    expect(fires[0].getTime()).not.toBe(fires[1].getTime());
  });
});
