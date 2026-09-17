import { describe, it, expect } from 'vitest';
import type { PipelineNode, PipelineEdge, NodeType } from '../../../../types/pipeline';
import { explainPayloadConnection, resolveEmitted } from '../payloadTypes';

function node(id: string, type: string): PipelineNode {
  return {
    id,
    type: type as NodeType,
    position: { x: 0, y: 0 },
    data: { type: 'transform', label: id } as PipelineNode['data'],
  };
}

function edge(source: string, target: string, sourceHandle = 'out'): PipelineEdge {
  return { id: `${source}->${target}`, source, sourceHandle, target, targetHandle: 'in' };
}

describe('payload-aware connection checks', () => {
  it('refuses vision output into an image transform', () => {
    const nodes = [node('tag', 'image:vision-tag'), node('resize', 'image:resize')];
    const v = explainPayloadConnection('tag', 'out', 'resize', nodes, []);
    expect(v.ok).toBe(false);
    if (!v.ok) expect(v.reason).toContain('data object');
  });

  it('allows an image transform into another image transform', () => {
    const nodes = [node('crop', 'image:crop'), node('resize', 'image:resize')];
    expect(explainPayloadConnection('crop', 'out', 'resize', nodes, []).ok).toBe(true);
  });

  it('refuses an error output into a step that needs pixels', () => {
    const nodes = [node('crop', 'image:crop'), node('save', 'image:save')];
    const v = explainPayloadConnection('crop', 'error', 'save', nodes, []);
    expect(v.ok).toBe(false);
    if (!v.ok) expect(v.reason).toContain('error');
  });

  it('allows an error output into a generic handler', () => {
    const nodes = [node('crop', 'image:crop'), node('notify', 'action')];
    expect(explainPayloadConnection('crop', 'error', 'notify', nodes, []).ok).toBe(true);
  });

  it('allows an LLM prompt into image:generate, which makes pixels from text', () => {
    const nodes = [node('llm', 'llm'), node('gen', 'image:generate')];
    expect(explainPayloadConnection('llm', 'out', 'gen', nodes, []).ok).toBe(true);
  });

  it('carries an image through a condition to a transform', () => {
    const nodes = [node('src', 'image-source'), node('cond', 'condition'), node('resize', 'image:resize')];
    const edges = [edge('src', 'cond')];
    expect(resolveEmitted('cond', 'true', nodes, edges)).toBe('image');
    expect(explainPayloadConnection('cond', 'true', 'resize', nodes, edges).ok).toBe(true);
  });

  it('still refuses data routed through a condition into a transform', () => {
    const nodes = [node('tag', 'image:vision-tag'), node('cond', 'condition'), node('resize', 'image:resize')];
    const edges = [edge('tag', 'cond')];
    expect(explainPayloadConnection('cond', 'true', 'resize', nodes, edges).ok).toBe(false);
  });

  it('says nothing when a pass-through is fed two different kinds', () => {
    const nodes = [
      node('src', 'image-source'),
      node('tag', 'image:vision-tag'),
      node('join', 'join'),
      node('resize', 'image:resize'),
    ];
    const edges = [edge('src', 'join'), edge('tag', 'join')];
    expect(resolveEmitted('join', 'out', nodes, edges)).toBe('any');
    expect(explainPayloadConnection('join', 'out', 'resize', nodes, edges).ok).toBe(true);
  });

  it('never refuses an unknown server-registered kind', () => {
    const nodes = [node('x', 'transcription:transcribe'), node('resize', 'image:resize')];
    expect(explainPayloadConnection('x', 'out', 'resize', nodes, []).ok).toBe(true);
  });

  it('never refuses a trigger, whose payload could be anything', () => {
    const nodes = [node('t', 'trigger'), node('src', 'image-source'), node('crop', 'image:crop')];
    expect(explainPayloadConnection('t', 'out', 'crop', nodes, []).ok).toBe(true);
    expect(explainPayloadConnection('t', 'out', 'src', nodes, []).ok).toBe(true);
  });

  it('terminates on a cyclic pass-through chain', () => {
    const nodes = [node('a', 'condition'), node('b', 'condition')];
    const edges = [edge('a', 'b'), edge('b', 'a')];
    expect(resolveEmitted('a', 'true', nodes, edges)).toBe('any');
  });
});
