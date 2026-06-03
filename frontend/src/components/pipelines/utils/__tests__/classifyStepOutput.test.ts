// frontend/src/components/pipelines/utils/__tests__/classifyStepOutput.test.ts
//
// Tests for classifyStepOutput — the discriminator that routes
// `step.output` to the right ui-components composite in PipelineRunsPanel.
// Load-bearing: a misclassification means the wrong viewer renders.

import { describe, it, expect } from 'vitest';
import { classifyStepOutput } from '../classifyStepOutput';

describe('classifyStepOutput', () => {
  it('returns "unknown" for null / undefined / empty', () => {
    expect(classifyStepOutput(undefined)).toBe('unknown');
    expect(classifyStepOutput(null)).toBe('unknown');
    expect(classifyStepOutput({})).toBe('unknown');
  });

  it('classifies a JudgmentResult by judgmentId + criteria + overallScore', () => {
    const output = {
      judgmentId: 'jdg_1',
      criteria: [{ criterionId: 'a', score: 0.8, rawScore: 4, rationale: 'r', passed: true }],
      overallScore: 0.8,
      overallVerdict: 'pass',
    };
    expect(classifyStepOutput(output)).toBe('judgment');
  });

  it('refuses to classify a partial JudgmentResult as one', () => {
    // missing criteria array
    expect(classifyStepOutput({ judgmentId: 'jdg_1', overallScore: 0.8 })).toBe('unknown');
    // missing overallScore
    expect(classifyStepOutput({ judgmentId: 'jdg_1', criteria: [] })).toBe('unknown');
    // judgmentId not a string
    expect(classifyStepOutput({ judgmentId: 42, criteria: [], overallScore: 0.5 })).toBe('unknown');
  });

  it('classifies a VisionResult by caption alone', () => {
    expect(classifyStepOutput({ caption: 'A cat on a chair.' })).toBe('vision');
  });

  it('classifies a VisionResult by tags array alone', () => {
    expect(classifyStepOutput({ tags: ['cat', 'chair'] })).toBe('vision');
  });

  it('classifies a VisionResult even with extra fields', () => {
    const output = {
      caption: 'c',
      imageUrl: 'https://x',
      people: [],
      objects: [],
      tags: ['t'],
      model: { endpointId: 'ec2-vision', latencyMs: 100 },
    };
    expect(classifyStepOutput(output)).toBe('vision');
  });

  it('prefers "judgment" when a row carries BOTH discriminators (defensive)', () => {
    // shouldn't happen in practice but make the precedence explicit.
    const output = {
      judgmentId: 'jdg_1',
      criteria: [{ criterionId: 'a', score: 0.5, rawScore: 3, rationale: 'r', passed: false }],
      overallScore: 0.5,
      caption: 'should be ignored',
      tags: ['ignored'],
    };
    expect(classifyStepOutput(output)).toBe('judgment');
  });

  it('returns "unknown" for an llm-step response (caller falls back to llmResponse path)', () => {
    expect(classifyStepOutput({ response: 'Some LLM text', tokensIn: 100 })).toBe('unknown');
  });

  it('returns "unknown" for a vision result that also has a judgmentId field (must not double-route)', () => {
    // A vision response with judgmentId would be malformed; the absence
    // check on judgmentId in the vision branch protects against it.
    expect(
      classifyStepOutput({
        judgmentId: 'jdg_oops',
        caption: 'c',
        tags: ['t'],
      }),
    ).toBe('unknown');
  });
});
