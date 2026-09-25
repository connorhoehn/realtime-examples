#!/usr/bin/env node
// scripts/seed-media-photo-masks.mjs
//
// Subject masks for the "New York walk" sample set (scripts/seed-media-photos.mjs),
// so the photo editor's Masks tab and scope select have something real.
//
// There is no segmentation step in the pipeline system (platform-api
// pipeline/image/* has none; Nova inpainting's `maskPrompt` makes a mask it
// never returns), so the masks are the model's seeded form: outlines derived
// from how the seed PAINTED each walker. The seed's own `paintInPage` is
// replayed here against a recording canvas (same seeded RNG, same draw
// order), and each walker's coat `roundRect` gives its position and height.
// The outlines go to `PUT /api/media/edits/:fileId/masks`, which rasterizes
// them to an 8-bit PNG and stores it by content hash (`mask-<sha256>`).
//
// Per photo: "People" (every walker, n subjects) and, with two or more,
// "Person on left" / "Person on right"; with one, "Person". Idempotent: the
// same outline rasterizes to the same bytes, so a rerun rewrites the same
// blob ids and the same HEAD masks. Versions are never touched.
//
//   node scripts/seed-media-photo-masks.mjs [--dry-run]

import { createHash } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const API = process.env.PLATFORM_API_URL || 'http://127.0.0.1:13001';
const DRY = process.argv.includes('--dry-run');
const FOLDER = 'audit-new-york-walk';
const W = 1568, H = 1045, TW = 512;

function token(sub) {
  const payload = Buffer.from(JSON.stringify({ sub, email: `${sub}@local.dev`, org_id: process.env.WORK_GRAPH_ORG || 'dev-org', exp: 9999999999 })).toString('base64url');
  return `eyJhbGciOiJub25lIn0.${payload}.dev`;
}
const AUTH = { Authorization: `Bearer ${token('media-walker')}`, 'Content-Type': 'application/json' };

/** Pull `SHOTS` and `paintInPage` out of the photo seed, so the two can never drift apart. */
async function loadSeed() {
  const src = await readFile(path.join(here, 'seed-media-photos.mjs'), 'utf8');
  const shots = /const SHOTS = (\[[\s\S]*?\n\]);/.exec(src);
  const paint = /(function paintInPage\([\s\S]*?\n\})\n/.exec(src);
  if (!shots || !paint) throw new Error('seed-media-photos.mjs: SHOTS / paintInPage not found');
  // eslint-disable-next-line no-new-func
  return { SHOTS: new Function(`return ${shots[1]}`)(), paintInPage: new Function(`return ${paint[1]}`)() };
}

/** A 2D context that draws nothing and records every coat (`roundRect`). */
function recordingDocument(coats) {
  const noop = () => {};
  const ctx = new Proxy({}, {
    get(target, prop) {
      if (prop in target) return target[prop];
      if (prop === 'roundRect') return (x, y, w, h) => coats.push({ x, y, w, h });
      if (prop === 'createLinearGradient' || prop === 'createRadialGradient') return () => ({ addColorStop: noop });
      if (prop === 'getImageData') return (_x, _y, w, h) => ({ data: new Uint8ClampedArray(w * h * 4) });
      return noop;
    },
    set(target, prop, value) { target[prop] = value; return true; },
  });
  return {
    createElement: () => ({ width: 0, height: 0, getContext: () => ctx, toDataURL: () => 'data:,' }),
  };
}

/** A walker's outline from its coat: head, shoulders, hips, feet — normalized 0..1. */
function outline({ x, y, w, h: coatH }) {
  const h = coatH / 0.38;
  const px = x + w / 2;
  const foot = y + h * 0.82;
  const pts = [
    [px - w * 0.16, foot - h * 0.99], [px + w * 0.16, foot - h * 0.99],
    [px + w * 0.2, foot - h * 0.84], [px + w * 0.55, foot - h * 0.8],
    [px + w * 0.52, foot - h * 0.44], [px + w * 0.46, foot + h * 0.005],
    [px - w * 0.46, foot + h * 0.005], [px - w * 0.52, foot - h * 0.44],
    [px - w * 0.55, foot - h * 0.8], [px - w * 0.2, foot - h * 0.84],
  ];
  return pts.map(([a, b]) => [Math.min(1, Math.max(0, +(a / W).toFixed(4))), Math.min(1, Math.max(0, +(b / H).toFixed(4)))]);
}

function masksFor(coats) {
  if (coats.length === 0) return [];
  const byX = [...coats].sort((a, b) => a.x - b.x);
  const all = byX.map(outline);
  const masks = [{ maskId: 'people', label: 'People', kind: 'people', subjects: coats.length, polygons: all }];
  if (coats.length === 1) masks.push({ maskId: 'person', label: 'Person', kind: 'subject', polygons: [all[0]] });
  else {
    masks.push({ maskId: 'person-left', label: 'Person on left', kind: 'subject', polygons: [all[0]] });
    masks.push({ maskId: 'person-right', label: 'Person on right', kind: 'subject', polygons: [all[all.length - 1]] });
  }
  return masks;
}

async function main() {
  const { SHOTS, paintInPage } = await loadSeed();
  let written = 0;
  for (const shot of SHOTS) {
    const name = `L10406${String(shot.n).padStart(2, '0')}.DNG`;
    const fileId = createHash('sha256').update(`${FOLDER}/${name}`).digest('hex');
    const coats = [];
    globalThis.document = recordingDocument(coats);
    paintInPage({ ...shot, W, H, TW });
    const masks = masksFor(coats);
    if (DRY) { console.log(`${name} ${fileId.slice(0, 12)} → ${masks.map((m) => m.label).join(', ') || '(no people)'}`); continue; }
    if (masks.length === 0) continue;
    const res = await fetch(`${API}/api/media/edits/${fileId}/masks`, { method: 'PUT', headers: AUTH, body: JSON.stringify({ masks }) });
    if (!res.ok) throw new Error(`PUT masks ${name} ${res.status} ${await res.text()}`);
    const out = await res.json();
    written += 1;
    console.log(`${name}  ${out.masks.map((m) => `${m.label} mask-${m.blobHash.slice(0, 10)}`).join(' · ')}`);
  }
  if (!DRY) console.log(`masks written for ${written} photos`);
}

main().catch((err) => { console.error(err); process.exit(1); });
