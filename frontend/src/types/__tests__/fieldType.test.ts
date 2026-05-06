// frontend/src/types/__tests__/fieldType.test.ts
//
// Tests for isValidCustomFieldType type guard: required fields, optional
// primitiveType, empty/null/non-object inputs, missing or blank fields.

import { describe, it, expect } from 'vitest';
import { isValidCustomFieldType } from '../fieldType';

// ---------------------------------------------------------------------------
// Valid objects
// ---------------------------------------------------------------------------

const VALID: Record<string, unknown> = {
  id: 'ft-1',
  name: 'Rich Text',
  icon: '📝',
  description: 'A long-form text field',
  baseType: 'rich-text',
  createdAt: '2025-01-01T00:00:00Z',
  updatedAt: '2025-01-01T00:00:00Z',
};

describe('isValidCustomFieldType — valid objects', () => {
  it('returns true for a fully populated object', () => {
    expect(isValidCustomFieldType(VALID)).toBe(true);
  });

  it('returns true when primitiveType is present (optional field)', () => {
    expect(isValidCustomFieldType({ ...VALID, primitiveType: 'long_text' })).toBe(true);
  });

  it('returns true when icon is empty string (not required to be non-empty)', () => {
    expect(isValidCustomFieldType({ ...VALID, icon: '' })).toBe(true);
  });

  it('returns true when description is empty string', () => {
    expect(isValidCustomFieldType({ ...VALID, description: '' })).toBe(true);
  });
});

// ---------------------------------------------------------------------------
// Invalid — non-object inputs
// ---------------------------------------------------------------------------

describe('isValidCustomFieldType — non-object inputs', () => {
  it('returns false for null', () => {
    expect(isValidCustomFieldType(null)).toBe(false);
  });

  it('returns false for undefined', () => {
    expect(isValidCustomFieldType(undefined)).toBe(false);
  });

  it('returns false for a string', () => {
    expect(isValidCustomFieldType('not-an-object')).toBe(false);
  });

  it('returns false for a number', () => {
    expect(isValidCustomFieldType(42)).toBe(false);
  });

  it('returns false for an array', () => {
    expect(isValidCustomFieldType([])).toBe(false);
  });
});

// ---------------------------------------------------------------------------
// Invalid — missing or blank required fields
// ---------------------------------------------------------------------------

describe('isValidCustomFieldType — missing or blank required fields', () => {
  it('returns false when id is missing', () => {
    const { id: _id, ...rest } = VALID;
    expect(isValidCustomFieldType(rest)).toBe(false);
  });

  it('returns false when id is empty string', () => {
    expect(isValidCustomFieldType({ ...VALID, id: '' })).toBe(false);
  });

  it('returns false when name is missing', () => {
    const { name: _name, ...rest } = VALID;
    expect(isValidCustomFieldType(rest)).toBe(false);
  });

  it('returns false when name is empty string', () => {
    expect(isValidCustomFieldType({ ...VALID, name: '' })).toBe(false);
  });

  it('returns false when baseType is missing', () => {
    const { baseType: _bt, ...rest } = VALID;
    expect(isValidCustomFieldType(rest)).toBe(false);
  });

  it('returns false when baseType is empty string', () => {
    expect(isValidCustomFieldType({ ...VALID, baseType: '' })).toBe(false);
  });

  it('returns false when createdAt is missing', () => {
    const { createdAt: _c, ...rest } = VALID;
    expect(isValidCustomFieldType(rest)).toBe(false);
  });

  it('returns false when updatedAt is missing', () => {
    const { updatedAt: _u, ...rest } = VALID;
    expect(isValidCustomFieldType(rest)).toBe(false);
  });

  it('returns false when id is a number instead of string', () => {
    expect(isValidCustomFieldType({ ...VALID, id: 42 })).toBe(false);
  });

  it('returns false when icon is missing (must be a string)', () => {
    const { icon: _icon, ...rest } = VALID;
    expect(isValidCustomFieldType(rest)).toBe(false);
  });

  it('returns false when description is a number', () => {
    expect(isValidCustomFieldType({ ...VALID, description: 123 })).toBe(false);
  });
});
