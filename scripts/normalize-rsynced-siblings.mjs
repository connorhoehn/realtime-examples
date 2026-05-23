// Rewrites rsynced sibling package.json files so they install cleanly inside
// the gateway/platform-api Docker build contexts (with `npm install --install-links=true`).
//
// What we do per sibling package.json:
//   1) Rewrite every dependency / devDependency / peerDependency / optionalDependency
//      whose VALUE starts with `github:` or `git+` to a `file:../.NAME` ref,
//      assuming that sibling is rsynced into a sibling `.NAME/` directory.
//      If we have no rsync for that name, the dep is DELETED (so npm doesn't
//      try to clone from git+ssh).
//   2) Strip `prepare` and `postinstall` scripts — dist/ is already built and
//      shipped in the rsync; we don't want npm to try to rebuild on install.
//   3) Delete the sibling's package-lock.json so npm regenerates from package.json.
//
// Run from the gateway repo root (Tiltfile cwd). Idempotent.

import fs from 'node:fs';
import path from 'node:path';

const ROOT = path.resolve('.');

// Every rsynced sibling location → name used inside file: refs.
// Gateway's siblings live at .NAME/ (root). Platform-api's live at ../platform-api/.NAME/.
const RSYNC_TARGETS = [
  '.distributed-core',
  '.realtime-modules',
  '.ui-components',
  '.event-catalog',
  '.service-runtime',
  '.message-queue',
  '../platform-api/.distributed-core',
  '../platform-api/.event-catalog',
  '../platform-api/.service-runtime',
  '../platform-api/.pipeline-runtime',
  '../platform-api/.message-queue',
  '../message-queue/.distributed-core',
];

// Mapping from npm package name → sibling rsync dir name (without leading dot).
// Used to rewrite `@connorhoehn/foo` and bare-name deps.
const NAME_TO_DIR = {
  'distributed-core':                 'distributed-core',
  '@connorhoehn/event-catalog':       'event-catalog',
  '@connorhoehn/service-runtime':     'service-runtime',
  '@connorhoehn/realtime-modules':    'realtime-modules',
  '@connorhoehn/ui-components':       'ui-components',
  '@connorhoehn/pipeline-runtime':    'pipeline-runtime',
  '@connorhoehn/message-queue':       'message-queue',
};

const DEP_SECTIONS = ['dependencies', 'devDependencies', 'peerDependencies', 'optionalDependencies'];
const SCRIPTS_TO_STRIP = ['prepare', 'postinstall'];

let totalRewrites = 0;
let totalDeletions = 0;
let totalLockDeletions = 0;

for (const rel of RSYNC_TARGETS) {
  const dir = path.join(ROOT, rel);
  const file = path.join(dir, 'package.json');
  if (!fs.existsSync(file)) {
    console.log(`[normalize] skip (missing): ${rel}/package.json`);
    continue;
  }
  const pkg = JSON.parse(fs.readFileSync(file, 'utf8'));
  let changed = false;

  for (const section of DEP_SECTIONS) {
    if (!pkg[section]) continue;
    for (const [name, value] of Object.entries(pkg[section])) {
      if (typeof value !== 'string') continue;
      if (!value.startsWith('github:') && !value.startsWith('git+') && !value.startsWith('file:../') && !value.startsWith('file:./')) continue;
      const targetDir = NAME_TO_DIR[name];
      if (targetDir) {
        const newValue = `file:../.${targetDir}`;
        if (pkg[section][name] !== newValue) {
          pkg[section][name] = newValue;
          changed = true;
          totalRewrites++;
        }
      } else if (value.startsWith('github:') || value.startsWith('git+')) {
        // Unknown sibling — delete to prevent npm from trying to clone.
        delete pkg[section][name];
        changed = true;
        totalDeletions++;
        console.log(`[normalize] ${rel}: dropped ${section}.${name} (was ${value.slice(0, 60)})`);
      }
    }
  }

  if (pkg.scripts) {
    for (const s of SCRIPTS_TO_STRIP) {
      if (pkg.scripts[s]) {
        delete pkg.scripts[s];
        changed = true;
      }
    }
  }

  if (changed) {
    fs.writeFileSync(file, JSON.stringify(pkg, null, 2) + '\n');
    console.log(`[normalize] rewrote ${rel}/package.json`);
  }

  const lockFile = path.join(dir, 'package-lock.json');
  if (fs.existsSync(lockFile)) {
    fs.unlinkSync(lockFile);
    totalLockDeletions++;
  }
}

console.log(`[normalize] done — rewrites=${totalRewrites} deletions=${totalDeletions} locks_deleted=${totalLockDeletions}`);
