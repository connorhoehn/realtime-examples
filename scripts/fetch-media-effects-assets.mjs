#!/usr/bin/env node
// scripts/fetch-media-effects-assets.mjs
//
// Vendor the MediaPipe assets that the camera media-effects feature
// (background blur / virtual background / face sprites) needs at runtime,
// so the browser never fetches them from a CDN:
//
//   frontend/public/media-effects/wasm/    ← copied from the installed
//       @mediapipe/tasks-vision npm package (it ships its own wasm)
//   frontend/public/media-effects/models/  ← downloaded ONCE from Google's
//       model bucket (selfie segmenter ~250 KB, face landmarker ~3.7 MB)
//
// The output directory is gitignored — binaries don't belong in the repo.
// Idempotent: existing files with plausible sizes are left alone, so this
// is safe to run on every `npm run dev`. Model downloads are the only
// network access, and only on first run (or after a clean).
//
// Color/tone filters need none of this; only Background and Face FX do.
// The engine (realtime-modules client/media-effects) falls back to CDN
// URLs when the app doesn't pass local asset paths — the frontend passes
// the local ones, which is why this script exists.

import { cpSync, existsSync, mkdirSync, statSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
const frontendDir = join(here, '..', 'frontend');
const outDir = join(frontendDir, 'public', 'media-effects');
const wasmOut = join(outDir, 'wasm');
const modelsOut = join(outDir, 'models');

const MODELS = [
  {
    // Landscape variant — the video-call model (16:9, temporally stable
    // contours). Matches DEFAULT_SEGMENTER_MODEL_URL in realtime-modules.
    name: 'selfie_segmenter_landscape.tflite',
    url: 'https://storage.googleapis.com/mediapipe-models/image_segmenter/selfie_segmenter_landscape/float16/1/selfie_segmenter_landscape.tflite',
    minBytes: 100_000, // ~244 KB real; guard against truncated downloads
  },
  {
    name: 'face_landmarker.task',
    url: 'https://storage.googleapis.com/mediapipe-models/face_landmarker/face_landmarker/float16/1/face_landmarker.task',
    minBytes: 1_000_000, // ~3.7 MB real
  },
];

function findTasksVisionWasm() {
  // The package's exports map hides ./package.json from require.resolve,
  // so resolve the main entry and walk up — with plain path probes as a
  // fallback for hoisting layouts.
  const req = createRequire(join(frontendDir, 'package.json'));
  try {
    const entry = req.resolve('@mediapipe/tasks-vision');
    const idx = entry.lastIndexOf(join('@mediapipe', 'tasks-vision'));
    if (idx !== -1) {
      const pkgRoot = entry.slice(0, idx + '@mediapipe/tasks-vision'.length);
      const wasm = join(pkgRoot, 'wasm');
      if (existsSync(wasm)) return wasm;
    }
  } catch { /* fall through to probes */ }
  const probes = [
    join(frontendDir, 'node_modules', '@mediapipe', 'tasks-vision', 'wasm'),
    join(frontendDir, '..', 'node_modules', '@mediapipe', 'tasks-vision', 'wasm'),
  ];
  return probes.find((p) => existsSync(p)) ?? null;
}

function fileOk(path, minBytes) {
  try {
    return statSync(path).size >= minBytes;
  } catch {
    return false;
  }
}

async function download(url, dest, minBytes) {
  const res = await fetch(url);
  if (!res.ok) throw new Error(`GET ${url} -> ${res.status}`);
  const buf = Buffer.from(await res.arrayBuffer());
  if (buf.length < minBytes) {
    throw new Error(`${url} returned ${buf.length} bytes — truncated?`);
  }
  writeFileSync(dest, buf);
  return buf.length;
}

async function main() {
  mkdirSync(wasmOut, { recursive: true });
  mkdirSync(modelsOut, { recursive: true });

  // 1. wasm — copy from the installed package (no network).
  const wasmSrc = findTasksVisionWasm();
  if (!wasmSrc || !existsSync(wasmSrc)) {
    console.error(
      'media-effects: @mediapipe/tasks-vision not installed under frontend/ — ' +
      'run `npm install` in frontend first (it arrives via @connorhoehn/realtime-modules).',
    );
    process.exit(1);
  }
  const marker = join(wasmOut, 'vision_wasm_internal.wasm');
  if (fileOk(marker, 1_000_000)) {
    console.log('= wasm already vendored');
  } else {
    cpSync(wasmSrc, wasmOut, { recursive: true });
    console.log(`+ wasm copied from ${wasmSrc}`);
  }

  // 2. models — download once.
  for (const m of MODELS) {
    const dest = join(modelsOut, m.name);
    if (fileOk(dest, m.minBytes)) {
      console.log(`= ${m.name} already present`);
      continue;
    }
    try {
      const n = await download(m.url, dest, m.minBytes);
      console.log(`+ ${m.name} (${(n / 1024).toFixed(0)} KB)`);
    } catch (err) {
      // Non-fatal: filters still work without models; blur/face FX will
      // lazily fail closed (engine draws unsegmented frames). Warn loudly.
      console.error(`! ${m.name}: ${err.message} — background/face effects will be unavailable`);
      process.exitCode = 0;
    }
  }
  console.log(`done → ${outDir}`);
}

await main();
