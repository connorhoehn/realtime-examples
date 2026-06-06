// frontend/src/components/pipelines/__tests__/freezeRun.test.tsx
//
// Unit tests for freezeRunIntoDefinition (pure function — no side effects).
// Pins down the contract:
//   1. Scatter nodes are removed from the output graph.
//   2. N CropNodes are appended with hardcoded bboxes from the run.
//   3. `frozenFromRunId` is set to the run id.
//   4. The original definition is NOT mutated.
//   5. Base nodes (non-scatter, non-template) are preserved verbatim.

import { describe, it, expect } from 'vitest';
import { freezeRunIntoDefinition } from '../persistence/freezeRun';
import type {
  PipelineDefinition,
  PipelineRun,
  PipelineNode,
  PipelineEdge,
} from '../../../types/pipeline';

// ---------------------------------------------------------------------------
// Factory helpers
// ---------------------------------------------------------------------------

function makeNode(
  overrides: Partial<PipelineNode> & { id: string; type: PipelineNode['type'] },
): PipelineNode {
  return {
    id: overrides.id,
    type: overrides.type,
    position: overrides.position ?? { x: 100, y: 100 },
    data: overrides.data ?? ({ type: overrides.type } as PipelineNode['data']),
  };
}

function makeEdge(
  id: string,
  source: string,
  sourceHandle: string,
  target: string,
  targetHandle: string,
): PipelineEdge {
  return { id, source, sourceHandle, target, targetHandle };
}

function makeDef(
  nodes: PipelineNode[],
  edges: PipelineEdge[],
): PipelineDefinition {
  return {
    id: 'orig-def',
    name: 'Test Pipeline',
    version: 3,
    status: 'published',
    nodes,
    edges,
    createdAt: '2026-01-01T00:00:00.000Z',
    updatedAt: '2026-01-02T00:00:00.000Z',
    createdBy: 'user-1',
  };
}

function makeRun(steps: PipelineRun['steps'] = {}): PipelineRun {
  return {
    id: 'run-abc',
    pipelineId: 'orig-def',
    pipelineVersion: 3,
    status: 'completed',
    triggeredBy: { triggerType: 'manual', payload: {} },
    ownerNodeId: 'node-1',
    startedAt: '2026-01-02T10:00:00.000Z',
    completedAt: '2026-01-02T10:00:10.000Z',
    currentStepIds: [],
    steps,
    context: {},
  };
}

// ---------------------------------------------------------------------------
// Tests
// ---------------------------------------------------------------------------

describe('freezeRunIntoDefinition', () => {
  it('does not mutate the original definition', () => {
    const trigger = makeNode({
      id: 'trig',
      type: 'trigger',
      data: { type: 'trigger', triggerType: 'manual' },
    });
    const scatter = makeNode({
      id: 'scatter1',
      type: 'scatter',
      data: { type: 'scatter', itemsPath: '$.steps.vision.output.regions' },
    });
    const crop = makeNode({
      id: 'crop1',
      type: 'image:crop',
      data: { type: 'image:crop' },
    });

    const originalNodes = [trigger, scatter, crop];
    const originalEdges = [
      makeEdge('e1', 'trig', 'out', 'scatter1', 'in'),
      makeEdge('e2', 'scatter1', 'out', 'crop1', 'in'),
    ];

    const def = makeDef([...originalNodes], [...originalEdges]);
    const run = makeRun({
      'crop1:1': {
        nodeId: 'crop1:1',
        status: 'completed',
        images: [
          {
            imageId: 'img-1',
            width: 100,
            height: 80,
            mimeType: 'image/png',
            bbox: { x: 10, y: 20, width: 50, height: 40 },
          },
        ],
      },
    });

    const originalDefString = JSON.stringify(def);
    freezeRunIntoDefinition(def, run);

    // Original definition must be unchanged.
    expect(JSON.stringify(def)).toBe(originalDefString);
  });

  it('removes scatter nodes from the frozen definition', () => {
    const trigger = makeNode({
      id: 'trig',
      type: 'trigger',
      data: { type: 'trigger', triggerType: 'manual' },
    });
    const scatter = makeNode({
      id: 'scatter1',
      type: 'scatter',
      data: { type: 'scatter', itemsPath: '$.steps.vision.output.regions' },
    });
    const crop = makeNode({
      id: 'crop1',
      type: 'image:crop',
      data: { type: 'image:crop' },
    });

    const def = makeDef(
      [trigger, scatter, crop],
      [
        makeEdge('e1', 'trig', 'out', 'scatter1', 'in'),
        makeEdge('e2', 'scatter1', 'out', 'crop1', 'in'),
      ],
    );

    const run = makeRun({
      'crop1:1': {
        nodeId: 'crop1:1',
        status: 'completed',
        images: [
          {
            imageId: 'img-1',
            width: 100,
            height: 80,
            mimeType: 'image/png',
            bbox: { x: 10, y: 20, width: 50, height: 40 },
          },
        ],
      },
    });

    const frozen = freezeRunIntoDefinition(def, run);

    const scatterInFrozen = frozen.nodes.filter((n) => n.type === 'scatter');
    expect(scatterInFrozen).toHaveLength(0);
  });

  it('appends N CropNodes with hardcoded bboxes matching the run arms', () => {
    const trigger = makeNode({
      id: 'trig',
      type: 'trigger',
      data: { type: 'trigger', triggerType: 'manual' },
    });
    const scatter = makeNode({
      id: 'scatter1',
      type: 'scatter',
      data: { type: 'scatter', itemsPath: '$.steps.vision.output.regions' },
    });
    const crop = makeNode({
      id: 'crop1',
      type: 'image:crop',
      data: { type: 'image:crop', bboxPath: '$.scatter.item.bbox' },
    });

    const def = makeDef(
      [trigger, scatter, crop],
      [
        makeEdge('e1', 'trig', 'out', 'scatter1', 'in'),
        makeEdge('e2', 'scatter1', 'out', 'crop1', 'in'),
      ],
    );

    const arm1Bbox = { x: 10, y: 20, width: 50, height: 40 };
    const arm2Bbox = { x: 60, y: 70, width: 30, height: 25 };

    const run = makeRun({
      'scatter1:1': { nodeId: 'scatter1:1', status: 'completed' },
      'scatter1:2': { nodeId: 'scatter1:2', status: 'completed' },
      'crop1:1': {
        nodeId: 'crop1:1',
        status: 'completed',
        images: [
          {
            imageId: 'img-1',
            width: 50,
            height: 40,
            mimeType: 'image/png',
            bbox: arm1Bbox,
          },
        ],
      },
      'crop1:2': {
        nodeId: 'crop1:2',
        status: 'completed',
        images: [
          {
            imageId: 'img-2',
            width: 30,
            height: 25,
            mimeType: 'image/png',
            bbox: arm2Bbox,
          },
        ],
      },
    });

    const frozen = freezeRunIntoDefinition(def, run);

    const cropNodes = frozen.nodes.filter((n) => n.type === 'image:crop');
    expect(cropNodes).toHaveLength(2);

    // Each CropNode should have the bbox baked in and bboxPath cleared.
    const bboxes = cropNodes.map((n) => (n.data as { bbox?: unknown }).bbox);
    expect(bboxes).toContainEqual(arm1Bbox);
    expect(bboxes).toContainEqual(arm2Bbox);

    // bboxPath should be undefined on frozen crop nodes.
    for (const cn of cropNodes) {
      expect((cn.data as { bboxPath?: string }).bboxPath).toBeUndefined();
    }
  });

  it('sets frozenFromRunId to the run id', () => {
    const trigger = makeNode({
      id: 'trig',
      type: 'trigger',
      data: { type: 'trigger', triggerType: 'manual' },
    });

    const def = makeDef([trigger], []);
    const run = makeRun();

    const frozen = freezeRunIntoDefinition(def, run) as PipelineDefinition & {
      frozenFromRunId?: string;
    };

    expect(frozen.frozenFromRunId).toBe('run-abc');
  });

  it('assigns a new id to the frozen definition', () => {
    const trigger = makeNode({
      id: 'trig',
      type: 'trigger',
      data: { type: 'trigger', triggerType: 'manual' },
    });

    const def = makeDef([trigger], []);
    const run = makeRun();

    const frozen = freezeRunIntoDefinition(def, run);

    expect(frozen.id).not.toBe(def.id);
    expect(frozen.id).toBeTruthy();
  });

  it('preserves base (non-scatter, non-template) nodes verbatim', () => {
    const trigger = makeNode({
      id: 'trig',
      type: 'trigger',
      data: { type: 'trigger', triggerType: 'manual' },
    });
    const vision = makeNode({
      id: 'vision1',
      type: 'image:vision-analyze',
      data: {
        type: 'image:vision-analyze',
        userPrompt: 'Describe',
        imageRefPath: '$.trigger.imageRef',
      },
    });
    const scatter = makeNode({
      id: 'scatter1',
      type: 'scatter',
      data: { type: 'scatter', itemsPath: '$.steps.vision1.output.regions' },
    });
    const crop = makeNode({
      id: 'crop1',
      type: 'image:crop',
      data: { type: 'image:crop' },
    });

    const def = makeDef(
      [trigger, vision, scatter, crop],
      [
        makeEdge('e1', 'trig', 'out', 'vision1', 'in'),
        makeEdge('e2', 'vision1', 'out', 'scatter1', 'in'),
        makeEdge('e3', 'scatter1', 'out', 'crop1', 'in'),
      ],
    );

    const run = makeRun({
      'crop1:1': {
        nodeId: 'crop1:1',
        status: 'completed',
        images: [
          {
            imageId: 'img-1',
            width: 50,
            height: 40,
            mimeType: 'image/png',
            bbox: { x: 0, y: 0, width: 50, height: 40 },
          },
        ],
      },
    });

    const frozen = freezeRunIntoDefinition(def, run);

    // trigger and vision should be in the frozen definition unchanged.
    const frozenTrigger = frozen.nodes.find((n) => n.id === 'trig');
    const frozenVision = frozen.nodes.find((n) => n.id === 'vision1');
    expect(frozenTrigger).toBeDefined();
    expect(frozenVision).toBeDefined();
    expect(frozenTrigger?.data.type).toBe('trigger');
    expect(frozenVision?.data.type).toBe('image:vision-analyze');
  });

  it('skips arms whose crop step is missing and collects a warning (Fix 3)', () => {
    // 3-arm run where arm 2's crop step is absent. The frozen definition
    // should contain exactly 2 CropNodes (arms 1 and 3), and a warning
    // should be pushed to the warnings array.
    const trigger = makeNode({
      id: 'trig',
      type: 'trigger',
      data: { type: 'trigger', triggerType: 'manual' },
    });
    const scatter = makeNode({
      id: 'scatter1',
      type: 'scatter',
      data: { type: 'scatter', itemsPath: '$.steps.vision.output.regions' },
    });
    const crop = makeNode({
      id: 'crop1',
      type: 'image:crop',
      data: { type: 'image:crop', bboxPath: '$.scatter.item.bbox' },
    });

    const def = makeDef(
      [trigger, scatter, crop],
      [
        makeEdge('e1', 'trig', 'out', 'scatter1', 'in'),
        makeEdge('e2', 'scatter1', 'out', 'crop1', 'in'),
      ],
    );

    const bbox1 = { x: 0, y: 0, width: 10, height: 10 };
    const bbox3 = { x: 20, y: 20, width: 10, height: 10 };

    // arm 2 step is intentionally absent — the run only recorded arms 1 and 3.
    const run = makeRun({
      'crop1:1': {
        nodeId: 'crop1:1',
        status: 'completed',
        images: [{ imageId: 'img-1', width: 10, height: 10, mimeType: 'image/png', bbox: bbox1 }],
      },
      // arm 2 missing entirely
      'crop1:3': {
        nodeId: 'crop1:3',
        status: 'completed',
        images: [{ imageId: 'img-3', width: 10, height: 10, mimeType: 'image/png', bbox: bbox3 }],
      },
    });

    const warnings: string[] = [];
    const frozen = freezeRunIntoDefinition(def, run, warnings);

    const cropNodes = frozen.nodes.filter((n) => n.type === 'image:crop');
    // arm 2 had no step record → should be skipped; only arms 1 and 3 survive.
    expect(cropNodes).toHaveLength(2);
    // A warning must have been collected for the missing arm.
    expect(warnings.length).toBeGreaterThan(0);
    expect(warnings[0]).toContain('arm 2');
  });

  it('excludes nested-scatter dotted arm suffixes from direct arm count (Fix 4)', () => {
    // Mixed step keys: crop:1, crop:2 are direct arms; crop:1.1, crop:1.2
    // are inner arms of a nested scatter and must NOT be counted as direct
    // arms of this scatter. The frozen def should have 2 CropNodes, not 4.
    const trigger = makeNode({
      id: 'trig',
      type: 'trigger',
      data: { type: 'trigger', triggerType: 'manual' },
    });
    const scatter = makeNode({
      id: 'scatter1',
      type: 'scatter',
      data: { type: 'scatter', itemsPath: '$.regions' },
    });
    const crop = makeNode({
      id: 'crop1',
      type: 'image:crop',
      data: { type: 'image:crop', bboxPath: '$.scatter.item.bbox' },
    });

    const def = makeDef(
      [trigger, scatter, crop],
      [
        makeEdge('e1', 'trig', 'out', 'scatter1', 'in'),
        makeEdge('e2', 'scatter1', 'out', 'crop1', 'in'),
      ],
    );

    const bboxA = { x: 0, y: 0, width: 10, height: 10 };
    const bboxB = { x: 50, y: 50, width: 10, height: 10 };

    const run = makeRun({
      'crop1:1': {
        nodeId: 'crop1:1',
        status: 'completed',
        images: [{ imageId: 'img-a', width: 10, height: 10, mimeType: 'image/png', bbox: bboxA }],
      },
      'crop1:2': {
        nodeId: 'crop1:2',
        status: 'completed',
        images: [{ imageId: 'img-b', width: 10, height: 10, mimeType: 'image/png', bbox: bboxB }],
      },
      // Nested-scatter inner arms — must NOT be counted as direct arms.
      'crop1:1.1': { nodeId: 'crop1:1.1', status: 'completed' },
      'crop1:1.2': { nodeId: 'crop1:1.2', status: 'completed' },
    });

    const frozen = freezeRunIntoDefinition(def, run);

    const cropNodes = frozen.nodes.filter((n) => n.type === 'image:crop');
    // Only direct arms (1 and 2) should produce CropNodes — dotted suffixes excluded.
    expect(cropNodes).toHaveLength(2);
  });

  it('bbox extraction falls back to step output.bbox when images array is absent', () => {
    const trigger = makeNode({
      id: 'trig',
      type: 'trigger',
      data: { type: 'trigger', triggerType: 'manual' },
    });
    const scatter = makeNode({
      id: 'scatter1',
      type: 'scatter',
      data: { type: 'scatter', itemsPath: '$.regions' },
    });
    const crop = makeNode({
      id: 'crop1',
      type: 'image:crop',
      data: { type: 'image:crop' },
    });

    const def = makeDef(
      [trigger, scatter, crop],
      [
        makeEdge('e1', 'trig', 'out', 'scatter1', 'in'),
        makeEdge('e2', 'scatter1', 'out', 'crop1', 'in'),
      ],
    );

    const fallbackBbox = { x: 5, y: 6, width: 20, height: 15 };

    const run = makeRun({
      'crop1:1': {
        nodeId: 'crop1:1',
        status: 'completed',
        output: { bbox: fallbackBbox },
      },
    });

    const frozen = freezeRunIntoDefinition(def, run);

    const cropNodes = frozen.nodes.filter((n) => n.type === 'image:crop');
    expect(cropNodes).toHaveLength(1);
    expect((cropNodes[0].data as { bbox?: unknown }).bbox).toEqual(fallbackBbox);
  });
});
