// Content Moderation raises "has no error handler" five times, once per action.
// In the rail — 552px beside a conversation — that is five near-identical
// sentences the reader has to diff to see it is one issue about five steps.

import { describe, it, expect } from 'vitest';
import { groupIssues } from '../canvas/PipelineOverview';
import type { ValidationIssue } from '../../../types/pipeline';

const warn = (code: string, nodeId: string, message = 'no error handler'): ValidationIssue =>
  ({ code, severity: 'warning', message, nodeId } as ValidationIssue);
const err = (code: string, nodeId: string): ValidationIssue =>
  ({ code, severity: 'error', message: 'broken', nodeId } as ValidationIssue);

describe('groupIssues', () => {
  it('collapses one warning code across many nodes into a single entry', () => {
    const out = groupIssues([warn('NO_ERROR_HANDLER', 'a'), warn('NO_ERROR_HANDLER', 'b'), warn('NO_ERROR_HANDLER', 'c')]);
    expect(out).toHaveLength(1);
    expect(out[0].nodeIds).toEqual(['a', 'b', 'c']);
  });

  // Most messages name their node, so collapsing by code alone would put one
  // node's sentence over a group that included others it was not about.
  it('does not merge same-code warnings whose sentences differ', () => {
    const out = groupIssues([
      warn('NO_ERROR_HANDLER', 'a', "llm node 'x' has no error handler"),
      warn('NO_ERROR_HANDLER', 'b', "action node 'y' has no error handler"),
    ]);
    expect(out).toHaveLength(2);
  });

  it('keeps different warning codes apart', () => {
    const out = groupIssues([warn('NO_ERROR_HANDLER', 'a'), warn('DUPLICATE_NAME', 'b')]);
    expect(out.map((g) => g.code)).toEqual(['NO_ERROR_HANDLER', 'DUPLICATE_NAME']);
  });

  // A blocking problem is fixed one at a time, and there are rarely five.
  it('does not group errors', () => {
    const out = groupIssues([err('MISSING_CONFIG', 'a'), err('MISSING_CONFIG', 'b')]);
    expect(out).toHaveLength(2);
  });

  it('keeps errors ahead of warnings, in the order given', () => {
    const out = groupIssues([err('E', 'a'), warn('W', 'b')]);
    expect(out[0].severity).toBe('error');
    expect(out[1].severity).toBe('warning');
  });

  it('survives an issue with no nodeId', () => {
    const out = groupIssues([{ code: 'NO_TRIGGER', severity: 'error', message: 'x' } as ValidationIssue]);
    expect(out[0].nodeIds).toEqual([]);
  });

  it('groups only identical sentences, so the message always fits every node in it', () => {
    const out = groupIssues([warn('C', 'a', 'same'), warn('C', 'b', 'same'), warn('C', 'c', 'other')]);
    expect(out).toHaveLength(2);
    expect(out[0].nodeIds).toEqual(['a', 'b']);
    expect(out[1].nodeIds).toEqual(['c']);
  });
});
