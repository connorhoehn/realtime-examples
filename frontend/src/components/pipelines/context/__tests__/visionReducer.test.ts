// frontend/src/components/pipelines/context/__tests__/visionReducer.test.ts
//
// Coverage for the PipelineRunsContext reducer's image-vision event
// handlers. These cases regressed once (silent default-case fallthrough
// from a colon-form mismatch — see commit ee884bf), so freezing the
// happy paths + a few edge cases prevents another quiet drop.

import { describe, test, expect } from 'vitest';
import { reduceEvent } from '../PipelineRunsContext';
import type { PipelineRun } from '../../../../types/pipeline';

const RUN_ID = 'run_1';
const STEP_ID = 'step_vision';
const PIPELINE_ID = 'pl_42';
const IMAGE_ID = 'img_abc';
const NOW = '2026-06-04T10:00:00.000Z';

function baseState(): Record<string, PipelineRun> {
  return {
    [RUN_ID]: {
      id: RUN_ID,
      pipelineId: PIPELINE_ID,
      pipelineVersion: 1,
      status: 'running',
      startedAt: NOW,
      triggeredBy: { userId: 'u1', triggerType: 'manual' },
      steps: {},
      currentStepIds: [],
    },
  };
}

describe('PipelineRunsContext reducer — pipeline.image.vision.* events', () => {
  test('started seeds step.vision with model + hasSchema flag', () => {
    const next = reduceEvent(baseState(), 'pipeline.image.vision.started', {
      runId: RUN_ID,
      stepId: STEP_ID,
      pipelineId: PIPELINE_ID,
      imageId: IMAGE_ID,
      visionModel: 'claude-sonnet-4-6',
      hasSchema: true,
      at: NOW,
    });
    const vision = next[RUN_ID]?.steps[STEP_ID]?.vision;
    expect(vision).toBeDefined();
    expect(vision?.imageId).toBe(IMAGE_ID);
    expect(vision?.visionModel).toBe('claude-sonnet-4-6');
    expect(vision?.hasSchema).toBe(true);
    expect(vision?.response).toBe('');
    expect(vision?.tokensSeen).toBe(0);
    expect(vision?.analyzed).toBeUndefined();
  });

  test('token accumulates response from delta (Wave 13b: delta-only) + tracks max seq', () => {
    let s = reduceEvent(baseState(), 'pipeline.image.vision.started', {
      runId: RUN_ID, stepId: STEP_ID, pipelineId: PIPELINE_ID,
      imageId: IMAGE_ID, visionModel: 'sonnet', hasSchema: false, at: NOW,
    });
    // Wave 13b: send only delta — no accumulated field
    s = reduceEvent(s, 'pipeline.image.vision.token', {
      runId: RUN_ID, stepId: STEP_ID, pipelineId: PIPELINE_ID,
      imageId: IMAGE_ID, seq: 1, delta: 'Hello', at: NOW,
    });
    s = reduceEvent(s, 'pipeline.image.vision.token', {
      runId: RUN_ID, stepId: STEP_ID, pipelineId: PIPELINE_ID,
      imageId: IMAGE_ID, seq: 2, delta: ' world', at: NOW,
    });
    const v = s[RUN_ID]?.steps[STEP_ID]?.vision;
    // Client-side accumulation: 'Hello' + ' world' = 'Hello world'
    expect(v?.response).toBe('Hello world');
    expect(v?.tokensSeen).toBe(2);
  });

  test('token arriving before started lazily synthesizes the slot (delta-only)', () => {
    const next = reduceEvent(baseState(), 'pipeline.image.vision.token', {
      runId: RUN_ID, stepId: STEP_ID, pipelineId: PIPELINE_ID,
      imageId: IMAGE_ID, seq: 1, delta: 'A', at: NOW,
    });
    const v = next[RUN_ID]?.steps[STEP_ID]?.vision;
    expect(v).toBeDefined();
    expect(v?.response).toBe('A');
    expect(v?.tokensSeen).toBe(1);
  });

  test('analyzed freezes result + usage tokens + costUsd', () => {
    let s = reduceEvent(baseState(), 'pipeline.image.vision.started', {
      runId: RUN_ID, stepId: STEP_ID, pipelineId: PIPELINE_ID,
      imageId: IMAGE_ID, visionModel: 'sonnet', hasSchema: false, at: NOW,
    });
    s = reduceEvent(s, 'pipeline.image.vision.analyzed', {
      runId: RUN_ID,
      stepId: STEP_ID,
      pipelineId: PIPELINE_ID,
      visionId: 'vis_1',
      imageId: IMAGE_ID,
      visionModel: 'sonnet',
      result: { caption: 'A red apple', extracted: null },
      usage: { inputTokens: 100, outputTokens: 80 },
      costUsd: 0.0036,
      latencyMs: 1200,
      at: NOW,
    });
    const v = s[RUN_ID]?.steps[STEP_ID]?.vision;
    expect(v?.analyzed).toBe(true);
    expect(v?.tokensIn).toBe(100);
    expect(v?.tokensOut).toBe(80);
    expect(v?.costUsd).toBe(0.0036);
    expect((v?.result as { caption: string })?.caption).toBe('A red apple');
  });

  test('failed populates failure {reason, error} on the slot', () => {
    let s = reduceEvent(baseState(), 'pipeline.image.vision.started', {
      runId: RUN_ID, stepId: STEP_ID, pipelineId: PIPELINE_ID,
      imageId: IMAGE_ID, visionModel: 'sonnet', hasSchema: false, at: NOW,
    });
    s = reduceEvent(s, 'pipeline.image.vision.failed', {
      runId: RUN_ID, stepId: STEP_ID, pipelineId: PIPELINE_ID,
      reason: 'malformed', error: 'no JSON found in response', at: NOW,
    });
    const v = s[RUN_ID]?.steps[STEP_ID]?.vision;
    expect(v?.failure?.reason).toBe('malformed');
    expect(v?.failure?.error).toBe('no JSON found in response');
  });

  test('failed arriving before started synthesizes the slot with just failure', () => {
    const next = reduceEvent(baseState(), 'pipeline.image.vision.failed', {
      runId: RUN_ID, stepId: STEP_ID, pipelineId: PIPELINE_ID,
      reason: 'image-fetch', error: 'imageId not found', at: NOW,
    });
    const v = next[RUN_ID]?.steps[STEP_ID]?.vision;
    expect(v?.failure?.reason).toBe('image-fetch');
    expect(v?.response).toBe('');
  });

  test('unknown event types fall through to the same state reference', () => {
    const initial = baseState();
    const after = reduceEvent(initial, 'pipeline.image.vision.UNKNOWN', {
      runId: RUN_ID, stepId: STEP_ID,
    });
    // Returning the same reference is the no-op contract for unknown events.
    expect(after).toBe(initial);
  });

  test('events for an unknown runId leave state unchanged', () => {
    const initial = baseState();
    const after = reduceEvent(initial, 'pipeline.image.vision.token', {
      runId: 'run_GHOST',
      stepId: STEP_ID,
      pipelineId: PIPELINE_ID,
      imageId: IMAGE_ID,
      seq: 1,
      delta: 'x',
      at: NOW,
    });
    expect(after).toBe(initial);
  });

  test('payload without runId is ignored (no throw)', () => {
    const initial = baseState();
    const after = reduceEvent(initial, 'pipeline.image.vision.token', {
      stepId: STEP_ID, delta: 'oops',
    });
    expect(after).toBe(initial);
  });

  // Colon-form is what platform-api emits internally; the gateway's
  // pipeline-bridge re-keys to dot-form before delivering to the
  // frontend (mapBusEventToWireEvent in src/pipeline-bridge/pipeline-bridge.ts).
  // The reducer accepts ONLY dot-form — colon-form should fall through
  // to no-op so we don't accidentally double-handle.
  test('colon-form vision events do NOT match the reducer (wire is dot-form)', () => {
    const initial = baseState();
    const after = reduceEvent(initial, 'pipeline:image:vision:started', {
      runId: RUN_ID, stepId: STEP_ID, pipelineId: PIPELINE_ID,
      imageId: IMAGE_ID, visionModel: 'sonnet', hasSchema: false, at: NOW,
    });
    expect(after).toBe(initial);
  });

  // Audit wave 9 — regression freeze for the started-after-token race.
  // In reconnect/replay paths tokens can arrive before started; the
  // reducer used to wipe accumulated tokens when started landed late.
  test('started after token preserves the accumulated response (delta-only)', () => {
    let s = reduceEvent(baseState(), 'pipeline.image.vision.token', {
      runId: RUN_ID, stepId: STEP_ID, pipelineId: PIPELINE_ID,
      imageId: IMAGE_ID, seq: 1, delta: 'Hello', at: NOW,
    });
    s = reduceEvent(s, 'pipeline.image.vision.token', {
      runId: RUN_ID, stepId: STEP_ID, pipelineId: PIPELINE_ID,
      imageId: IMAGE_ID, seq: 2, delta: ' world', at: NOW,
    });
    // Now started lands LATE — should not blow away the tokens.
    s = reduceEvent(s, 'pipeline.image.vision.started', {
      runId: RUN_ID, stepId: STEP_ID, pipelineId: PIPELINE_ID,
      imageId: IMAGE_ID, visionModel: 'sonnet', hasSchema: false, at: NOW,
    });
    const v = s[RUN_ID]?.steps[STEP_ID]?.vision;
    expect(v?.response).toBe('Hello world');
    expect(v?.tokensSeen).toBe(2);
    // But the started event fields ARE applied (filled in over synthesized empties).
    expect(v?.imageId).toBe(IMAGE_ID);
    expect(v?.visionModel).toBe('sonnet');
  });

  // Audit wave 9 — `started` on a retry must clear any prior `failure`
  // and `analyzed` flags so the UI doesn't show stale terminal state.
  test('started clears prior failure flag (retry case)', () => {
    let s = reduceEvent(baseState(), 'pipeline.image.vision.started', {
      runId: RUN_ID, stepId: STEP_ID, pipelineId: PIPELINE_ID,
      imageId: IMAGE_ID, visionModel: 'sonnet', hasSchema: false, at: NOW,
    });
    s = reduceEvent(s, 'pipeline.image.vision.failed', {
      runId: RUN_ID, stepId: STEP_ID, pipelineId: PIPELINE_ID,
      reason: 'malformed', error: 'no JSON', at: NOW,
    });
    // Retry begins — fresh started.
    s = reduceEvent(s, 'pipeline.image.vision.started', {
      runId: RUN_ID, stepId: STEP_ID, pipelineId: PIPELINE_ID,
      imageId: IMAGE_ID, visionModel: 'sonnet', hasSchema: false, at: NOW,
    });
    const v = s[RUN_ID]?.steps[STEP_ID]?.vision;
    expect(v?.failure).toBeUndefined();
    expect(v?.analyzed).toBeUndefined();
  });

  test('started clears prior analyzed flag on retry', () => {
    let s = reduceEvent(baseState(), 'pipeline.image.vision.started', {
      runId: RUN_ID, stepId: STEP_ID, pipelineId: PIPELINE_ID,
      imageId: IMAGE_ID, visionModel: 'sonnet', hasSchema: false, at: NOW,
    });
    s = reduceEvent(s, 'pipeline.image.vision.analyzed', {
      runId: RUN_ID, stepId: STEP_ID, pipelineId: PIPELINE_ID,
      visionId: 'vis_1', imageId: IMAGE_ID, visionModel: 'sonnet',
      result: { caption: 'first', extracted: null },
      usage: { inputTokens: 1, outputTokens: 1 }, costUsd: 0.001, latencyMs: 100, at: NOW,
    });
    // Retry — started again.
    s = reduceEvent(s, 'pipeline.image.vision.started', {
      runId: RUN_ID, stepId: STEP_ID, pipelineId: PIPELINE_ID,
      imageId: IMAGE_ID, visionModel: 'sonnet', hasSchema: false, at: NOW,
    });
    const v = s[RUN_ID]?.steps[STEP_ID]?.vision;
    expect(v?.analyzed).toBeUndefined();
    expect(v?.result).toBeUndefined();
  });
});
