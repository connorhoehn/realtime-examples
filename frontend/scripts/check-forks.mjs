#!/usr/bin/env node
//
// Fork ratchet: stop the app from growing NEW copies of code that already
// lives in a library.
//
// WHY THIS EXISTS
// ---------------
// On 2026-09-07 an audit of this app measured ~290 files under frontend/src
// whose name also exists in ui-components/src — roughly half the app is a
// fork of the library. That is not an abstract tidiness problem; it costs
// real fixes twice. Two examples from a single 72-hour window:
//
//   app  ab92ddab  "fix(chat): metadata passes through by default instead of
//                   being allow-listed"
//   uic  7fc76468  "integrations: the chat adapter was delivering a
//                   stripped-down message"
//
//   rm         5462118  "a busy camera must not cost you the call"
//   lvs-react  a65f547  "a busy camera must not cost you the call"
//
// Same bug, same day, two repos, two patches. And when only ONE of the pair
// gets patched, the fix silently does nothing: the app runs lvs-react's
// useLVSHangout, so a change to realtime-modules' copy never reached the
// screen — twice.
//
// `components/shared/` and `hooks/` have each been de-forked before and grew
// back. Cleanups do not hold. A ratchet does.
//
// WHAT THIS CHECKS
// ----------------
// Shape 1 — duplicated FILES. A file basename under frontend/src that also
//   exists under ui-components/src. Every collision that existed on
//   2026-09-07 is listed in check-forks.files.allowlist.txt, so this is green
//   on arrival: it only fires on a NEW fork. Entries carry a reason and a
//   DEBT/OK marker; the DEBT count is the fork debt number to drive down.
//
// Shape 2 — duplicated exported NAMES across realtime-modules/src and
//   live-video-streaming/packages/lvs-react/src. This is the
//   useLVSHangout shape: the same hook exported by two packages, with the app
//   importing one of them and nobody remembering which. Baselined in
//   check-forks.symbols.allowlist.txt.
//
// RATCHET SEMANTICS (same as ui-components' lint:node-controls)
//   - a collision not on the allowlist FAILS: you forked something new
//   - an allowlist entry that no longer collides FAILS too, asking you to
//     delete the line, so the baseline tightens instead of going slack
//
// Usage:  node scripts/check-forks.mjs
// Env:    UIC_SRC, RM_SRC, LVS_REACT_SRC override the sibling-checkout paths.
//         Missing sibling checkouts SKIP that shape with a warning (exit 0):
//         not everyone clones all four repos, and a guard that hard-fails on
//         a missing optional checkout gets deleted rather than fixed.

import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const scriptDir = dirname(fileURLToPath(import.meta.url));
const FRONTEND = resolve(scriptDir, '..');
const APP_SRC = join(FRONTEND, 'src');
const SIBLINGS = resolve(FRONTEND, '..', '..');

const UIC_SRC = process.env.UIC_SRC ?? join(SIBLINGS, 'ui-components', 'src');
const RM_SRC = process.env.RM_SRC ?? join(SIBLINGS, 'realtime-modules', 'src');
const LVS_REACT_SRC =
  process.env.LVS_REACT_SRC ??
  join(SIBLINGS, 'live-video-streaming', 'packages', 'lvs-react', 'src');

const UIC_DIST_TYPES = join(
  FRONTEND,
  'node_modules',
  '@connorhoehn',
  'ui-components',
  'dist',
);

const FILES_ALLOWLIST = join(scriptDir, 'check-forks.files.allowlist.txt');
const SYMBOLS_ALLOWLIST = join(scriptDir, 'check-forks.symbols.allowlist.txt');

// ---------------------------------------------------------------------------
// shared helpers
// ---------------------------------------------------------------------------

const SKIP_DIRS = new Set(['node_modules', 'dist', 'build', '.git', 'coverage']);

function walk(root, dir = root, out = []) {
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    if (SKIP_DIRS.has(entry.name)) continue;
    const abs = join(dir, entry.name);
    if (entry.isDirectory()) {
      walk(root, abs, out);
      continue;
    }
    if (!/\.(ts|tsx|js|jsx)$/.test(entry.name)) continue;
    if (entry.name.endsWith('.d.ts')) continue;
    out.push(abs.slice(root.length + 1).split('\\').join('/'));
  }
  return out;
}

/**
 * Parse an allowlist file.
 *
 * Line format:  <KIND>  <key>  # <one-line reason>
 *   KIND is OK   — deliberate. A real re-export shim, or a name that means
 *                  genuinely different things in the two layers. NOT debt.
 *        DEBT — a fork that should be collapsed into the library. Counted
 *                  in the fork debt number this script prints.
 *
 * Blank lines and lines starting with # are comments.
 */
function readAllowlist(path) {
  const entries = new Map();
  const problems = [];
  if (!existsSync(path)) return { entries, problems };
  const lines = readFileSync(path, 'utf8').split('\n');
  for (let i = 0; i < lines.length; i += 1) {
    const raw = lines[i];
    const line = raw.trim();
    if (!line || line.startsWith('#')) continue;
    const m = /^(OK|DEBT)\s+(\S+)\s*#\s*(.+?)\s*$/.exec(line);
    if (!m) {
      problems.push(
        `${path}:${i + 1}: malformed entry. Expected "OK <key>  # reason" or ` +
          `"DEBT <key>  # reason", got: ${line}`,
      );
      continue;
    }
    const [, kind, key, reason] = m;
    if (entries.has(key)) {
      problems.push(`${path}:${i + 1}: duplicate entry for ${key}`);
      continue;
    }
    entries.set(key, { kind, reason, line: i + 1 });
  }
  return { entries, problems };
}

// ---------------------------------------------------------------------------
// what does the library publicly export, and what does the app import today?
// ---------------------------------------------------------------------------

/**
 * Public export names of the INSTALLED ui-components, mapped to the import
 * specifier that yields them. Read from dist/*.d.ts rather than from source
 * because that is what the app can actually reach today: a symbol that exists
 * in ui-components/src but is not re-exported from an entry point is not an
 * available alternative, and telling someone to "just import it" when they
 * cannot is how a guard loses its credibility.
 */
function loadUicPublicExports() {
  const byName = new Map();
  if (!existsSync(UIC_DIST_TYPES)) return byName;
  const DECL =
    /^\s*export\s+(?:declare\s+)?(?:default\s+)?(?:async\s+)?(?:const|let|var|function|class|interface|type|enum)\s+([A-Za-z_$][\w$]*)/gm;
  const NAMED = /^\s*export\s*\{([^}]*)\}/gm;
  for (const file of readdirSync(UIC_DIST_TYPES)) {
    if (!file.endsWith('.d.ts')) continue;
    const stem = file.slice(0, -'.d.ts'.length);
    const specifier =
      stem === 'index'
        ? '@connorhoehn/ui-components'
        : `@connorhoehn/ui-components/${stem}`;
    const text = readFileSync(join(UIC_DIST_TYPES, file), 'utf8');
    const add = (name) => {
      if (!name) return;
      if (!byName.has(name)) byName.set(name, specifier);
    };
    for (const m of text.matchAll(DECL)) add(m[1]);
    for (const m of text.matchAll(NAMED)) {
      for (const part of m[1].split(',')) {
        const t = part.trim().replace(/^type\s+/, '');
        if (!t) continue;
        const as = t.split(/\s+as\s+/);
        add((as[1] ?? as[0]).trim());
      }
    }
  }
  return byName;
}

/**
 * Every `import ... from '<pkg>'` in the app, as pkg -> Set(imported names).
 * This is the authority for "which copy does the app actually run" — the
 * question that has been answered wrong at real cost (a fix landed in
 * realtime-modules while the screen ran lvs-react's copy, twice).
 */
function loadAppImports() {
  const byPkg = new Map();
  const IMPORT = /import\s+(type\s+)?([\s\S]*?)\s+from\s+['"]([^'"]+)['"]/g;
  for (const rel of walk(APP_SRC)) {
    const text = readFileSync(join(APP_SRC, rel), 'utf8');
    for (const m of text.matchAll(IMPORT)) {
      const clause = m[2];
      const pkg = m[3];
      if (pkg.startsWith('.') || pkg.startsWith('/')) continue;
      let set = byPkg.get(pkg);
      if (!set) byPkg.set(pkg, (set = new Map()));
      const braces = /\{([\s\S]*)\}/.exec(clause);
      const names = [];
      if (braces) {
        for (const part of braces[1].split(',')) {
          const t = part.trim().replace(/^type\s+/, '');
          if (!t) continue;
          names.push(t.split(/\s+as\s+/)[0].trim());
        }
      }
      const bare = clause.replace(/\{[\s\S]*\}/, '').replace(/,/g, '').trim();
      if (bare && !bare.startsWith('*')) names.push(bare);
      for (const n of names) {
        if (!n) continue;
        set.set(n, (set.get(n) ?? 0) + 1);
      }
    }
  }
  return byPkg;
}

// ---------------------------------------------------------------------------
// SHAPE 1 — duplicated file basenames, frontend/src vs ui-components/src
// ---------------------------------------------------------------------------

// Names that carry no identity of their own. `index.ts` in editor/suggestions/
// is not a fork of theme/index.ts, and matching them on the bare basename
// produced 40+ false positives that would have made the whole guard noise.
// For these the parent directory has to match too.
const STRUCTURAL = new Set([
  'index.ts', 'index.tsx', 'types.ts', 'types.tsx', 'constants.ts',
  'utils.ts', 'helpers.ts', 'definition.ts', 'definition.tsx', 'styles.ts',
  'setup.ts', 'shared.ts',
]);

// Vendored upstream code. `src/vendor/` is a copy of a third-party package by
// design; it is not a fork of ui-components and de-forking it is not the goal.
const APP_IGNORE = [/^vendor\//];

function forkKey(relPath) {
  const parts = relPath.split('/');
  const base = parts.pop();
  if (!STRUCTURAL.has(base)) return base;
  let dir = parts.pop();
  if (dir === '__tests__') dir = parts.pop();
  return dir ? `${dir}/${base}` : base;
}

function checkFiles(uicPublic, appImports) {
  const errors = [];
  const { entries: allow, problems } = readAllowlist(FILES_ALLOWLIST);
  errors.push(...problems);

  const uicByKey = new Map();
  for (const rel of walk(UIC_SRC)) {
    const k = forkKey(rel);
    if (!uicByKey.has(k)) uicByKey.set(k, []);
    uicByKey.get(k).push(rel);
  }

  const found = new Map();
  for (const rel of walk(APP_SRC)) {
    if (APP_IGNORE.some((re) => re.test(rel))) continue;
    const twins = uicByKey.get(forkKey(rel));
    if (twins) found.set(rel, twins);
  }

  for (const [rel, twins] of [...found].sort()) {
    if (allow.has(rel)) continue;
    const base = rel.split('/').pop().replace(/\.(tsx?|jsx?)$/, '');
    const specifier = uicPublic.get(base);
    const importedFrom = [];
    for (const [pkg, names] of appImports) {
      if (pkg.startsWith('@connorhoehn/ui-components') && names.has(base)) {
        importedFrom.push(`${pkg} (${names.get(base)} import site(s))`);
      }
    }
    const lines = [
      `NEW FORK  src/${rel}`,
      `    library twin:  ui-components/src/${twins[0]}` +
        (twins.length > 1 ? `  (+${twins.length - 1} more same-named)` : ''),
    ];
    if (specifier) {
      lines.push(`    the library PUBLISHES this as: import { ${base} } from '${specifier}'`);
    } else {
      lines.push(
        `    the library does NOT publish "${base}" from any entry point — if the app` +
          `\n      needs it, export it from ui-components rather than copying the file.`,
      );
    }
    lines.push(
      importedFrom.length
        ? `    the app ALREADY imports "${base}" from ${importedFrom.join(', ')} —` +
            `\n      so two implementations of the same thing are live at once.`
        : `    the app does not import "${base}" from the library today; this local copy is what runs.`,
    );
    lines.push(
      `    Fix it in ui-components and import it, or — if it truly must live here —` +
        `\n      add a line to scripts/check-forks.files.allowlist.txt saying why.`,
    );
    errors.push(lines.join('\n'));
  }

  const stale = [];
  for (const [key, meta] of allow) {
    if (!found.has(key)) {
      stale.push(
        `check-forks.files.allowlist.txt:${meta.line}: "${key}" no longer collides with ` +
          `ui-components — the fork is gone. Delete the line so the baseline tightens.`,
      );
    }
  }
  errors.push(...stale);

  let debt = 0;
  let deliberate = 0;
  for (const [key, meta] of allow) {
    if (!found.has(key)) continue;
    if (meta.kind === 'DEBT') debt += 1;
    else deliberate += 1;
  }

  return { errors, debt, deliberate, total: found.size };
}

// ---------------------------------------------------------------------------
// SHAPE 2 — duplicated exported names, realtime-modules vs lvs-react
// ---------------------------------------------------------------------------

const DECL_RE =
  /^\s*export\s+(?:declare\s+)?(?:async\s+)?(?:const|let|var|function|class|interface|type|enum)\s+([A-Za-z_$][\w$]*)/gm;
const NAMED_RE = /^\s*export\s*\{([^}]*)\}/gm;

function exportedNames(root) {
  const byName = new Map();
  for (const rel of walk(root)) {
    if (/\.(test|spec)\.(t|j)sx?$/.test(rel)) continue;
    if (rel.includes('__tests__/')) continue;
    const text = readFileSync(join(root, rel), 'utf8');
    const add = (n) => {
      if (n && !byName.has(n)) byName.set(n, rel);
    };
    for (const m of text.matchAll(DECL_RE)) add(m[1]);
    for (const m of text.matchAll(NAMED_RE)) {
      for (const part of m[1].split(',')) {
        const t = part.trim().replace(/^type\s+/, '');
        if (!t) continue;
        const as = t.split(/\s+as\s+/);
        add((as[1] ?? as[0]).trim());
      }
    }
  }
  return byName;
}

const RM_PKG = '@connorhoehn/realtime-modules';
const LVS_PKG = '@connorhoehn/lvs-react';

function whichCopyRuns(name, appImports) {
  const hits = [];
  for (const [pkg, names] of appImports) {
    if (!names.has(name)) continue;
    if (pkg === LVS_PKG || pkg.startsWith(`${LVS_PKG}/`)) {
      hits.push({ pkg, n: names.get(name), which: 'lvs-react' });
    } else if (pkg === RM_PKG || pkg.startsWith(`${RM_PKG}/`)) {
      hits.push({ pkg, n: names.get(name), which: 'realtime-modules' });
    }
  }
  return hits;
}

function describeCopy(name, appImports) {
  const hits = whichCopyRuns(name, appImports);
  if (hits.length === 0) return 'not imported by name in frontend/src';
  return hits
    .map((h) => `${h.which} via '${h.pkg}' (${h.n} site${h.n === 1 ? '' : 's'})`)
    .join(' AND ');
}

function checkSymbols(appImports) {
  const errors = [];
  const { entries: allow, problems } = readAllowlist(SYMBOLS_ALLOWLIST);
  errors.push(...problems);

  const rm = exportedNames(RM_SRC);
  const lvs = exportedNames(LVS_REACT_SRC);
  const shared = [...rm.keys()].filter((n) => lvs.has(n)).sort();

  for (const name of shared) {
    if (allow.has(name)) continue;
    errors.push(
      [
        `NEW DUPLICATED EXPORT  ${name}`,
        `    realtime-modules:  src/${rm.get(name)}`,
        `    lvs-react:         packages/lvs-react/src/${lvs.get(name)}`,
        `    the app imports:   ${describeCopy(name, appImports)}`,
        `    A fix applied to the copy the app does NOT import changes nothing on screen.`,
        `    Pick one home, re-export from the other, or add a line to`,
        `      scripts/check-forks.symbols.allowlist.txt saying why both exist.`,
      ].join('\n'),
    );
  }

  const present = new Set(shared);
  for (const [name, meta] of allow) {
    if (!present.has(name)) {
      errors.push(
        `check-forks.symbols.allowlist.txt:${meta.line}: "${name}" is no longer exported by ` +
          `both packages. Delete the line so the baseline tightens.`,
      );
    }
  }

  let debt = 0;
  let deliberate = 0;
  const runs = new Map();
  for (const [name, meta] of allow) {
    if (!present.has(name)) continue;
    if (meta.kind === 'DEBT') debt += 1;
    else deliberate += 1;
    runs.set(name, describeCopy(name, appImports));
  }

  return { errors, debt, deliberate, total: shared.length, runs };
}

// ---------------------------------------------------------------------------
// main
// ---------------------------------------------------------------------------

const uicPublic = loadUicPublicExports();
const appImports = loadAppImports();

const allErrors = [];
const summary = [];

if (!existsSync(UIC_SRC)) {
  summary.push(
    `SKIPPED files check: no ui-components checkout at ${UIC_SRC} ` +
      `(set UIC_SRC to point at one).`,
  );
} else {
  const r = checkFiles(uicPublic, appImports);
  allErrors.push(...r.errors);
  summary.push(
    `files:   ${r.total} basename collision(s) with ui-components/src — ` +
      `FORK DEBT ${r.debt}, deliberate ${r.deliberate}.`,
  );
}

if (!existsSync(RM_SRC) || !existsSync(LVS_REACT_SRC)) {
  summary.push(
    `SKIPPED symbols check: need both ${RM_SRC} and ${LVS_REACT_SRC} ` +
      `(set RM_SRC / LVS_REACT_SRC).`,
  );
} else {
  const r = checkSymbols(appImports);
  allErrors.push(...r.errors);
  summary.push(
    `symbols: ${r.total} export name(s) defined by BOTH realtime-modules and ` +
      `lvs-react — FORK DEBT ${r.debt}, deliberate ${r.deliberate}.`,
  );
  if (process.env.CHECK_FORKS_VERBOSE) {
    for (const [name, where] of [...r.runs].sort()) {
      summary.push(`           ${name}: app runs ${where}`);
    }
  }
}

if (allErrors.length > 0) {
  console.error('check-forks: FAIL\n');
  for (const e of allErrors) console.error('  ' + e + '\n');
  console.error(summary.map((s) => '  ' + s).join('\n'));
  console.error(
    '\n  Copying a file out of ui-components is how the same bug gets fixed twice.\n' +
      "  If you genuinely need a variant, the library needs a prop — not the app a copy.\n",
  );
  process.exit(1);
}

console.log('ok check-forks: pass');
for (const s of summary) console.log('   ' + s);
console.log(
  '   Drive the DEBT numbers down by deleting an app file and importing the library instead,\n' +
    '   then removing its line from the allowlist. Run with CHECK_FORKS_VERBOSE=1 for per-symbol detail.',
);
