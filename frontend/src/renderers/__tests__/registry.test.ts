// frontend/src/renderers/__tests__/registry.test.ts
//
// Tests for the renderer registry: field type CRUD, renderer registration,
// and the fallback chain (sectionType:viewMode → sectionType:* → *:viewMode → *:*).
// Uses unique type keys per test to avoid cross-test pollution from the
// module-level singleton.

import { describe, it, expect, vi } from 'vitest';
import {
  registerFieldType,
  getFieldType,
  getFieldTypes,
  registerRenderer,
  getRenderer,
  listRegisteredRenderers,
  type FieldTypeDefinition,
} from '../registry';

// ---------------------------------------------------------------------------
// Unique prefix helper to avoid cross-test registry pollution
// ---------------------------------------------------------------------------
let _seq = 0;
function uid(prefix: string): string {
  return `${prefix}-${++_seq}`;
}

const STUB_COMPONENT = vi.fn() as unknown as import('../types').SectionRenderer;

// ---------------------------------------------------------------------------
// Field type registry
// ---------------------------------------------------------------------------

describe('registerFieldType / getFieldType', () => {
  it('returns undefined for an unregistered type', () => {
    expect(getFieldType('definitely-not-registered-type')).toBeUndefined();
  });

  it('returns the registered definition', () => {
    const type = uid('ft');
    const def: FieldTypeDefinition = {
      type,
      label: 'Test',
      icon: '🔧',
      description: 'A test field type',
      rendererKeys: {},
      rendererLabels: {},
    };
    registerFieldType(def);
    expect(getFieldType(type)).toEqual(def);
  });

  it('overwrites on duplicate registration', () => {
    const type = uid('ft');
    registerFieldType({ type, label: 'Original', icon: '', description: '', rendererKeys: {}, rendererLabels: {} });
    registerFieldType({ type, label: 'Updated', icon: '', description: '', rendererKeys: {}, rendererLabels: {} });
    expect(getFieldType(type)?.label).toBe('Updated');
  });
});

describe('getFieldTypes', () => {
  it('includes all registered field types', () => {
    const type = uid('ft');
    registerFieldType({ type, label: 'X', icon: '', description: '', rendererKeys: {}, rendererLabels: {} });
    const all = getFieldTypes();
    expect(all.some((d) => d.type === type)).toBe(true);
  });
});

// ---------------------------------------------------------------------------
// Renderer registry — basic registration
// ---------------------------------------------------------------------------

describe('registerRenderer / getRenderer — exact match', () => {
  it('returns null when nothing is registered for a type+viewMode', () => {
    expect(getRenderer('totally-unknown', 'editor')).toBeNull();
  });

  it('returns the exact-match renderer', () => {
    const type = uid('rend');
    const comp = vi.fn() as unknown as import('../types').SectionRenderer;
    registerRenderer(type, 'editor', comp);
    expect(getRenderer(type, 'editor')).toBe(comp);
  });

  it('different viewModes return their respective renderers', () => {
    const type = uid('rend');
    const editorComp = vi.fn() as unknown as import('../types').SectionRenderer;
    const readerComp = vi.fn() as unknown as import('../types').SectionRenderer;
    registerRenderer(type, 'editor', editorComp);
    registerRenderer(type, 'reader', readerComp);
    expect(getRenderer(type, 'editor')).toBe(editorComp);
    expect(getRenderer(type, 'reader')).toBe(readerComp);
  });
});

// ---------------------------------------------------------------------------
// Renderer fallback chain
// ---------------------------------------------------------------------------

describe('getRenderer — fallback chain', () => {
  it('falls back to sectionType:* when no viewMode-specific renderer', () => {
    const type = uid('rend');
    const fallback = vi.fn() as unknown as import('../types').SectionRenderer;
    registerRenderer(type, '*', fallback);
    expect(getRenderer(type, 'editor')).toBe(fallback);
  });

  it('falls back to *:viewMode when no sectionType-specific renderer', () => {
    const catchAllViewMode = vi.fn() as unknown as import('../types').SectionRenderer;
    // Register a catch-all for 'ack' viewMode
    registerRenderer('*', 'ack', catchAllViewMode);
    const unknownType = uid('unknown-type');
    expect(getRenderer(unknownType, 'ack')).toBe(catchAllViewMode);
  });

  it('falls back to *:* as last resort', () => {
    const catchAll = vi.fn() as unknown as import('../types').SectionRenderer;
    registerRenderer('*', '*', catchAll);
    const unknownType = uid('absolutely-unknown');
    // This mode won't have been registered elsewhere
    expect(getRenderer(unknownType, 'editor')).not.toBeNull(); // picks up *:*
  });

  it('exact match takes precedence over wildcards', () => {
    const type = uid('rend');
    const exact = vi.fn() as unknown as import('../types').SectionRenderer;
    const wildcard = vi.fn() as unknown as import('../types').SectionRenderer;
    registerRenderer(type, 'editor', exact);
    registerRenderer(type, '*', wildcard);
    expect(getRenderer(type, 'editor')).toBe(exact);
  });

  it('treats null sectionType as *', () => {
    const catchAll = vi.fn() as unknown as import('../types').SectionRenderer;
    registerRenderer('*', '*', catchAll);
    expect(getRenderer(null, 'editor')).not.toBeNull();
  });

  it('treats undefined sectionType as *', () => {
    expect(getRenderer(undefined, 'editor')).not.toBeNull();
  });
});

// ---------------------------------------------------------------------------
// rendererType delegation
// ---------------------------------------------------------------------------

describe('getRenderer — rendererType delegation', () => {
  it('uses rendererType for renderer resolution when set on the field type', () => {
    const baseType = uid('base');
    const userType = uid('user');
    const comp = vi.fn() as unknown as import('../types').SectionRenderer;

    registerRenderer(baseType, 'editor', comp);
    registerFieldType({
      type: userType,
      label: 'User Type',
      icon: '',
      description: '',
      rendererKeys: {},
      rendererLabels: {},
      rendererType: baseType,
    });

    expect(getRenderer(userType, 'editor')).toBe(comp);
  });
});

// ---------------------------------------------------------------------------
// listRegisteredRenderers
// ---------------------------------------------------------------------------

describe('listRegisteredRenderers', () => {
  it('includes the registered sectionType and viewMode', () => {
    const type = uid('list-test');
    registerRenderer(type, 'editor', STUB_COMPONENT);
    const list = listRegisteredRenderers();
    const entry = list.find((e) => e.sectionType === type && e.viewMode === 'editor');
    expect(entry).toBeDefined();
    expect(entry?.component).toBe(STUB_COMPONENT);
  });
});
