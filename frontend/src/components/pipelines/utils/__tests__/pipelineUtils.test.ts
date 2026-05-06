// frontend/src/components/pipelines/utils/__tests__/pipelineUtils.test.ts
//
// Tests for the three pure pipeline utility modules: formatTime, statusColors,
// and stringUtils. Bundled here since they share a directory and have no
// side effects.

import { describe, it, expect } from 'vitest';
import { formatDuration, formatDate } from '../formatTime';
import { statusChipVariant, errorCategoryTone } from '../statusColors';
import { slugify, truncate } from '../stringUtils';

// ---------------------------------------------------------------------------
// formatDuration
// ---------------------------------------------------------------------------

describe('formatDuration', () => {
  it('returns "--" for undefined', () => {
    expect(formatDuration(undefined)).toBe('--');
  });

  it('returns milliseconds for values < 1000ms', () => {
    expect(formatDuration(0)).toBe('0ms');
    expect(formatDuration(500)).toBe('500ms');
    expect(formatDuration(999)).toBe('999ms');
  });

  it('returns seconds for values between 1s and 60s', () => {
    expect(formatDuration(1000)).toBe('1.0s');
    expect(formatDuration(2500)).toBe('2.5s');
    expect(formatDuration(59999)).toBe('60.0s');
  });

  it('returns minutes+seconds for values >= 60s', () => {
    expect(formatDuration(60_000)).toBe('1m 0s');
    expect(formatDuration(90_000)).toBe('1m 30s');
    expect(formatDuration(125_000)).toBe('2m 5s');
  });
});

// ---------------------------------------------------------------------------
// formatDate
// ---------------------------------------------------------------------------

describe('formatDate', () => {
  it('returns "--" for undefined', () => {
    expect(formatDate(undefined)).toBe('--');
  });

  it('returns "--" for an empty string', () => {
    expect(formatDate('')).toBe('--');
  });

  it('returns "--" for an invalid ISO string', () => {
    expect(formatDate('not-a-date')).toBe('--');
  });

  it('returns a non-empty string for a valid ISO date', () => {
    const result = formatDate('2026-05-06T09:00:00.000Z');
    expect(typeof result).toBe('string');
    expect(result.length).toBeGreaterThan(0);
    expect(result).not.toBe('--');
  });
});

// ---------------------------------------------------------------------------
// statusChipVariant
// ---------------------------------------------------------------------------

describe('statusChipVariant', () => {
  it.each([
    ['completed',            'Completed',        'success' ],
    ['failed',               'Failed',           'danger'  ],
    ['cancelled',            'Cancelled',        'neutral' ],
    ['awaiting_approval',    'Awaiting approval','warning' ],
    ['running',              'Running',          'info'    ],
    ['pending',              'Pending',          'neutral' ],
    ['paused_at_breakpoint', 'Paused',           'warning' ],
  ] as const)(
    'maps "%s" to label "%s" and tone "%s"',
    (status, label, tone) => {
      const result = statusChipVariant(status);
      expect(result.label).toBe(label);
      expect(result.tone).toBe(tone);
    },
  );

  it('falls back to { label: status, tone: neutral } for unknown status', () => {
    const result = statusChipVariant('unknown-status' as never);
    expect(result.label).toBe('unknown-status');
    expect(result.tone).toBe('neutral');
  });
});

// ---------------------------------------------------------------------------
// errorCategoryTone
// ---------------------------------------------------------------------------

describe('errorCategoryTone', () => {
  it.each([
    ['LLMError',         'danger'  ],
    ['TimeoutError',     'caution' ],
    ['NetworkError',     'warning' ],
    ['ValidationError',  'warning' ],
    ['RegistryConflict', 'purple'  ],
    ['UnknownError',     'neutral' ],
  ] as const)(
    'maps %s to tone %s',
    (cat, tone) => {
      expect(errorCategoryTone(cat)).toBe(tone);
    },
  );

  it('falls back to neutral for unknown categories', () => {
    expect(errorCategoryTone('BogusError' as never)).toBe('neutral');
  });
});

// ---------------------------------------------------------------------------
// slugify
// ---------------------------------------------------------------------------

describe('slugify', () => {
  it('converts to lowercase', () => {
    expect(slugify('Hello World')).toBe('hello-world');
  });

  it('replaces spaces with hyphens', () => {
    expect(slugify('my pipeline name')).toBe('my-pipeline-name');
  });

  it('replaces underscores with hyphens', () => {
    expect(slugify('my_pipeline_name')).toBe('my-pipeline-name');
  });

  it('removes non-alphanumeric characters', () => {
    expect(slugify('Hello, World!')).toBe('hello-world');
  });

  it('collapses multiple consecutive hyphens', () => {
    expect(slugify('hello  --  world')).toBe('hello-world');
  });

  it('trims leading and trailing hyphens', () => {
    expect(slugify(' -hello- ')).toBe('hello');
  });

  it('handles empty string', () => {
    expect(slugify('')).toBe('');
  });

  it('handles already-valid slug', () => {
    expect(slugify('my-pipeline')).toBe('my-pipeline');
  });
});

// ---------------------------------------------------------------------------
// truncate
// ---------------------------------------------------------------------------

describe('truncate', () => {
  it('returns the string unchanged when shorter than maxLength', () => {
    expect(truncate('hello', 10)).toBe('hello');
  });

  it('returns the string unchanged when exactly maxLength', () => {
    expect(truncate('hello', 5)).toBe('hello');
  });

  it('truncates with ellipsis when longer than maxLength', () => {
    expect(truncate('hello world', 8)).toBe('hello...');
  });

  it('handles maxLength of 3 (returns "...")', () => {
    expect(truncate('hello', 3)).toBe('...');
  });

  it('handles empty string', () => {
    expect(truncate('', 5)).toBe('');
  });
});
