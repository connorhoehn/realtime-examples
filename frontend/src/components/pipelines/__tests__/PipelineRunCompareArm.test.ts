// frontend/src/components/pipelines/__tests__/PipelineRunCompareArm.test.ts
//
// Coverage for the parseStepIdArm helper used by PipelineRunComparePage to
// detect scatter-arm rows. Confirms arm-suffix parsing matches the executor's
// stepId synthesis convention (1-based integer suffixes; dotted suffixes
// belong to nested scatters and are NOT treated as direct arms).

import { describe, test, expect } from 'vitest';
import { parseStepIdArm } from '../PipelineRunComparePage';

describe('parseStepIdArm', () => {
  test('returns the bare nodeId when no suffix is present', () => {
    expect(parseStepIdArm('crop')).toEqual({ baseNodeId: 'crop' });
    expect(parseStepIdArm('vision')).toEqual({ baseNodeId: 'vision' });
  });

  test('splits arm-suffixed stepIds into base + 1-based arm index', () => {
    expect(parseStepIdArm('crop:1')).toEqual({ baseNodeId: 'crop', armIndex: 1 });
    expect(parseStepIdArm('crop:2')).toEqual({ baseNodeId: 'crop', armIndex: 2 });
    expect(parseStepIdArm('adjust-bw:7')).toEqual({ baseNodeId: 'adjust-bw', armIndex: 7 });
  });

  test('preserves base nodeIds that contain a colon but no integer suffix', () => {
    // image:vision-analyze, image:crop — colons are part of the type-name
    // convention. The colon-separated portion must be an integer-only suffix
    // to qualify as an arm marker.
    expect(parseStepIdArm('image:vision-analyze')).toEqual({
      baseNodeId: 'image:vision-analyze',
    });
    expect(parseStepIdArm('image:crop')).toEqual({ baseNodeId: 'image:crop' });
  });

  test('rejects dotted suffixes (nested scatter arms belong to inner scatter)', () => {
    // nested scatter mints `crop:1.1`, `crop:1.2`, etc. Outer scatter's
    // direct-arm enumeration must skip these — they're surfaced by the
    // inner scatter's own row enumeration.
    expect(parseStepIdArm('crop:1.1')).toEqual({ baseNodeId: 'crop:1.1' });
    expect(parseStepIdArm('crop:2.3')).toEqual({ baseNodeId: 'crop:2.3' });
  });

  test('rejects non-integer suffixes', () => {
    expect(parseStepIdArm('crop:abc')).toEqual({ baseNodeId: 'crop:abc' });
    expect(parseStepIdArm('crop:0')).toEqual({ baseNodeId: 'crop:0' });
    expect(parseStepIdArm('crop:-1')).toEqual({ baseNodeId: 'crop:-1' });
  });

  test('rejects floating-point suffixes', () => {
    expect(parseStepIdArm('crop:1.5')).toEqual({ baseNodeId: 'crop:1.5' });
  });
});
