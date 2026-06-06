// frontend/src/components/pipelines/context/__tests__/imageProducedReducer.test.ts
//
// Coverage for the PipelineRunsContext reducer's pipeline.step.image.produced
// + pipeline.step.fanout cases — these are the typed events DC d0639fe5
// added for scatter / fan-out pipelines. Without these reducer cases,
// `step.images[]` would stay empty at runtime and CropNode bodies would
// never render their thumbnails even though every other layer of the
// stack works correctly.

import { describe, test, expect } from 'vitest';
import { reduceEvent } from '../PipelineRunsContext';
import type { PipelineRun } from '../../../../types/pipeline';

const RUN_ID = 'run_1';
const STEP_ID = 'crop:1';
const PIPELINE_ID = 'pl_42';
const NOW = '2026-06-06T12:00:00.000Z';

function baseState(): Record<string, PipelineRun> {
  return {
    [RUN_ID]: {
      id: RUN_ID,
      pipelineId: PIPELINE_ID,
      pipelineVersion: 1,
      status: 'running',
      startedAt: NOW,
      triggeredBy: { userId: 'u1', triggerType: 'manual' },
      steps: {
        [STEP_ID]: { nodeId: 'crop', status: 'running', startedAt: NOW },
      },
      currentStepIds: [STEP_ID],
    },
  };
}

describe('PipelineRunsContext reducer — pipeline.step.image.produced', () => {
  test('appends an ImagePreview to step.images', () => {
    const next = reduceEvent(baseState(), 'pipeline.step.image.produced', {
      runId: RUN_ID,
      stepId: STEP_ID,
      imageId: 'img_crop_1',
      width: 200,
      height: 150,
      mimeType: 'image/png',
      bbox: { x: 10, y: 5, width: 200, height: 150 },
      at: NOW,
    });
    const step = next[RUN_ID]!.steps[STEP_ID];
    expect(step.images).toBeDefined();
    expect(step.images).toHaveLength(1);
    expect(step.images![0]).toEqual({
      imageId: 'img_crop_1',
      width: 200,
      height: 150,
      mimeType: 'image/png',
      bbox: { x: 10, y: 5, width: 200, height: 150 },
    });
  });

  test('subsequent image:produced events append in order', () => {
    let state = reduceEvent(baseState(), 'pipeline.step.image.produced', {
      runId: RUN_ID,
      stepId: STEP_ID,
      imageId: 'img_1',
      width: 100,
      height: 100,
      mimeType: 'image/png',
      at: NOW,
    });
    state = reduceEvent(state, 'pipeline.step.image.produced', {
      runId: RUN_ID,
      stepId: STEP_ID,
      imageId: 'img_2',
      width: 200,
      height: 200,
      mimeType: 'image/png',
      at: NOW,
    });
    const images = state[RUN_ID]!.steps[STEP_ID].images!;
    expect(images).toHaveLength(2);
    expect(images.map((i) => i.imageId)).toEqual(['img_1', 'img_2']);
  });

  test('event without bbox omits the bbox field (no undefined leakage)', () => {
    const next = reduceEvent(baseState(), 'pipeline.step.image.produced', {
      runId: RUN_ID,
      stepId: STEP_ID,
      imageId: 'src_thumb',
      width: 800,
      height: 600,
      mimeType: 'image/jpeg',
      at: NOW,
    });
    const preview = next[RUN_ID]!.steps[STEP_ID].images![0];
    expect(preview.bbox).toBeUndefined();
    expect(Object.keys(preview).sort()).toEqual(['height', 'imageId', 'mimeType', 'width']);
  });

  test('unknown runId is a no-op (event for a run we have not seen)', () => {
    const before = baseState();
    const after = reduceEvent(before, 'pipeline.step.image.produced', {
      runId: 'ghost_run',
      stepId: 'crop:1',
      imageId: 'img_x',
      width: 1,
      height: 1,
      mimeType: 'image/png',
      at: NOW,
    });
    expect(after).toEqual(before);
  });

  test('handles arm-suffixed stepIds (scatter projection path)', () => {
    // Mint step records for two arms and confirm each receives its own
    // preview append.
    const state: Record<string, PipelineRun> = {
      [RUN_ID]: {
        ...baseState()[RUN_ID]!,
        steps: {
          'crop:1': { nodeId: 'crop', status: 'running', startedAt: NOW },
          'crop:2': { nodeId: 'crop', status: 'running', startedAt: NOW },
        },
        currentStepIds: ['crop:1', 'crop:2'],
      },
    };
    let next = reduceEvent(state, 'pipeline.step.image.produced', {
      runId: RUN_ID,
      stepId: 'crop:1',
      imageId: 'img_arm1',
      width: 80,
      height: 60,
      mimeType: 'image/png',
      at: NOW,
    });
    next = reduceEvent(next, 'pipeline.step.image.produced', {
      runId: RUN_ID,
      stepId: 'crop:2',
      imageId: 'img_arm2',
      width: 80,
      height: 60,
      mimeType: 'image/png',
      at: NOW,
    });
    expect(next[RUN_ID]!.steps['crop:1'].images![0].imageId).toBe('img_arm1');
    expect(next[RUN_ID]!.steps['crop:2'].images![0].imageId).toBe('img_arm2');
  });

  test('deduplicates re-delivered image events by imageId (reconnect guard)', () => {
    // Simulate the same event arriving twice (gateway reconnect re-delivery).
    const firstDelivery = reduceEvent(baseState(), 'pipeline.step.image.produced', {
      runId: RUN_ID,
      stepId: STEP_ID,
      imageId: 'img_dedup',
      width: 100,
      height: 80,
      mimeType: 'image/png',
      at: NOW,
    });
    // Deliver the exact same event again.
    const secondDelivery = reduceEvent(firstDelivery, 'pipeline.step.image.produced', {
      runId: RUN_ID,
      stepId: STEP_ID,
      imageId: 'img_dedup',
      width: 100,
      height: 80,
      mimeType: 'image/png',
      at: NOW,
    });
    // The images array must contain exactly one entry, not two.
    const images = secondDelivery[RUN_ID]!.steps[STEP_ID].images!;
    expect(images).toHaveLength(1);
    expect(images[0].imageId).toBe('img_dedup');
    // The state reference should be unchanged on the second delivery (pure no-op).
    expect(secondDelivery).toBe(firstDelivery);
  });
});

describe('PipelineRunsContext reducer — pipeline.step.fanout', () => {
  test('records fanoutCount on the scatter source step output', () => {
    const state: Record<string, PipelineRun> = {
      [RUN_ID]: {
        ...baseState()[RUN_ID]!,
        steps: {
          scatter: { nodeId: 'scatter', status: 'running', startedAt: NOW },
        },
      },
    };
    const next = reduceEvent(state, 'pipeline.step.fanout', {
      runId: RUN_ID,
      stepId: 'scatter',
      count: 4,
      at: NOW,
    });
    expect((next[RUN_ID]!.steps.scatter.output as Record<string, unknown>).fanoutCount).toBe(4);
  });

  test('preserves an existing output object when adding fanoutCount', () => {
    const state: Record<string, PipelineRun> = {
      [RUN_ID]: {
        ...baseState()[RUN_ID]!,
        steps: {
          scatter: {
            nodeId: 'scatter',
            status: 'running',
            startedAt: NOW,
            output: { items: [1, 2, 3] },
          },
        },
      },
    };
    const next = reduceEvent(state, 'pipeline.step.fanout', {
      runId: RUN_ID,
      stepId: 'scatter',
      count: 3,
      at: NOW,
    });
    const out = next[RUN_ID]!.steps.scatter.output as Record<string, unknown>;
    expect(out.items).toEqual([1, 2, 3]);
    expect(out.fanoutCount).toBe(3);
  });
});
