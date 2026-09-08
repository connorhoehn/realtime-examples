#!/usr/bin/env node
// Fail on a module under src/ that no user can ever reach.
//
// ── THE PATTERN THIS GUARD EXISTS FOR ──────────────────────────────────────
//
// Things get built here and then never connected. Not abandoned half-written —
// FINISHED, tested, and left with no mount point. The replay scrubber is the
// canonical case: `replay/Scrubber.tsx` was a complete transport control with a
// slider, play/pause, keyboard shortcuts and 4 test files. On 2026-05-05 commit
// c7d2116a finished polishing it and, the same day, commit 9361a18e dropped
// `<Scrubber replay={replay} />` from the run-detail page. It sat on disk for
// four months. Two e2e specs eventually grew comments explaining that the thing
// they used to drive "still exists but nothing imports it" — the codebase
// documenting its own dead code because nothing would fail if it didn't.
//
// Every signal a normal workflow gives you says such a module is fine:
//
//   * `tsc --noEmit` type-checks it happily — it is well-typed dead code.
//   * `vitest run` runs its tests and they PASS — a test import is an import.
//   * `eslint` sees exported symbols and reports no unused anything.
//   * `vite build` tree-shakes it out, so the bundle never grows.
//
// So the file survives every gate, gets migrated during library sweeps, gets
// its colors fixed during theme passes, and accumulates edits that reach no
// screen. `dfd388d1` improved event glyph coverage in two files, both dead.
//
// ── WHAT THIS ASKS THAT THE OTHER GUARDS CANNOT ────────────────────────────
//
// `check-forks.mjs` asks "are these two copies drifting?" and `check-css` /
// `check-classes` ask "does this style actually apply?". All three assume the
// file is on a page. This one asks the prior question: is there any path at
// all from the app's entry point to this module? It walks the import graph
// from `src/main.tsx` and reports what it never reaches.
//
// ── THE TWO FAILURE CLASSES ────────────────────────────────────────────────
//
//   DEAD       Nothing imports it, anywhere. Delete it.
//
//   TEST-ONLY  A test imports it and nothing else does. This is the more
//              dangerous shape, because the suite is green and the coverage
//              number goes UP. A passing test proves the module works; it says
//              nothing about whether a user can get to it.
//
// Both mean "no path to a user", which is the actual bar.
//
// ── STALE ALLOWLIST ENTRIES ARE ALSO A FAILURE ─────────────────────────────
//
// An allowlisted module that later gets wired up must leave the allowlist, or
// the list slowly becomes a list of lies and the next person reads a "not
// connected yet" reason about something that shipped months ago. So an entry
// that IS now reachable fails too, with instructions to delete the entry.
//
// ── WHAT IT DELIBERATELY DOES NOT CATCH ────────────────────────────────────
//
// * SYMBOL-level death. Reachability is per FILE. A module with one live
//   export and nine dead ones is fully reachable and this guard says nothing.
//   The unit here is the module, because that is the unit people delete.
// * A module reachable from `main.tsx` through a ROUTE that no navigation
//   links to. That is dead to a user but alive in the graph. Only clicking
//   through the app, or an e2e spec, finds those.
// * Runtime-computed specifiers — `import('./renderers/' + kind)`. There are
//   none today (no `import.meta.glob` either), and if one appears the modules
//   behind it will look dead. Allowlist them, naming the registry.
// * Specifiers written inside COMMENTS or strings. The extractor is regex, not
//   a parser, so a path mentioned in prose can keep a module looking alive.
//   That direction is the safe one: it under-reports, never over-reports.
// * Anything outside `frontend/src`. ui-components is a LIBRARY whose barrel
//   exports are somebody's public API — unused here means nothing there. The
//   gateway, platform-api and LVS are not looked at.
// * UNTRACKED files are invisible. The file list comes from `git ls-files`, so
//   a module you have only just written — never `git add`ed — is not walked and
//   not reported. Verified: an unreferenced component passes clean until it is
//   staged, at which point it reports DEAD. This is the right trade (the check
//   should describe the repository, not your scratch files) but it means the
//   guard cannot catch an orphan in the same breath as you create one, and a
//   pre-commit hook would see it only after `git add`.
//
// * Non-code files. CSS, JSON and assets are never reported, and an orphaned
//   stylesheet stays invisible.
// * Whether the code is any GOOD. A reachable module can still be nonsense.
//
// Usage: node scripts/check-orphan-modules.mjs [--verbose]
import { readFileSync, existsSync, statSync } from 'node:fs';
import { resolve, dirname, relative, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { execSync } from 'node:child_process';

const here = dirname(fileURLToPath(import.meta.url));
const root = resolve(here, '..');
const self = relative(root, fileURLToPath(import.meta.url));

// ── Allowlist ─────────────────────────────────────────────────────────────
//
// Each entry needs a REASON, and the bar is high: this list is the difference
// between "we decided" and "nobody noticed". Two kinds of entry are legitimate.
//
//   1. NEARLY CONNECTED — a finished feature that is one or two wires from a
//      user. Deleting one of these is worse than leaving it, so the reason
//      must say WHAT the missing wire is, concretely enough to act on.
//   2. STRUCTURALLY UNREACHABLE — something the graph walk cannot see, e.g. a
//      module behind a string-keyed registry. Name the registry.
//
// "It might be useful later" is not a reason. Neither is "it has tests".
const ALLOW = [
  {
    file: 'src/components/SocialPanel.tsx',
    reason:
      'ONE ROUTE AWAY. A complete profile / followers / following card, fully ' +
      'migrated to ui-components composites (b7986f96) and wired to the live ' +
      'platform-api social hooks. It lost its mount when /social/rooms was ' +
      'rebuilt around SocialRoute. Wire: render it from SocialTabContent, or ' +
      'give it a /social/profile route in App.tsx.',
  },
  {
    file: 'src/hooks/useFriends.ts',
    reason:
      'Only consumer is SocialPanel.tsx, allowlisted above. Live client for ' +
      "platform-api's follow / unfollow / followers endpoints — it works, it " +
      'is simply not on a page. Dies with SocialPanel or lives with it.',
  },
  {
    file: 'src/hooks/useSocialProfile.ts',
    reason:
      'Only consumer is SocialPanel.tsx, allowlisted above. Same argument: a ' +
      'working profile read/update client with no mount point.',
  },
  {
    file: 'src/voice/canvasContextSource.ts',
    reason:
      'TWO WIRES AWAY, and it is the piece that decides whether dictation ' +
      'works at all. Its module header explains the bug it fixes: the live ' +
      'sampler (lib/captureContext.ts) only knows the route, so on a canvas ' +
      'document every spoken remark resolves to tier "route" -> confidence ' +
      '"low" -> attachState "inbox" and attaches to nothing, forever. Wires: ' +
      '(1) CanvasDocumentPane calls registerCanvasEditor() on mount; ' +
      '(2) useTranscribeControl calls buildDictationSample() instead of ' +
      'buildCaptureSample(). Both files are under doc-editor/, owned elsewhere.',
  },
  {
    file: 'src/components/pipelines/StepTimeline.tsx',
    reason:
      'ONE TAB AWAY. A per-step waterfall showing duration and LLM ' +
      'first-token latency, with attempt/retry history (its test is the ' +
      'hub#1287 attempt-history coverage). The run-detail page already has a ' +
      'tab bar (PipelineRunReplayPage.tsx:770) carrying Steps and Executor ' +
      'Log; this is a third entry. It overlaps ui-components StepTree, which ' +
      'serves the Steps tab, so decide between them rather than adding both.',
  },
  {
    file: 'src/components/pipelines/utils/stringUtils.ts',
    reason:
      'The EXTRACTION landed and the adoption did not. 113c1ed5 pulled ' +
      'slugify/truncate out of the pages that duplicated them, but both call ' +
      'sites still define their own local slugify — PipelinesPage.tsx:242 and ' +
      'PipelineEditorPage.tsx:92. Deleting the shared copy re-blesses the ' +
      'duplication; the fix is to finish the refactor.',
  },
  {
    file: 'src/editor/suggestions/index.ts',
    reason:
      'A barrel nothing imports — every consumer reaches into the deep paths ' +
      '(SuggestionModeContext, SuggestionModeBar, DocumentSuggestionsPane). ' +
      'It carries the three-step wiring instructions for the track-changes ' +
      'extension, including why SuggestionMarks must NOT be spread alongside ' +
      'SuggestChanges, and that comment is load-bearing for whoever mounts it ' +
      'next. Active area — 4dbd1c72 was yesterday.',
  },
  {
    file: 'src/editor/suggestions/SuggestionReviewPanel.tsx',
    reason:
      'Reachable only through the allowlisted barrel above. Looks superseded ' +
      'by DocumentSuggestionsPane (which IS mounted, DocumentEditorPage.tsx:83) ' +
      'but the redlining surface is being actively reworked; deciding that ' +
      'belongs to whoever owns doc-editor, not to a dead-code sweep.',
  },
  {
    file: 'src/components/doc-editor/ActivityFeed.tsx',
    reason:
      'Dead — the live sidebar feed is components/ActivityPanel.tsx, which has ' +
      'its own useActivityFeed. dfd388d1 taught THIS one to describe eight ' +
      'doc.* events and none of it reached a screen. Not deleted here only ' +
      'because doc-editor/ is owned by another lane; hand it over.',
  },
];

const allowed = new Map(ALLOW.map((a) => [a.file, a.reason]));

// ── Entry points ──────────────────────────────────────────────────────────
//
// The app has exactly one: the module index.html loads. Everything a user can
// see is downstream of it. Test files are NOT entry points — that is the whole
// point of the TEST-ONLY class — but they are walked separately so the report
// can say which of the two shapes a finding is.
const HTML_ENTRY_RE = /<script[^>]+src="(\/src\/[^"]+)"/g;
function htmlEntries() {
  const html = readFileSync(resolve(root, 'index.html'), 'utf8');
  const out = [];
  let m;
  while ((m = HTML_ENTRY_RE.exec(html))) out.push(m[1].replace(/^\//, ''));
  return out;
}

const CODE_RE = /\.(tsx?|jsx?|mts|cts)$/;
const isTest = (f) => /(^|\/)__tests__\//.test(f) || /\.(test|spec)\.[tj]sx?$/.test(f);

// `git ls-files` is the file list because it excludes build output and
// anything ignored. It reports the INDEX, though, so a file deleted in the
// working tree but not yet staged is still listed — hence the existsSync
// filter. The guard answers for the tree you are looking at, not the one git
// has recorded.
const files = execSync("git ls-files 'src/**' 'src/*'", { cwd: root, encoding: 'utf8' })
  .split('\n')
  .filter(Boolean);
const code = files.filter(
  (f) => CODE_RE.test(f) && !f.endsWith('.d.ts') && existsSync(resolve(root, f)),
);

// ── Specifier extraction and resolution ───────────────────────────────────
//
// Regex, not a parser. Every form that can create an edge in the real graph is
// covered: static import, `export ... from`, bare side-effect import, dynamic
// `import()`, CommonJS `require()`, and `vi.mock()` — that last one matters
// because a vi.mock of a path is a hard dependency at collection time even
// though nothing imports the module.
const SPEC_RE = [
  /\bfrom\s*['"]([^'"]+)['"]/g,
  /\bimport\s*\(\s*['"]([^'"]+)['"]\s*\)/g,
  /\bimport\s+['"]([^'"]+)['"]/g,
  /\brequire\s*\(\s*['"]([^'"]+)['"]\s*\)/g,
  /\bvi\.mock\s*\(\s*['"]([^'"]+)['"]/g,
];

const EXT_ORDER = ['.ts', '.tsx', '.js', '.jsx', '.mts', ''];
function resolveSpec(spec, fromFile) {
  // Bare package specifiers and alias roots resolve outside src/; not our graph.
  if (!spec.startsWith('.') && !spec.startsWith('/')) return null;
  let base = spec.startsWith('/')
    ? resolve(root, spec.slice(1))
    : resolve(root, dirname(fromFile), spec);
  base = base.split('?')[0]; // strip Vite suffixes like ?raw / ?url
  for (const e of EXT_ORDER) {
    const p = base + e;
    if (existsSync(p) && statSync(p).isFile()) return relative(root, p);
  }
  for (const e of ['.ts', '.tsx', '.js', '.jsx']) {
    const p = join(base, 'index' + e);
    if (existsSync(p)) return relative(root, p);
  }
  return null;
}

const edges = new Map();
for (const f of code) {
  const src = readFileSync(resolve(root, f), 'utf8');
  const out = new Set();
  for (const re of SPEC_RE) {
    re.lastIndex = 0;
    let m;
    while ((m = re.exec(src))) {
      const r = resolveSpec(m[1], f);
      if (r && r !== f) out.add(r);
    }
  }
  edges.set(f, out);
}

function reach(seeds) {
  const seen = new Set(seeds.filter((s) => edges.has(s)));
  const stack = [...seen];
  while (stack.length) {
    for (const d of edges.get(stack.pop()) ?? []) {
      if (!seen.has(d)) {
        seen.add(d);
        stack.push(d);
      }
    }
  }
  return seen;
}

const entries = htmlEntries();
const missingEntry = entries.filter((e) => !edges.has(e));
if (missingEntry.length) {
  console.error(
    `index.html points at ${missingEntry.join(', ')}, which is not a tracked ` +
      `source file. The graph walk has no root; fix that before trusting this guard.`,
  );
  process.exit(2);
}

const live = reach(entries);
const testFiles = code.filter(isTest);
const viaTests = reach([...testFiles, 'src/test-setup.ts']);

const orphans = code.filter((f) => !live.has(f) && !isTest(f) && f !== 'src/test-setup.ts');
const importersOf = new Map();
for (const [f, ds] of edges) {
  for (const d of ds) {
    if (!importersOf.has(d)) importersOf.set(d, new Set());
    importersOf.get(d).add(f);
  }
}

const findings = orphans
  .filter((f) => !allowed.has(f))
  .map((f) => ({
    file: f,
    kind: viaTests.has(f) ? 'TEST-ONLY' : 'DEAD',
    importers: [...(importersOf.get(f) ?? [])],
  }));

// An allowlist entry that got wired up, or deleted, is a lie waiting to be read.
const stale = ALLOW.filter((a) => live.has(a.file) || !edges.has(a.file)).map((a) => ({
  ...a,
  why: live.has(a.file) ? 'is now reachable from the app' : 'no longer exists',
}));

if (process.argv.includes('--verbose')) {
  console.log(
    `${code.length} source files, ${testFiles.length} of them tests. ` +
      `${live.size} reachable from ${entries.join(', ')}. ` +
      `${orphans.length} orphaned, ${allowed.size} allowlisted.`,
  );
}

if (!findings.length && !stale.length) {
  console.log(
    `Every module under src/ has a path to a user, or an allowlisted reason ` +
      `not to (${ALLOW.length}). Walked ${code.length} files from ${entries.join(', ')}.`,
  );
  process.exit(0);
}

if (findings.length) {
  console.log('\nMODULES NO USER CAN REACH\n');
  for (const f of findings) {
    console.log(`${f.file}   [${f.kind}]`);
    if (f.kind === 'TEST-ONLY') {
      console.log(`  imported ONLY by  ${f.importers.join(', ')}`);
      console.log(`  A green test is not a path to a user.`);
    } else if (f.importers.length) {
      console.log(`  imported by  ${f.importers.join(', ')}  — all of them orphans too`);
    } else {
      console.log(`  imported by  NOTHING, anywhere in src/`);
    }
    console.log('');
  }
}

if (stale.length) {
  console.log('\nSTALE ALLOWLIST ENTRIES\n');
  for (const s of stale) {
    console.log(`${s.file}   ${s.why}`);
    console.log(`  its recorded reason is now wrong:  ${s.reason.slice(0, 100)}…\n`);
  }
  console.log(
    `Delete these entries from ALLOW in ${self}. An allowlist that describes\n` +
      `things as "not connected yet" months after they shipped is worse than no\n` +
      `allowlist: the next person reads it and believes it.\n`,
  );
}

if (findings.length) {
  console.log(
    `WHY THIS IS AN ERROR AND NOT A CLEANUP TICKET.\n` +
      `\n` +
      `  Nothing else in this repo goes red for an unreachable module. tsc\n` +
      `  type-checks it, eslint sees its exports used by its own test, vitest\n` +
      `  runs that test and passes, and vite tree-shakes it so the bundle never\n` +
      `  grows. It survives every gate, so it gets carried along: library\n` +
      `  migrations rewrite it, theme passes recolor it, and each of those edits\n` +
      `  reaches no screen. replay/Scrubber.tsx lived like that for four months\n` +
      `  while two e2e specs grew comments explaining it was dead.\n` +
      `\n` +
      `  The cost is not bytes. It is that the next person reads it as evidence\n` +
      `  of how the app works.\n` +
      `\n` +
      `FIX, in order of preference:\n` +
      `  1. Wire it up. If it is one import from a page, that is the answer.\n` +
      `  2. Delete it, with its tests, and say in the commit message what the\n` +
      `     feature was for and why it never landed. "We deleted the replay UI"\n` +
      `     is a fact someone needs in six months.\n` +
      `  3. Allowlist it in ${self}, with a reason that names the\n` +
      `     missing wire concretely. Not "might be useful" — which file has to\n` +
      `     import it, and who owns that file.\n` +
      `\n` +
      `${findings.length} module(s).`,
  );
}

process.exit(1);
