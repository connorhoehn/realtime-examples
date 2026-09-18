// The summary rail is the view a chat opens beside a conversation, so its job
// is to convey SHAPE. A flat numbered list is a lie about a branching pipeline:
// Content Moderation read "4 Condition, 5 Action, 6 Action", and 5 and 6 are
// not consecutive steps — they are the two sides of step 4.

import { describe, it, expect } from 'vitest';
import { render, screen } from '@testing-library/react';
import PipelineOverview from '../canvas/PipelineOverview';
import type { PipelineDefinition } from '../../../types/pipeline';

function def(nodes: unknown[], edges: unknown[]): PipelineDefinition {
  return { id: 'p', name: 'P', version: 1, nodes, edges } as unknown as PipelineDefinition;
}

const trigger = { id: 't', type: 'trigger', position: { x: 0, y: 0 }, data: { type: 'trigger', triggerType: 'manual' } };
const cond = { id: 'c', type: 'condition', position: { x: 1, y: 0 }, data: { type: 'condition', expression: 'x' } };
const yes = { id: 'yes', type: 'action', position: { x: 2, y: 0 }, data: { type: 'action', actionType: 'notify' } };
const no = { id: 'no', type: 'action', position: { x: 3, y: 0 }, data: { type: 'action', actionType: 'notify' } };

const e = (id: string, source: string, target: string, sourceHandle = 'out') =>
  ({ id, source, sourceHandle, target, targetHandle: 'in' });

function show(d: PipelineDefinition) {
  render(<PipelineOverview definition={d} issues={[]} onSelectNode={() => {}} />);
}

describe('PipelineOverview — branch structure', () => {
  it('marks the two sides of a condition rather than listing them in sequence', () => {
    show(def([trigger, cond, yes, no], [
      e('e1', 't', 'c'), e('e2', 'c', 'yes', 'true'), e('e3', 'c', 'no', 'false'),
    ]));
    expect(screen.getByTestId('overview-branch-yes')).toHaveTextContent('if true');
    expect(screen.getByTestId('overview-branch-no')).toHaveTextContent('if false');
  });

  it('leaves a plain linear step unmarked', () => {
    show(def([trigger, yes], [e('e1', 't', 'yes')]));
    expect(screen.queryByTestId('overview-branch-yes')).toBeNull();
  });

  it('names an error path, which is a branch people forget they wired', () => {
    show(def([trigger, yes], [e('e1', 't', 'yes', 'error')]));
    expect(screen.getByTestId('overview-branch-yes')).toHaveTextContent('on failure');
  });

  it('numbers fork branches from one, not zero', () => {
    const fork = { id: 'f', type: 'fork', position: { x: 1, y: 0 }, data: { type: 'fork', branchCount: 2 } };
    show(def([trigger, fork, yes], [e('e1', 't', 'f'), e('e2', 'f', 'yes', 'branch-1')]));
    expect(screen.getByTestId('overview-branch-yes')).toHaveTextContent('branch 2');
  });

  it('names approval sides', () => {
    const ap = { id: 'a', type: 'approval', position: { x: 1, y: 0 }, data: { type: 'approval' } };
    show(def([trigger, ap, yes], [e('e1', 't', 'a'), e('e2', 'a', 'yes', 'approved')]));
    expect(screen.getByTestId('overview-branch-yes')).toHaveTextContent('if approved');
  });
});

describe('PipelineOverview — step subtitle', () => {
  it('never shows a bare UUID, which answers nothing', () => {
    const uuid = '71f87995-55ee-4b78-b68c-c2e91ae32416';
    show(def([trigger, { ...yes, id: uuid }], [e('e1', 't', uuid)]));
    expect(screen.queryByText(uuid)).toBeNull();
  });

  it('prefers the authored label', () => {
    show(def([trigger, { ...yes, data: { type: 'action', label: 'Flag for review' } }], [e('e1', 't', 'yes')]));
    expect(screen.getByText('Flag for review')).toBeTruthy();
  });

  it('stays blank for a built-in, whose title already names it', () => {
    show(def([trigger, yes], [e('e1', 't', 'yes')]));
    // "Action" over "action" is the same word twice.
    expect(screen.queryByText('action')).toBeNull();
  });

  it('falls back to the kind, which separates one image step from another', () => {
    const crop = { id: 'k', type: 'image:crop', position: { x: 1, y: 0 }, data: { type: 'image:crop' } };
    show(def([trigger, crop], [e('e1', 't', 'k')]));
    expect(screen.getByText('image:crop')).toBeTruthy();
  });
});
