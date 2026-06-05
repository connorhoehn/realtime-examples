// frontend/src/components/pipelines/__tests__/visionTemplates.test.ts
//
// Validates the three vision-based templates added to the pipeline gallery —
// Receipt OCR, Photo Auto-tag, Business Card Extractor. Mirrors the structure
// of newTemplates.test.ts: each is built with a stub user id, walked through
// `validatePipeline`, and asserted to produce zero errors. Adds vision-specific
// shape checks (image:vision-analyze node present + has a valid imageRefPath
// + has an outputSchema for extract-mode flows).

import { describe, test, expect } from 'vitest';
import { pipelineTemplates } from '../templates';
import { validatePipeline } from '../validation/validatePipeline';

const VISION_TEMPLATE_IDS = [
  'receipt-ocr',
  'photo-auto-tag',
  'business-card-extractor',
] as const;

describe('vision pipeline templates', () => {
  test.each(VISION_TEMPLATE_IDS)(
    '%s is registered in the templates gallery',
    (id) => {
      const template = pipelineTemplates.find((t) => t.id === id);
      expect(template).toBeDefined();
      expect(template!.tags).toContain('vision');
    },
  );

  test.each(VISION_TEMPLATE_IDS)(
    '%s builds a PipelineDefinition with zero validation errors',
    (id) => {
      const template = pipelineTemplates.find((t) => t.id === id);
      expect(template, `template ${id} not found`).toBeDefined();

      const def = template!.build('test-user');
      const result = validatePipeline(def);

      if (result.errors.length > 0) {
        // eslint-disable-next-line no-console
        console.error(`[${id}] validation errors:`, result.errors);
      }
      expect(result.errors).toEqual([]);
      expect(result.isValid).toBe(true);

      // Exactly one trigger, set to 'manual' (vision flows are user-initiated).
      const triggers = def.nodes.filter((n) => n.type === 'trigger');
      expect(triggers).toHaveLength(1);
      expect(triggers[0]!.data.type).toBe('trigger');
      if (triggers[0]!.data.type === 'trigger') {
        expect(triggers[0]!.data.triggerType).toBe('manual');
      }
    },
  );

  test.each(VISION_TEMPLATE_IDS)(
    '%s contains a vision node with a valid imageRefPath + outputSchema',
    (id) => {
      const template = pipelineTemplates.find((t) => t.id === id)!;
      const def = template.build('test-user');

      const vision = def.nodes.find((n) => n.type === 'image:vision-analyze');
      expect(vision, `${id} should declare a vision node`).toBeDefined();

      if (vision && vision.data.type === 'image:vision-analyze') {
        // Path matches the trigger-context convention used by the Run modal.
        expect(vision.data.imageRefPath).toMatch(/^\$\.trigger\.[a-zA-Z0-9_]+(?:\.imageId)?$/);
        expect(vision.data.userPrompt.length).toBeGreaterThan(0);
        // All three templates run in extract mode (return structured JSON).
        expect(vision.data.outputSchema).toBeDefined();
        expect((vision.data.outputSchema as { type: string }).type).toBe('object');
      }
    },
  );

  // Wave 11: vision templates auto-publish (matching other templates) so
  // users can run them immediately from the gallery without a manual publish step.
  test('vision templates ship in published status (Wave 11: auto-publish)', () => {
    for (const id of VISION_TEMPLATE_IDS) {
      const template = pipelineTemplates.find((t) => t.id === id)!;
      const def = template.build('test-user');
      expect(def.status).toBe('published');
      expect(def.publishedVersion).toBe(1);
    }
  });

  test('receipt-ocr extract schema declares merchant/items/total fields', () => {
    const template = pipelineTemplates.find((t) => t.id === 'receipt-ocr')!;
    const def = template.build('test-user');
    const vision = def.nodes.find((n) => n.type === 'image:vision-analyze')!;
    const schema = (vision.data as { outputSchema: { properties: Record<string, unknown> } }).outputSchema;
    expect(schema.properties).toHaveProperty('merchant');
    expect(schema.properties).toHaveProperty('items');
    expect(schema.properties).toHaveProperty('total');
  });

  test('photo-auto-tag extract schema declares caption + tags', () => {
    const template = pipelineTemplates.find((t) => t.id === 'photo-auto-tag')!;
    const def = template.build('test-user');
    const vision = def.nodes.find((n) => n.type === 'image:vision-analyze')!;
    const schema = (vision.data as { outputSchema: { properties: Record<string, unknown>; required: string[] } }).outputSchema;
    expect(schema.properties).toHaveProperty('caption');
    expect(schema.properties).toHaveProperty('tags');
    expect(schema.required).toContain('caption');
    expect(schema.required).toContain('tags');
  });

  test('business-card-extractor extract schema declares contact fields', () => {
    const template = pipelineTemplates.find((t) => t.id === 'business-card-extractor')!;
    const def = template.build('test-user');
    const vision = def.nodes.find((n) => n.type === 'image:vision-analyze')!;
    const schema = (vision.data as { outputSchema: { properties: Record<string, unknown> } }).outputSchema;
    expect(schema.properties).toHaveProperty('name');
    expect(schema.properties).toHaveProperty('emails');
    expect(schema.properties).toHaveProperty('phones');
  });

  test('vision template names are stable (registry identity)', () => {
    const names = VISION_TEMPLATE_IDS.map((id) => {
      const t = pipelineTemplates.find((x) => x.id === id);
      return t?.name;
    });
    expect(names).toEqual(['Receipt OCR', 'Photo Auto-tag', 'Business Card Extractor']);
  });
});

// ---------------------------------------------------------------------------
// Appended by Wave 14 — userPrompt quality assertions
// ---------------------------------------------------------------------------

describe('vision templates — userPrompt quality', () => {
  test('receipt-ocr userPrompt contains receipt-domain keywords', () => {
    const template = pipelineTemplates.find((t) => t.id === 'receipt-ocr')!;
    const def = template.build('test-user');
    const vision = def.nodes.find((n) => n.type === 'image:vision-analyze')!;
    const userPrompt = (vision.data as { userPrompt: string }).userPrompt.toLowerCase();
    const hasKeyword =
      userPrompt.includes('receipt') ||
      userPrompt.includes('merchant') ||
      userPrompt.includes('total');
    expect(hasKeyword).toBe(true);
  });

  test('photo-auto-tag userPrompt contains photo-domain keywords', () => {
    const template = pipelineTemplates.find((t) => t.id === 'photo-auto-tag')!;
    const def = template.build('test-user');
    const vision = def.nodes.find((n) => n.type === 'image:vision-analyze')!;
    const userPrompt = (vision.data as { userPrompt: string }).userPrompt.toLowerCase();
    const hasKeyword =
      userPrompt.includes('tags') ||
      userPrompt.includes('photo') ||
      userPrompt.includes('caption');
    expect(hasKeyword).toBe(true);
  });

  test('business-card-extractor userPrompt contains contact-domain keywords', () => {
    const template = pipelineTemplates.find((t) => t.id === 'business-card-extractor')!;
    const def = template.build('test-user');
    const vision = def.nodes.find((n) => n.type === 'image:vision-analyze')!;
    const userPrompt = (vision.data as { userPrompt: string }).userPrompt.toLowerCase();
    const hasKeyword =
      userPrompt.includes('business card') ||
      userPrompt.includes('contact') ||
      userPrompt.includes('name') ||
      userPrompt.includes('email');
    expect(hasKeyword).toBe(true);
  });
});
