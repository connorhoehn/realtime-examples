#!/usr/bin/env node
// scripts/seed-media-photos.mjs
//
// Seeds the "New York walk" set the photo editor mockup shows
// (docs/design/media-photo-editor/PLAN.md §6): twelve street scenes, painted
// procedurally in a headless Chromium canvas — no personal photos, nothing
// read from outside this repo — uploaded through platform-api's image store
// as the shared `media-walker` uploader (readable by every signed-in user, like
// the walker's own thumbnails), and catalogued as `audit-new-york-walk/…`
// rows in `media-catalog`.
//
// Each photo gets two images: a ≤512px thumbnail (`imageId`, what the catalog
// grid and the filmstrip show) and a 1568px preview (`previewImageId`, what the
// editor loads — 1568 is the image store's long-edge cap).
//
// Idempotent: the fileId is sha256 of the relPath, so a rerun lands on the
// same rows; a row whose two images still resolve is left alone (no new
// uploads, no orphaned blobs). `--force` repaints and re-uploads.
//
//   node scripts/seed-media-photos.mjs [--force] [--dry-run] [--paint-only <dir>]
//
// Env: PLATFORM_API_URL (default http://127.0.0.1:13001), DDB_ENDPOINT
// (default http://localhost:18000), DDB_TABLE_PREFIX.

import { createHash } from 'node:crypto';
import { createRequire } from 'node:module';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { DynamoDBClient } from '@aws-sdk/client-dynamodb';
import { DynamoDBDocumentClient, GetCommand, PutCommand } from '@aws-sdk/lib-dynamodb';

const here = path.dirname(fileURLToPath(import.meta.url));
const require = createRequire(path.join(here, '..', 'frontend', 'package.json'));
const { chromium } = require('playwright');

const API = process.env.PLATFORM_API_URL || 'http://127.0.0.1:13001';
const DDB = process.env.DDB_ENDPOINT || 'http://localhost:18000';
const PREFIX = process.env.DDB_TABLE_PREFIX || '';
const FORCE = process.argv.includes('--force');
const DRY = process.argv.includes('--dry-run');
/** `--paint-only <dir>`: paint the set to JPEGs in <dir> and stop — to look at the scenes. */
const PAINT_ONLY = (() => { const i = process.argv.indexOf('--paint-only'); return i >= 0 ? process.argv[i + 1] : null; })();
const FOLDER = 'audit-new-york-walk';
const ROOT = '/Volumes/audit-seed';
const UPLOADER = 'media-walker';

const ddb = DynamoDBDocumentClient.from(new DynamoDBClient({
  endpoint: DDB, region: process.env.AWS_REGION || 'us-east-1', credentials: { accessKeyId: 'local', secretAccessKey: 'local' },
}), { marshallOptions: { removeUndefinedValues: true } });
const TABLE = `${PREFIX}media-catalog`;

function token(sub) {
  const payload = Buffer.from(JSON.stringify({ sub, email: `${sub}@local.dev`, given_name: 'Media', family_name: 'Walker', org_id: process.env.WORK_GRAPH_ORG || 'dev-org', exp: 9999999999 })).toString('base64url');
  return `eyJhbGciOiJub25lIn0.${payload}.dev`;
}
const AUTH = { Authorization: `Bearer ${token(UPLOADER)}` };

// The set. `scene` picks the painter's variant; the mockup's current photo is the 3rd (L1040606).
const SHOTS = [
  { n: 4, scene: 'street', seed: 11, people: 2, caption: 'Tree-lined street, two walkers' },
  { n: 5, scene: 'street', seed: 23, people: 3, caption: 'Crosswalk under the trees' },
  { n: 6, scene: 'street', seed: 37, people: 2, caption: 'Couple walking a shaded side street' },
  { n: 7, scene: 'bikes', seed: 41, people: 1, caption: 'Bike-share dock along the avenue' },
  { n: 8, scene: 'street', seed: 53, people: 2, caption: 'Brownstones and fire escapes' },
  { n: 9, scene: 'market', seed: 67, people: 4, caption: 'Corner market awning' },
  { n: 10, scene: 'street', seed: 71, people: 3, caption: 'Afternoon light on the block' },
  { n: 11, scene: 'taxi', seed: 83, people: 1, caption: 'Yellow cab at the light' },
  { n: 12, scene: 'street', seed: 97, people: 2, caption: 'Walkers under the canopy' },
  { n: 13, scene: 'bikes', seed: 101, people: 2, caption: 'Bike lane, late afternoon' },
  { n: 14, scene: 'market', seed: 113, people: 3, caption: 'Market stalls and shoppers' },
  { n: 15, scene: 'street', seed: 127, people: 2, caption: 'The walk home' },
];

/** Runs in the page: paints one scene onto a canvas and returns two JPEG data URLs. */
function paintInPage({ scene, seed, people, W, H, TW }) {
  let s = seed >>> 0;
  const rnd = () => { s = (s * 1664525 + 1013904223) >>> 0; return s / 4294967296; };
  const pick = (a) => a[Math.floor(rnd() * a.length)];
  const c = document.createElement('canvas');
  c.width = W; c.height = H;
  const g = c.getContext('2d');
  const vx = W * (0.46 + rnd() * 0.1), vy = H * 0.42; // vanishing point

  // Sky
  const sky = g.createLinearGradient(0, 0, 0, vy);
  sky.addColorStop(0, '#9fc3e0'); sky.addColorStop(1, '#e8eef0');
  g.fillStyle = sky; g.fillRect(0, 0, W, vy + 2);

  // Road and sidewalks
  const road = g.createLinearGradient(0, vy, 0, H);
  road.addColorStop(0, '#8d8f8f'); road.addColorStop(1, '#4b4d4f');
  g.fillStyle = road;
  g.beginPath(); g.moveTo(vx - 6, vy); g.lineTo(vx + 6, vy); g.lineTo(W * 0.92, H); g.lineTo(W * 0.08, H); g.fill();
  g.fillStyle = '#b9b4ab';
  g.beginPath(); g.moveTo(vx - 6, vy); g.lineTo(W * 0.08, H); g.lineTo(0, H); g.lineTo(0, H * 0.86); g.fill();
  g.beginPath(); g.moveTo(vx + 6, vy); g.lineTo(W * 0.92, H); g.lineTo(W, H); g.lineTo(W, H * 0.86); g.fill();
  // Lane markings
  g.strokeStyle = scene === 'bikes' ? '#3f7d4c' : '#e8e2c8'; g.lineWidth = 3;
  for (let t = 0.05; t < 1; t += 0.09) {
    const y0 = vy + (H - vy) * t * t, y1 = vy + (H - vy) * (t + 0.04) * (t + 0.04);
    g.beginPath(); g.moveTo(vx + (W * 0.02) * t, y0); g.lineTo(vx + (W * 0.02) * (t + 0.04), y1); g.lineWidth = 1 + 10 * t; g.stroke();
  }

  // Buildings: brick facades receding to the vanishing point, both sides.
  const bricks = ['#8a4b3a', '#9b5a44', '#7a3f33', '#a86a50', '#6f4a3d', '#b07b5c'];
  const side = (dir) => {
    let x = dir < 0 ? 0 : W;
    let depth = 0;
    while (depth < 0.92) {
      const w = 0.08 + rnd() * 0.12;
      const d0 = depth, d1 = Math.min(0.95, depth + w);
      const X = (d) => dir < 0 ? vx - (vx) * (1 - d) - 8 * d : vx + (W - vx) * (1 - d) + 8 * d;
      const top = (d) => vy - (vy + H * 0.25) * (1 - d) * (0.9 + rnd() * 0.0);
      const bot = (d) => vy + (H * 0.86 - vy) * (1 - d);
      g.fillStyle = pick(bricks);
      g.beginPath(); g.moveTo(X(d0), top(d0)); g.lineTo(X(d1), top(d1)); g.lineTo(X(d1), bot(d1)); g.lineTo(X(d0), bot(d0)); g.fill();
      // windows
      const rows = 6, cols = 3;
      for (let r = 0; r < rows; r++) for (let k = 0; k < cols; k++) {
        const da = d0 + (d1 - d0) * (k + 0.25) / cols, db = d0 + (d1 - d0) * (k + 0.7) / cols;
        const fy = (d, f) => top(d) + (bot(d) - top(d)) * f;
        const fa = 0.08 + r * 0.13, fb = fa + 0.08;
        g.fillStyle = rnd() < 0.2 ? '#d8d0b0' : '#2a2c33';
        g.beginPath(); g.moveTo(X(da), fy(da, fa)); g.lineTo(X(db), fy(db, fa)); g.lineTo(X(db), fy(db, fb)); g.lineTo(X(da), fy(da, fb)); g.fill();
        g.strokeStyle = '#e6e0d4'; g.lineWidth = 1.5 * (1 - da); g.stroke();
      }
      // fire escape
      if (rnd() < 0.5) {
        g.strokeStyle = '#1d1d1f'; g.lineWidth = 2 * (1 - d0);
        for (let r = 1; r < rows; r++) {
          const f = 0.08 + r * 0.13 - 0.02;
          g.beginPath(); g.moveTo(X(d0 + 0.01), top(d0) + (bot(d0) - top(d0)) * f); g.lineTo(X(d1 - 0.01), top(d1) + (bot(d1) - top(d1)) * f); g.stroke();
        }
      }
      depth = d1 + 0.005;
    }
    x;
  };
  side(-1); side(1);

  // Market awning
  if (scene === 'market') {
    g.fillStyle = '#2f7a6d';
    g.fillRect(0, H * 0.43, W * 0.3, H * 0.07);
    g.fillStyle = '#c9a36b';
    for (let i = 0; i < 9; i++) g.fillRect(W * 0.02 + i * W * 0.03, H * 0.55, W * 0.022, H * 0.05);
  }

  // Trees: dense leaf clusters in dappled greens, trunks down to the sidewalk.
  const trees = scene === 'taxi' ? 3 : 7;
  for (let i = 0; i < trees; i++) {
    const d = rnd() * 0.8;
    const left = rnd() < 0.5;
    const tx = left ? vx - (vx * 0.8) * (1 - d) : vx + ((W - vx) * 0.8) * (1 - d);
    const base = vy + (H * 0.9 - vy) * (1 - d);
    const size = (1 - d) * H * 0.55 + 20;
    g.strokeStyle = '#2a211b'; g.lineWidth = Math.max(2, size * 0.05);
    g.beginPath(); g.moveTo(tx, base); g.quadraticCurveTo(tx + (rnd() - 0.5) * size * 0.4, base - size * 0.6, tx + (rnd() - 0.5) * size * 0.3, base - size * 1.1); g.stroke();
    for (let k = 0; k < 900; k++) {
      const a = rnd() * Math.PI * 2, r = Math.sqrt(rnd()) * size * 0.75;
      const lx = tx + Math.cos(a) * r * 1.2, ly = base - size * 1.25 + Math.sin(a) * r * 0.7;
      const lum = 16 + rnd() * 38;
      g.fillStyle = `hsl(${95 + rnd() * 30}, ${45 + rnd() * 25}%, ${lum}%)`;
      g.beginPath(); g.arc(lx, ly, size * (0.008 + rnd() * 0.022), 0, Math.PI * 2); g.fill();
    }
  }

  // Dappled shade on the road
  for (let k = 0; k < 160; k++) {
    g.fillStyle = `rgba(20,24,20,${0.08 + rnd() * 0.12})`;
    const y = vy + (H - vy) * Math.sqrt(rnd());
    g.beginPath(); g.ellipse(rnd() * W, y, 20 + rnd() * 80, 6 + rnd() * 18, 0, 0, Math.PI * 2); g.fill();
  }

  // Bikes: a dock of blue bikes along the right curb
  if (scene === 'bikes') {
    for (let i = 0; i < 14; i++) {
      const d = 0.1 + i * 0.05;
      const bx = vx + (W * 0.5 - vx * 0) * (1 - d) * 0.9, by = vy + (H * 0.9 - vy) * (1 - d);
      const r = (1 - d) * 26 + 4;
      g.strokeStyle = '#1f5fbf'; g.lineWidth = Math.max(1.5, r * 0.18);
      g.beginPath(); g.arc(bx - r, by, r, 0, Math.PI * 2); g.arc(bx + r * 1.4, by, r, 0, Math.PI * 2); g.stroke();
    }
  }

  // People walking toward the camera
  const coats = ['#e9e4dc', '#f1efe9', '#2f3a4d', '#c7b299', '#7a2f2f', '#384a3a'];
  const jeans = ['#6d8fb8', '#8fa9c9', '#2b3548', '#585858'];
  for (let i = 0; i < people; i++) {
    const d = 0.15 + rnd() * 0.45;
    const px = vx + (rnd() - 0.4) * W * 0.5 * (1 - d);
    const foot = vy + (H * 0.95 - vy) * (1 - d);
    const h = (1 - d) * H * 0.55;
    const wdt = h * 0.26;
    g.fillStyle = pick(jeans);
    g.fillRect(px - wdt * 0.38, foot - h * 0.48, wdt * 0.32, h * 0.46);
    g.fillRect(px + wdt * 0.06, foot - h * 0.48, wdt * 0.32, h * 0.46);
    g.fillStyle = pick(coats);
    g.beginPath(); g.roundRect(px - wdt / 2, foot - h * 0.82, wdt, h * 0.38, wdt * 0.2); g.fill();
    g.fillStyle = '#c99a7a';
    g.beginPath(); g.arc(px, foot - h * 0.89, h * 0.065, 0, Math.PI * 2); g.fill();
    g.fillStyle = rnd() < 0.5 ? '#2b1d14' : '#6b4a2f';
    g.beginPath(); g.arc(px, foot - h * 0.915, h * 0.06, Math.PI, 0); g.fill();
    g.fillStyle = '#f4f4f4'; g.fillRect(px - wdt * 0.4, foot - h * 0.03, wdt * 0.34, h * 0.03); g.fillRect(px + wdt * 0.06, foot - h * 0.03, wdt * 0.34, h * 0.03);
  }

  // A yellow cab
  if (scene === 'taxi') {
    const cx = W * 0.42, cy = H * 0.8, cw = W * 0.26, ch = H * 0.14;
    g.fillStyle = '#f2b705'; g.fillRect(cx, cy, cw, ch);
    g.fillRect(cx + cw * 0.2, cy - ch * 0.45, cw * 0.55, ch * 0.5);
    g.fillStyle = '#1c2530'; g.fillRect(cx + cw * 0.25, cy - ch * 0.38, cw * 0.45, ch * 0.36);
    g.fillStyle = '#111'; g.beginPath(); g.arc(cx + cw * 0.2, cy + ch, ch * 0.3, 0, Math.PI * 2); g.arc(cx + cw * 0.8, cy + ch, ch * 0.3, 0, Math.PI * 2); g.fill();
  }

  // Afternoon warmth and a little grain, so the sliders have something to move.
  const warm = g.createLinearGradient(0, 0, W, H);
  warm.addColorStop(0, 'rgba(255,220,160,0.10)'); warm.addColorStop(1, 'rgba(20,30,50,0.18)');
  g.fillStyle = warm; g.fillRect(0, 0, W, H);
  const img = g.getImageData(0, 0, W, H);
  for (let p = 0; p < img.data.length; p += 4) {
    const n = (rnd() - 0.5) * 14;
    img.data[p] += n; img.data[p + 1] += n; img.data[p + 2] += n;
  }
  g.putImageData(img, 0, 0);

  const t = document.createElement('canvas');
  t.width = TW; t.height = Math.round(TW * H / W);
  t.getContext('2d').drawImage(c, 0, 0, t.width, t.height);
  return { preview: c.toDataURL('image/jpeg', 0.88), thumb: t.toDataURL('image/jpeg', 0.82), thumbH: t.height };
}

async function upload(dataUrl) {
  const bytes = Buffer.from(dataUrl.split(',')[1], 'base64');
  const res = await fetch(`${API}/api/images`, { method: 'POST', headers: { ...AUTH, 'Content-Type': 'image/jpeg' }, body: bytes });
  if (!res.ok) throw new Error(`POST /api/images ${res.status} ${await res.text()}`);
  return res.json();
}

async function imageExists(imageId) {
  if (!imageId) return false;
  const res = await fetch(`${API}/api/images/${encodeURIComponent(imageId)}/metadata`, { headers: AUTH });
  return res.ok;
}

async function main() {
  const W = 1568, H = 1045, TW = 512;
  const browser = await chromium.launch();
  const page = await browser.newPage();
  let written = 0, kept = 0;
  const base = Date.parse('2026-09-12T15:20:00.000Z');
  try {
    for (const [i, shot] of SHOTS.entries()) {
      const name = `L10406${String(shot.n).padStart(2, '0')}.DNG`;
      const relPath = `${FOLDER}/${name}`;
      const fileId = createHash('sha256').update(relPath).digest('hex');
      if (PAINT_ONLY) {
        const out = await page.evaluate(paintInPage, { ...shot, W, H, TW });
        const { writeFile, mkdir } = await import('node:fs/promises');
        await mkdir(PAINT_ONLY, { recursive: true });
        await writeFile(path.join(PAINT_ONLY, `${name}.jpg`), Buffer.from(out.preview.split(',')[1], 'base64'));
        continue;
      }
      const existing = (await ddb.send(new GetCommand({ TableName: TABLE, Key: { fileId } }))).Item;
      if (!FORCE && existing && await imageExists(existing.imageId) && await imageExists(existing.previewImageId)) {
        kept++;
        continue;
      }
      if (DRY) { console.log(`would seed ${relPath}`); continue; }
      const out = await page.evaluate(paintInPage, { ...shot, W, H, TW });
      const [thumb, preview] = [await upload(out.thumb), await upload(out.preview)];
      const shotAt = new Date(base + i * 97_000).toISOString();
      const row = {
        fileId, bucket: 'all', root: ROOT, path: `${ROOT}/${relPath}`, relPath,
        sizeBytes: 24_000_000 + shot.seed * 1000, mimeType: 'image/x-adobe-dng', kind: 'image',
        width: 6000, height: 4000, capturedAt: shotAt, modifiedAt: shotAt, shotAt,
        cameraId: 'LEICA Q2', dhash: createHash('md5').update(relPath).digest('hex').slice(0, 16),
        burstId: `audit-nyw-${shot.n}`, burstSize: 1, isRepresentative: true,
        imageId: thumb.imageId, previewImageId: preview.imageId,
        scene: shot.scene === 'market' ? 'market' : 'street', sceneConfidence: 0.9, caption: shot.caption,
        catalogedAt: new Date().toISOString(), runId: null,
      };
      await ddb.send(new PutCommand({ TableName: TABLE, Item: row }));
      written++;
      console.log(`seeded ${relPath}  thumb=${thumb.imageId} preview=${preview.imageId} (${preview.width}×${preview.height})`);
    }
  } finally {
    await browser.close();
  }
  console.log(`done: ${written} written, ${kept} already there`);
}

main().catch((err) => { console.error(err); process.exit(1); });
