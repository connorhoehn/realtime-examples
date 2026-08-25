#!/usr/bin/env node
// scripts/seed-document-types.mjs
//
// Seed starter document types into platform-api so /documents is usable.
//
// WHY THIS EXISTS (2026-08-24): the dev stack's dynamodb-local runs
// `-sharedDb` with NO volume and NO -dbPath — pure in-memory. Every DDB
// pod crash wipes every table. The operator's document types (and their
// "templates and all that jazz") died in exactly such a restart; the
// /documents page then renders an empty create modal because
// GET /api/document-types returns {"items":[]}. Pipelines merely LOOKED
// immune because the e2e suites keep re-creating them.
//
// Idempotent by NAME: an existing type with the same name is left
// untouched, so this can run after every wipe (or every tilt up) without
// duplicating. Field shape mirrors what the DocumentTypeWizard and
// scaffoldPrerequisites.ts POST — validated server-side by
// platform-api src/routes/documentTypes.ts (VALID_FIELD_TYPES /
// VALID_WIDGETS).
//
// Usage:
//   node scripts/seed-document-types.mjs                # seed defaults
//   PLATFORM_API=http://localhost:13001 node scripts/seed-document-types.mjs
//
// The durable fix is DDB persistence (add -dbPath + a volume to the
// dynamodb deployment, or finish the managed-nosql-store swap) — that is
// deploy config and deliberately not done here.

import { randomUUID } from 'node:crypto';

const API = process.env.PLATFORM_API ?? 'http://localhost:13001';

const WIDGET_BY_TYPE = {
  text: 'text_field',
  long_text: 'textarea',
  number: 'number_input',
  date: 'date_picker',
  boolean: 'checkbox',
  enum: 'select',
  reference: 'reference_picker',
};

const field = (name, fieldType, opts = {}) => ({
  fieldId: randomUUID(),
  name,
  fieldType,
  widget: WIDGET_BY_TYPE[fieldType],
  cardinality: 1,
  required: opts.required ?? false,
  helpText: opts.helpText ?? '',
  ...(opts.options ? { options: opts.options } : {}),
});

const STARTER_TYPES = [
  {
    name: 'Meeting Notes',
    description: 'Notes, decisions, and action items from a meeting or call.',
    icon: '📝',
    fields: [
      field('Title', 'text', { required: true }),
      field('Date', 'date', { required: true }),
      field('Attendees', 'text'),
      field('Summary', 'long_text'),
      field('Decisions', 'long_text'),
      field('Action items', 'long_text'),
    ],
  },
  {
    name: 'Design Doc',
    description: 'A technical design proposal with status tracking.',
    icon: '📐',
    fields: [
      field('Title', 'text', { required: true }),
      field('Status', 'enum', {
        required: true,
        options: ['draft', 'in review', 'approved', 'superseded'],
      }),
      field('Problem', 'long_text', { required: true }),
      field('Proposal', 'long_text'),
      field('Alternatives considered', 'long_text'),
      field('Review date', 'date'),
    ],
  },
  {
    name: 'Incident Report',
    description: 'Post-incident writeup: timeline, impact, and follow-ups.',
    icon: '🚨',
    fields: [
      field('Title', 'text', { required: true }),
      field('Severity', 'enum', {
        required: true,
        options: ['sev1', 'sev2', 'sev3'],
      }),
      field('Started at', 'date', { required: true }),
      field('Resolved', 'boolean'),
      field('Impact', 'long_text'),
      field('Timeline', 'long_text'),
      field('Follow-ups', 'long_text'),
    ],
  },
  {
    name: 'Call Transcript',
    description: 'A transcribed call recording with speaker notes.',
    icon: '🎙️',
    fields: [
      field('Title', 'text', { required: true }),
      field('Call date', 'date'),
      field('Participants', 'text'),
      field('Transcript', 'long_text', { required: true }),
      field('Highlights', 'long_text'),
    ],
  },
];

async function main() {
  const listRes = await fetch(`${API}/api/document-types`);
  if (!listRes.ok) {
    console.error(`GET /api/document-types -> ${listRes.status}; is platform-api up at ${API}?`);
    process.exit(1);
  }
  const existing = ((await listRes.json()).items ?? []).map((t) => t.name.toLowerCase());

  let created = 0;
  let skipped = 0;
  for (const t of STARTER_TYPES) {
    if (existing.includes(t.name.toLowerCase())) {
      skipped += 1;
      console.log(`= ${t.name} (exists, untouched)`);
      continue;
    }
    const res = await fetch(`${API}/api/document-types`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(t),
    });
    if (!res.ok) {
      console.error(`✗ ${t.name}: HTTP ${res.status} ${await res.text()}`);
      process.exitCode = 1;
      continue;
    }
    const body = await res.json();
    created += 1;
    console.log(`+ ${t.name} (${body.typeId ?? body.item?.typeId ?? 'created'})`);
  }
  console.log(`done: ${created} created, ${skipped} already present`);
}

await main();
