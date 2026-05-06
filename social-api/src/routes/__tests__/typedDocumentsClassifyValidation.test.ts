// social-api/src/routes/__tests__/typedDocumentsClassifyValidation.test.ts
//
// Unit tests for classifyValidationError — the pure classifier that maps
// ValidationError messages to metric labels.

import { classifyValidationError } from '../typedDocuments';

describe('classifyValidationError', () => {
    describe('required_field', () => {
        test('matches "is required" messages', () => {
            expect(classifyValidationError('field "title" is required')).toBe('required_field');
            expect(classifyValidationError('field "name" is required and cannot be empty')).toBe('required_field');
            expect(classifyValidationError('field "tags" is required (at least one value)')).toBe('required_field');
        });
    });

    describe('type_mismatch', () => {
        test('matches "expects a" messages', () => {
            expect(classifyValidationError('field "count" expects a finite number')).toBe('type_mismatch');
            expect(classifyValidationError('field "active" expects a boolean')).toBe('type_mismatch');
            expect(classifyValidationError('field "name" expects a string value')).toBe('type_mismatch');
        });

        test('matches "expects an" messages', () => {
            expect(classifyValidationError('field "date" expects an ISO date')).toBe('type_mismatch');
        });

        test('matches "type mismatch" messages', () => {
            expect(classifyValidationError('field "score" type mismatch')).toBe('type_mismatch');
        });

        test('matches "cannot have unlimited cardinality" messages', () => {
            expect(classifyValidationError('field "active" cannot have unlimited cardinality for boolean')).toBe('type_mismatch');
        });
    });

    describe('reference_type_mismatch', () => {
        test('matches "is type X, expected Y" pattern', () => {
            expect(classifyValidationError('field "ref" is type Book, expected Article')).toBe('reference_type_mismatch');
        });
    });

    describe('reference_not_found', () => {
        test('matches "not found" messages', () => {
            expect(classifyValidationError('field "ref": referenced document abc-123 not found')).toBe('reference_not_found');
        });

        test('matches "does not exist" messages', () => {
            expect(classifyValidationError('referenced document does not exist')).toBe('reference_not_found');
        });
    });

    describe('enum_invalid', () => {
        test('matches "not in the configured options" messages', () => {
            expect(classifyValidationError('field "status" value "unknown" is not in the configured options')).toBe('enum_invalid');
        });
    });

    describe('schema_invalid', () => {
        test('matches "unknown field" messages', () => {
            expect(classifyValidationError('unknown field "extraField"')).toBe('schema_invalid');
        });

        test('matches "must be an object keyed" messages', () => {
            expect(classifyValidationError('values must be an object keyed by fieldId')).toBe('schema_invalid');
        });
    });

    describe('validation_rule', () => {
        test('matches "length" messages', () => {
            expect(classifyValidationError('field "bio" exceeds max length of 500')).toBe('validation_rule');
        });

        test('matches "below min" messages', () => {
            expect(classifyValidationError('field "price" is below min 0')).toBe('validation_rule');
        });

        test('matches "above max" messages', () => {
            expect(classifyValidationError('field "age" is above max 120')).toBe('validation_rule');
        });

        test('matches "does not match" messages (regex)', () => {
            expect(classifyValidationError('field "email" does not match required pattern')).toBe('validation_rule');
        });

        test('matches "must be" messages', () => {
            expect(classifyValidationError('field "accepted" must be true')).toBe('validation_rule');
        });
    });

    describe('other', () => {
        test('returns "other" for unrecognized messages', () => {
            expect(classifyValidationError('something unexpected happened')).toBe('other');
            expect(classifyValidationError('')).toBe('other');
        });
    });
});
