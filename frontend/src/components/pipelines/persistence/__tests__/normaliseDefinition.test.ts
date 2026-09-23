import { describe, it, expect } from 'vitest';
import { KIND_WORK_TYPE } from '@connorhoehn/realtime-modules/client';
import { normaliseDefinition, normaliseDefinitions } from '../normaliseDefinition';
import type { PipelineDefinition } from '../../../../types/pipeline';

// A definition the way platform-api lists it: the directory metadata (`kind`,
// `workType`, `route`) is already there, so only the nodes can need repair.
function def(nodes: unknown[]): PipelineDefinition {
  return {
    id: 'p', name: 'p', version: 1, nodes, edges: [],
    kind: 'workflow', workType: KIND_WORK_TYPE.workflow, route: [],
  } as unknown as PipelineDefinition;
}

/** The same without the metadata — a local-cache or imported definition. */
function bareDef(nodes: unknown[]): PipelineDefinition {
  const { kind: _k, workType: _w, route: _r, ...rest } = def(nodes);
  return rest as PipelineDefinition;
}

describe('normaliseDefinition', () => {
  it('gives a node with no data the type its node claims', () => {
    const out = normaliseDefinition(def([{ id: 'l', type: 'llm', position: { x: 0, y: 0 } }]));
    expect(out.nodes[0].data).toEqual({ type: 'llm' });
  });

  it('repairs a data object that omits its type', () => {
    const out = normaliseDefinition(
      def([{ id: 'l', type: 'llm', position: { x: 0, y: 0 }, data: { model: 'claude-opus-5' } }]),
    );
    expect(out.nodes[0].data).toEqual({ type: 'llm', model: 'claude-opus-5' });
  });

  it('keeps every other field on a partial data object', () => {
    const out = normaliseDefinition(
      def([{ id: 'a', type: 'action', position: { x: 0, y: 0 }, data: { actionType: 'notify' } }]),
    );
    expect((out.nodes[0].data as { actionType?: string }).actionType).toBe('notify');
  });

  // Callers memoise on the definition; a new object every load would rerun
  // layout and validation on a pipeline that had not changed.
  it('returns the same object when nothing needed repairing', () => {
    const input = def([{ id: 'l', type: 'llm', position: { x: 0, y: 0 }, data: { type: 'llm' } }]);
    expect(normaliseDefinition(input)).toBe(input);
  });

  it('leaves a well-formed node untouched', () => {
    const input = def([{ id: 'l', type: 'llm', position: { x: 0, y: 0 }, data: { type: 'llm', model: 'm' } }]);
    expect(normaliseDefinition(input).nodes[0].data).toEqual({ type: 'llm', model: 'm' });
  });

  it('infers the directory metadata a definition arrived without', () => {
    const out = normaliseDefinition(
      bareDef([{ id: 't', type: 'trigger', position: { x: 0, y: 0 }, data: { type: 'trigger', command: '/doc' } }]),
    );
    expect(out.kind).toBe('workflow');
    expect(out.workType).toBe(KIND_WORK_TYPE.workflow);
    expect(out.route).toEqual(['/doc']);
  });

  it('survives a definition with no nodes array at all', () => {
    expect(() => normaliseDefinition({ id: 'p' } as unknown as PipelineDefinition)).not.toThrow();
  });

  it('passes null through', () => {
    expect(normaliseDefinition(null)).toBeNull();
  });

  it('normalises a list, and keeps it identical when nothing changed', () => {
    const clean = [def([{ id: 'a', type: 'action', position: { x: 0, y: 0 }, data: { type: 'action' } }])];
    expect(normaliseDefinitions(clean)).toBe(clean);
    const dirty = [def([{ id: 'a', type: 'action', position: { x: 0, y: 0 } }])];
    expect(normaliseDefinitions(dirty)[0].nodes[0].data).toEqual({ type: 'action' });
  });
});
