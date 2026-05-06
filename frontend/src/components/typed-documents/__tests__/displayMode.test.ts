// frontend/src/components/typed-documents/__tests__/displayMode.test.ts
//
// Tests for isFieldVisibleInMode, visibleFieldsForMode, and ALL_DISPLAY_MODES.
// Pure functions — no mocking needed.

import { describe, it, expect } from 'vitest';
import { isFieldVisibleInMode, visibleFieldsForMode, ALL_DISPLAY_MODES } from '../displayMode';
import type { ApiDocumentTypeField, ApiDocumentType } from '../../../hooks/useTypedDocuments';

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

function field(
  fieldId: string,
  displayModes?: ApiDocumentTypeField['displayModes'],
): ApiDocumentTypeField {
  return {
    fieldId,
    name: fieldId,
    fieldType: 'text',
    widget: 'input',
    cardinality: 'single',
    required: false,
    helpText: '',
    displayModes,
  };
}

function docType(fields: ApiDocumentTypeField[]): ApiDocumentType {
  return {
    typeId: 'dt-1',
    name: 'Test Type',
    description: '',
    icon: '',
    fields,
    createdBy: 'user-1',
    createdAt: '',
    updatedAt: '',
  };
}

// ---------------------------------------------------------------------------
// isFieldVisibleInMode — defaults
// ---------------------------------------------------------------------------

describe('isFieldVisibleInMode — default visibility', () => {
  it('"full" is true by default when displayModes is undefined', () => {
    expect(isFieldVisibleInMode(field('f1'), 'full')).toBe(true);
  });

  it('"teaser" is false by default when displayModes is undefined', () => {
    expect(isFieldVisibleInMode(field('f1'), 'teaser')).toBe(false);
  });

  it('"list" is false by default when displayModes is undefined', () => {
    expect(isFieldVisibleInMode(field('f1'), 'list')).toBe(false);
  });

  it('uses default when displayModes is set but mode key is absent', () => {
    // displayModes = {} — no keys, so falls back to default
    expect(isFieldVisibleInMode(field('f1', {}), 'full')).toBe(true);
    expect(isFieldVisibleInMode(field('f1', {}), 'teaser')).toBe(false);
    expect(isFieldVisibleInMode(field('f1', {}), 'list')).toBe(false);
  });
});

// ---------------------------------------------------------------------------
// isFieldVisibleInMode — explicit overrides
// ---------------------------------------------------------------------------

describe('isFieldVisibleInMode — explicit displayModes overrides', () => {
  it('returns explicit true when set', () => {
    expect(isFieldVisibleInMode(field('f1', { teaser: true }), 'teaser')).toBe(true);
    expect(isFieldVisibleInMode(field('f1', { list: true }), 'list')).toBe(true);
  });

  it('returns explicit false when set (even for full)', () => {
    expect(isFieldVisibleInMode(field('f1', { full: false }), 'full')).toBe(false);
  });

  it('individual mode can be overridden without affecting others', () => {
    const f = field('f1', { teaser: true });
    expect(isFieldVisibleInMode(f, 'full')).toBe(true);  // default
    expect(isFieldVisibleInMode(f, 'teaser')).toBe(true); // explicit
    expect(isFieldVisibleInMode(f, 'list')).toBe(false);  // default
  });
});

// ---------------------------------------------------------------------------
// visibleFieldsForMode
// ---------------------------------------------------------------------------

describe('visibleFieldsForMode', () => {
  it('returns all fields for "full" when none have displayModes (all visible by default)', () => {
    const type = docType([field('f1'), field('f2'), field('f3')]);
    const result = visibleFieldsForMode(type, 'full');
    expect(result).toHaveLength(3);
  });

  it('returns no fields for "teaser" when none opt in', () => {
    const type = docType([field('f1'), field('f2')]);
    const result = visibleFieldsForMode(type, 'teaser');
    expect(result).toHaveLength(0);
  });

  it('returns only fields with teaser:true', () => {
    const type = docType([
      field('f1', { teaser: true }),
      field('f2'),
      field('f3', { teaser: false }),
      field('f4', { teaser: true }),
    ]);
    const result = visibleFieldsForMode(type, 'teaser');
    expect(result.map((f) => f.fieldId)).toEqual(['f1', 'f4']);
  });

  it('returns only fields with list:true', () => {
    const type = docType([
      field('f1', { list: true }),
      field('f2'),
    ]);
    const result = visibleFieldsForMode(type, 'list');
    expect(result.map((f) => f.fieldId)).toEqual(['f1']);
  });

  it('returns empty array when type has no fields', () => {
    const type = docType([]);
    expect(visibleFieldsForMode(type, 'full')).toEqual([]);
  });
});

// ---------------------------------------------------------------------------
// ALL_DISPLAY_MODES
// ---------------------------------------------------------------------------

describe('ALL_DISPLAY_MODES', () => {
  it('contains full, teaser, and list', () => {
    expect(ALL_DISPLAY_MODES).toEqual(expect.arrayContaining(['full', 'teaser', 'list']));
    expect(ALL_DISPLAY_MODES).toHaveLength(3);
  });
});
