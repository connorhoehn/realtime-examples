// frontend/src/components/shared/__tests__/eventGlyphs.test.ts
//
// Tests for getEventGlyph (fallback, known entries) and getEventCategory
// (prefix-based category routing, default 'other'). Pure functions.

import { describe, it, expect } from 'vitest';
import { getEventGlyph, getEventCategory, eventGlyphs } from '../eventGlyphs';

// ---------------------------------------------------------------------------
// getEventGlyph
// ---------------------------------------------------------------------------

describe('getEventGlyph — known event types', () => {
  it('returns the pipeline.run.started glyph', () => {
    const g = getEventGlyph('pipeline.run.started');
    expect(g.icon).toBe('▶');
    expect(g.severity).toBe('info');
  });

  it('returns success severity for pipeline.run.completed', () => {
    expect(getEventGlyph('pipeline.run.completed').severity).toBe('success');
  });

  it('returns error severity for pipeline.run.failed', () => {
    expect(getEventGlyph('pipeline.run.failed').severity).toBe('error');
  });

  it('returns warning severity for pipeline.approval.requested', () => {
    expect(getEventGlyph('pipeline.approval.requested').severity).toBe('warning');
  });

  it('returns all entries from eventGlyphs correctly', () => {
    for (const [type, expected] of Object.entries(eventGlyphs)) {
      const g = getEventGlyph(type);
      expect(g).toBe(expected);
    }
  });
});

describe('getEventGlyph — unknown event type', () => {
  it('returns a fallback neutral glyph', () => {
    const g = getEventGlyph('completely.unknown.event');
    expect(g.severity).toBe('neutral');
    expect(g.icon).toBe('•');
  });

  it('returns a fallback for empty string', () => {
    const g = getEventGlyph('');
    expect(g.severity).toBe('neutral');
  });
});

// ---------------------------------------------------------------------------
// getEventCategory
// ---------------------------------------------------------------------------

describe('getEventCategory — pipeline lifecycle', () => {
  it('returns "lifecycle" for pipeline.run.*', () => {
    expect(getEventCategory('pipeline.run.started')).toBe('lifecycle');
    expect(getEventCategory('pipeline.run.failed')).toBe('lifecycle');
    expect(getEventCategory('pipeline.run.orphaned')).toBe('lifecycle');
  });

  it('returns "lifecycle" for pipeline.join.*', () => {
    expect(getEventCategory('pipeline.join.waiting')).toBe('lifecycle');
    expect(getEventCategory('pipeline.join.fired')).toBe('lifecycle');
  });
});

describe('getEventCategory — step events', () => {
  it('returns "step" for pipeline.step.*', () => {
    expect(getEventCategory('pipeline.step.started')).toBe('step');
    expect(getEventCategory('pipeline.step.completed')).toBe('step');
    expect(getEventCategory('pipeline.step.failed')).toBe('step');
  });
});

describe('getEventCategory — llm events', () => {
  it('returns "llm" for pipeline.llm.*', () => {
    expect(getEventCategory('pipeline.llm.prompt')).toBe('llm');
    expect(getEventCategory('pipeline.llm.token')).toBe('llm');
    expect(getEventCategory('pipeline.llm.stream.opened')).toBe('llm');
  });
});

describe('getEventCategory — approval events', () => {
  it('returns "approval" for pipeline.approval.*', () => {
    expect(getEventCategory('pipeline.approval.requested')).toBe('approval');
    expect(getEventCategory('pipeline.approval.recorded')).toBe('approval');
  });
});

describe('getEventCategory — doc events', () => {
  it('returns "activity" for doc.*', () => {
    expect(getEventCategory('doc.comment')).toBe('activity');
    expect(getEventCategory('doc.finalize')).toBe('activity');
    expect(getEventCategory('doc.add_item')).toBe('activity');
  });
});

describe('getEventCategory — social events', () => {
  it('returns "social" for social.*', () => {
    expect(getEventCategory('social.room.join')).toBe('social');
    expect(getEventCategory('social.like')).toBe('social');
    expect(getEventCategory('social.post.created')).toBe('social');
  });
});

describe('getEventCategory — unknown prefix', () => {
  it('returns "other" for unrecognized prefix', () => {
    expect(getEventCategory('custom.my.event')).toBe('other');
    expect(getEventCategory('')).toBe('other');
    expect(getEventCategory('unknown')).toBe('other');
  });
});
