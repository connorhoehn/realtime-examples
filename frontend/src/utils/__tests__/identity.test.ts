// frontend/src/utils/__tests__/identity.test.ts
//
// Tests for identityToColor (deterministic djb2 palette mapping) and
// identityToInitials (initials derivation edge cases).

import { describe, it, expect } from 'vitest';
import { identityToColor, identityToInitials } from '../identity';

// ---------------------------------------------------------------------------
// identityToColor
// ---------------------------------------------------------------------------

const COLOR_PALETTE_HEX = /^#[0-9A-Fa-f]{6}$/;

describe('identityToColor', () => {
  it('returns a hex color string', () => {
    expect(identityToColor('user@example.com')).toMatch(COLOR_PALETTE_HEX);
  });

  it('is deterministic for the same input', () => {
    const a = identityToColor('alice@example.com');
    const b = identityToColor('alice@example.com');
    expect(a).toBe(b);
  });

  it('returns different colors for different identifiers', () => {
    // Statistically extremely unlikely to collide with only 15 palette slots
    // but we just need two stable known-different values.
    const a = identityToColor('user-aaaa');
    const b = identityToColor('user-zzzz');
    expect(a).not.toBe(b);
  });

  it('handles empty string without throwing', () => {
    expect(() => identityToColor('')).not.toThrow();
    expect(identityToColor('')).toMatch(COLOR_PALETTE_HEX);
  });

  it('handles very long identifiers without throwing', () => {
    const long = 'a'.repeat(10000);
    expect(() => identityToColor(long)).not.toThrow();
  });
});

// ---------------------------------------------------------------------------
// identityToInitials
// ---------------------------------------------------------------------------

describe('identityToInitials', () => {
  it('returns "?" for an empty string', () => {
    expect(identityToInitials('')).toBe('?');
  });

  it('returns uppercase first two chars for a single word', () => {
    expect(identityToInitials('jane')).toBe('JA');
  });

  it('returns single char uppercase for a one-character name', () => {
    expect(identityToInitials('j')).toBe('J');
  });

  it('returns first + last word initials for a two-word name', () => {
    expect(identityToInitials('Jane Doe')).toBe('JD');
  });

  it('returns first + last word initials for a three-word name', () => {
    expect(identityToInitials('John Michael Smith')).toBe('JS');
  });

  it('handles lowercase names — output is always uppercase', () => {
    expect(identityToInitials('jane doe')).toBe('JD');
  });

  it('handles names with extra whitespace (leading/trailing/multiple spaces)', () => {
    expect(identityToInitials('  Jane   Doe  ')).toBe('JD');
  });

  it('handles all-caps name', () => {
    expect(identityToInitials('ALICE BOB')).toBe('AB');
  });

  it('returns exactly 2 characters max', () => {
    const result = identityToInitials('Alice Bob');
    expect(result.length).toBeLessThanOrEqual(2);
  });
});
