import { beforeEach, describe, expect, it } from 'vitest';
import { addPendingReview, isFinalAnswer, pendingReviewsFor, removePendingReview } from '../reviewOutbox';

const entry = (suggestionKey: string, at = Date.now()) => ({ documentId: 'doc-1', suggestionKey, decision: 'accept' as const, byName: 'Grace', at });

describe('review outbox (NFR #214)', () => {
  beforeEach(() => localStorage.clear());

  it('holds a verdict from the click until the server answers, first verdict per key', () => {
    addPendingReview(entry('agent:haiku~run-a@1'));
    addPendingReview({ ...entry('agent:haiku~run-a@1'), decision: 'reject' });
    addPendingReview(entry('agent:haiku~run-b@2'));
    expect(pendingReviewsFor('doc-1').map((r) => [r.suggestionKey, r.decision])).toEqual([
      ['agent:haiku~run-a@1', 'accept'], ['agent:haiku~run-b@2', 'accept'],
    ]);
    expect(pendingReviewsFor('doc-2')).toEqual([]);
    removePendingReview('doc-1', 'agent:haiku~run-a@1');
    expect(pendingReviewsFor('doc-1').map((r) => r.suggestionKey)).toEqual(['agent:haiku~run-b@2']);
  });

  it('drops entries older than a week', () => {
    addPendingReview(entry('old', Date.now() - 8 * 24 * 3600 * 1000));
    expect(pendingReviewsFor('doc-1')).toEqual([]);
  });

  it('keeps retrying network errors, 5xx, 401 and 429; a 4xx verdict is final', () => {
    expect(isFinalAnswer(new TypeError('Failed to fetch'))).toBe(false);
    expect(isFinalAnswer({ status: 503 })).toBe(false);
    expect(isFinalAnswer({ status: 401 })).toBe(false);
    expect(isFinalAnswer({ status: 429 })).toBe(false);
    expect(isFinalAnswer({ status: 409 })).toBe(true);
    expect(isFinalAnswer({ status: 400 })).toBe(true);
  });
});
