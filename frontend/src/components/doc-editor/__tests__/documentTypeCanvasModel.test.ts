/**
 * @vitest-environment jsdom
 */
// A known document type, seeded onto a PAGE.
//
// Two things are worth pinning here and they are different in kind.
//
// The first is the mapping: which field becomes which block, in what order, and
// what happens to a field the page has no block for. That is this file's own
// design and the tests read like the design.
//
// The second is the AGREEMENT between two packages. This transform hands
// distributed-core a macro payload as DATA; ui-components' renderers read the
// same macro back as TEXT, through their own hand-written parsers
// (`readTypedField`, `readActionItems`). Nothing in the type system connects
// those two, so a body this file emits could serialise to bytes uic declines to
// draw — and the symptom would be a YAML fence on the page, not a red test. So
// the bytes are compared, directly, against what uic's own authoring functions
// write.
//
// That check has already earned its keep: distributed-core's OWN `field()`
// builder (`macros.ts`) emits `key` / `fieldType` / `value`, and uic's
// `readTypedField` reads `label` / `type` / `value`. They do not agree, and a
// field macro built with the chassis helper renders as a fence. This transform
// therefore writes uic's shape deliberately, and this file is why that stays
// true.

import { describe, expect, it } from 'vitest';
import { serializeDocument } from 'distributed-core/applications/document';
import type { Block, MacroBlock } from 'distributed-core/applications/document';
import {
  actionItemsMacroText,
  fieldMacroText,
  readActionItems,
  readTypedField,
  readLinks,
} from '@connorhoehn/ui-components/diagram';
import { buildDocumentTypeCanvasModel } from '../migration/documentTypeCanvasModel';
import type { DocumentType, DocumentTypeField } from '../../../types/documentType';

function field(name: string, sectionType: string): DocumentTypeField {
  return {
    id: `f-${name}`,
    name,
    sectionType,
    required: false,
    defaultCollapsed: false,
    placeholder: `write the ${name} here…`,
    hiddenInModes: [],
    rendererOverrides: {},
  };
}

function docType(fields: DocumentTypeField[]): DocumentType {
  return {
    id: 'dt-1',
    name: 'Test Type',
    description: '',
    icon: '🧪',
    fields,
    createdAt: '2026-01-01T00:00:00.000Z',
    updatedAt: '2026-01-01T00:00:00.000Z',
  };
}

/** The YAML body a macro block serialises to — what the renderer will parse. */
function macroBody(block: Block): string {
  const md = serializeDocument({ frontMatter: {}, content: [block] });
  const lines = md.split('\n');
  return lines.slice(1, -2).join('\n');
}

function isMacro(block: Block, name: string): block is MacroBlock {
  return block.type === 'macro' && block.name === name;
}

describe('buildDocumentTypeCanvasModel — the mapping', () => {
  it('opens with the DOCUMENT title as an H1, not the type name', () => {
    const { doc } = buildDocumentTypeCanvasModel('Login button is dead', docType([]));
    expect(doc.content[0]).toEqual({
      type: 'heading',
      level: 1,
      content: [{ type: 'text', value: 'Login button is dead' }],
    });
  });

  it('turns each of the four typed field types into a field macro', () => {
    const { doc, report } = buildDocumentTypeCanvasModel(
      'Bug',
      docType([
        field('Severity', 'text'),
        field('Reported Date', 'date'),
        field('Occurrences', 'number'),
        field('Reproducible', 'boolean'),
      ]),
    );

    const macros = doc.content.filter((b): b is MacroBlock => isMacro(b, 'field'));
    expect(macros).toHaveLength(4);
    expect(macros.map((m) => m.data.type)).toEqual(['text', 'date', 'number', 'boolean']);
    expect(macros.map((m) => m.data.label)).toEqual([
      'Severity', 'Reported Date', 'Occurrences', 'Reproducible',
    ]);
    expect(report.fieldsSeeded).toBe(4);
    expect(report.degraded).toEqual([]);
  });

  // A `macro:field` prints its own `label:`. A heading above it would say the
  // field's name twice, and only one of the two would be the field.
  it('gives a typed field no heading of its own', () => {
    const { doc } = buildDocumentTypeCanvasModel('Bug', docType([field('Severity', 'text')]));
    expect(doc.content).toHaveLength(2);
    expect(doc.content[1]!.type).toBe('macro');
  });

  // "empty is a state, and it is stored by DELETING the key" — fieldText.ts. A
  // seeded `value: ''` would claim somebody answered with nothing.
  it('seeds a field UNANSWERED — no value key at all', () => {
    const { doc } = buildDocumentTypeCanvasModel('Retro', docType([field('Velocity', 'number')]));
    const macro = doc.content[1] as MacroBlock;
    expect('value' in macro.data).toBe(false);
    expect(readTypedField(macroBody(macro))?.value).toBeUndefined();
  });

  it('gives rich text a heading over an empty paragraph, and calls it no loss', () => {
    const { doc, report } = buildDocumentTypeCanvasModel(
      'Bug',
      docType([field('Steps to Reproduce', 'rich-text')]),
    );
    expect(doc.content[1]).toEqual({
      type: 'heading',
      level: 2,
      content: [{ type: 'text', value: 'Steps to Reproduce' }],
    });
    expect(doc.content[2]).toEqual({ type: 'paragraph', content: [] });
    expect(report.proseSeeded).toBe(1);
    expect(report.degraded).toEqual([]);
  });

  it('turns both list renderers into an empty, usable action-items block', () => {
    for (const sectionType of ['checklist', 'tasks']) {
      const { doc, report } = buildDocumentTypeCanvasModel(
        'Onboarding',
        docType([field('Week one', sectionType)]),
      );
      const macro = doc.content[2] as MacroBlock;
      expect(isMacro(macro, 'action-items')).toBe(true);
      // Readable as an empty checklist — which is what makes the block draw its
      // "+ Add item" row instead of falling through to a YAML fence.
      expect(readActionItems(macroBody(macro))).toEqual([]);
      expect(report.listsSeeded).toBe(1);
    }
  });

  it('seeds a link-block field as an empty links block', () => {
    const { doc, report } = buildDocumentTypeCanvasModel(
      'Runbook',
      docType([field('Resources', 'link-block')]),
    );
    const macro = doc.content[2] as MacroBlock;
    expect(isMacro(macro, 'links')).toBe(true);
    // Readable as an empty list — so the block draws "+ Add link" rather than
    // a YAML fence, and the section world's Resources block keeps its shape.
    expect(readLinks(macroBody(macro))).toEqual([]);
    expect(report.linksSeeded).toBe(1);
    expect(report.degraded).toEqual([]);
  });

  // A `macro:decision` requires a non-empty `decision:` sentence, so the only
  // way to seed one is to write the FIELD'S name in as the decision reached.
  // "Decisions Made" is not a decision.
  it('does NOT invent a decision block for a decisions field', () => {
    const { doc } = buildDocumentTypeCanvasModel(
      'Meeting',
      docType([field('Decisions Made', 'decisions')]),
    );
    expect(doc.content.some((b) => isMacro(b, 'decision'))).toBe(false);
    expect(doc.content[1]).toMatchObject({ type: 'heading', level: 2 });
  });

  // Honest degradation: the field's NAME survives as a heading so the document
  // still asks for it; only its TYPE is lost, and the loss is reported.
  it('keeps a field with no page block as a heading, and reports the loss', () => {
    const { doc, report } = buildDocumentTypeCanvasModel(
      'Vendor',
      docType([field('Architecture', 'diagram'), field('Contract PDF', 'file-upload')]),
    );
    expect(doc.content.filter((b) => b.type === 'heading')).toHaveLength(3); // H1 + two
    expect(report.degraded.map((d) => d.sectionType)).toEqual(['diagram', 'file-upload']);
    expect(report.degraded[0]!.name).toBe('Architecture');
  });

  it('preserves the declared field order rather than grouping the scalars', () => {
    const { doc } = buildDocumentTypeCanvasModel(
      'Mixed',
      docType([
        field('Summary', 'rich-text'),
        field('Owner', 'text'),
        field('Notes', 'rich-text'),
      ]),
    );
    expect(doc.content.map((b) => b.type)).toEqual([
      'heading', 'heading', 'paragraph', 'macro', 'heading', 'paragraph',
    ]);
  });

  it('skips an unnamed field rather than emitting a label-less macro', () => {
    const { doc, report } = buildDocumentTypeCanvasModel(
      'Broken',
      docType([field('   ', 'text')]),
    );
    expect(doc.content).toHaveLength(1);
    expect(report.degraded).toHaveLength(1);
  });
});

// The cross-package agreement. See the file header for why this is not
// redundant with the mapping tests above.
describe('buildDocumentTypeCanvasModel — the bytes ui-components will parse', () => {
  it('writes a field body byte-identical to fieldMacroText', () => {
    for (const type of ['text', 'date', 'number', 'boolean'] as const) {
      const { doc } = buildDocumentTypeCanvasModel('Doc', docType([field('Owner', type)]));
      expect(macroBody(doc.content[1]!)).toBe(fieldMacroText({ label: 'Owner', type }));
    }
  });

  it('writes an action-items body byte-identical to actionItemsMacroText([])', () => {
    const { doc } = buildDocumentTypeCanvasModel('Doc', docType([field('Tasks', 'checklist')]));
    expect(macroBody(doc.content[2]!)).toBe(actionItemsMacroText([]));
  });

  it('every seeded field macro reads back through readTypedField', () => {
    const { doc } = buildDocumentTypeCanvasModel(
      'Bug',
      docType([
        field('Severity', 'text'),
        field("Won't Fix Date", 'date'),
        field('Occurrences', 'number'),
        field('Reproducible', 'boolean'),
      ]),
    );
    const read = doc.content
      .filter((b): b is MacroBlock => isMacro(b, 'field'))
      .map((m) => readTypedField(macroBody(m)));
    expect(read.every((f) => f !== null)).toBe(true);
    expect(read.map((f) => f!.type)).toEqual(['text', 'date', 'number', 'boolean']);
    // The apostrophe is the one that would break a naive YAML emitter.
    expect(read[1]!.label).toBe("Won't Fix Date");
  });
});
