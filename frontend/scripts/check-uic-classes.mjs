#!/usr/bin/env node
// Verify every Tailwind utility this app writes actually PRODUCES a rule —
// either from ui-components' precompiled sheet, or from this app's own
// Tailwind build.
//
// WHY THIS EXISTS. A class that no stylesheet emits is not an error anywhere:
// it typechecks, it passes tests, and it survives a screenshot check (the
// element is still there, just unstyled). Only a machine catches it.
//
// WHAT CHANGED, AND WHAT DID NOT. This app used to have NO Tailwind build at
// all — it loaded only ui-components' precompiled CSS, so the app could use a
// utility only if the LIBRARY had happened to use it first, and everything
// else rendered nothing. That ceiling is gone: `src/index.css` now runs a
// utilities-only Tailwind build (see the header comment there for why it emits
// no preflight, no theme and no new cascade layer), which covers the plain
// scale, arbitrary values and the `md:`/`lg:` variants.
//
// The guard is NOT obsolete, because that build deliberately references only
// Tailwind's DEFAULT theme. The library's own token namespace —
// `--color-accent-bg`, `--color-neutral-border`, `--color-paper-ink-muted` and
// the ~100 others — is invisible to it, so a token utility the library never
// emitted, `text-paper-ink-muted` among them, still produces NOTHING.
// Verified: putting four such classes in a source file left the built CSS byte
// for byte identical, because the app's build generated none of them. Most
// happen to be covered by the library anyway; the ones that are not are exactly
// the failure this guard still exists to catch.
//
// HOW IT KNOWS. Rather than hardcoding what the app build can generate, it
// compiles `src/index.css` with the real Tailwind compiler against the real
// candidate list, and treats whatever that emits as available. There is no
// second copy of the config to drift.
//
// Usage: node scripts/check-uic-classes.mjs <file...>
import { readFileSync, existsSync } from 'node:fs';
import { resolve, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createRequire } from 'node:module';
import { compile } from 'tailwindcss';

const here = dirname(fileURLToPath(import.meta.url));
const appCssPath = resolve(here, '../src/index.css');
const libCssPath = resolve(
  here,
  '../node_modules/@connorhoehn/ui-components/dist/ui-components.css',
);

const available = new Set();
// Every custom property the app can actually resolve at runtime.
//
// This became necessary the moment the app gained a Tailwind build. Before it,
// `accent-[var(--color-accent-solid)]` produced no CSS at all and the missing
// CLASS was the signal. Now the class compiles fine and emits
// `accent-color: var(--color-accent-solid)` — which paints nothing, because
// that token is defined nowhere. The rule exists; the paint does not; the
// class check has no opinion. Found in the pipelines table, where a
// hand-rolled checkbox fell back to the browser's default accent colour.
const definedTokens = new Set();

// Harvest every class name a stylesheet defines. Used for both the library's
// precompiled sheet and the output of this app's own Tailwind build, so the two
// sources are read by exactly the same rules.
function harvest(css) {
  for (const m of css.matchAll(/\.((?:[a-zA-Z0-9_%.:@[\]/-]|\\.)+)/g)) {
    // Stop at the first UNESCAPED colon: that is where the class name ends and
    // a pseudo-class begins. Tailwind escapes the colon inside a variant, so
    // `.hover\:bg-surface-hover:hover` is the class `hover:bg-surface-hover`
    // plus the `:hover` pseudo — and taking the whole run made every hover,
    // focus and disabled utility in the library look absent. A guard that
    // reports false missing classes is a guard people learn to ignore.
    const raw = m[1];
    let name = '';
    for (let i = 0; i < raw.length; i += 1) {
      if (raw[i] === '\\') { name += raw[i] + (raw[i + 1] ?? ''); i += 1; continue; }
      if (raw[i] === ':') break;
      name += raw[i];
    }
    const unescaped = name.replace(/\\(.)/g, '$1');
    available.add(unescaped);
    // Also register the bare class when the selector qualifies it with an
    // attribute. `.suggestion[data-suggestion-username]:hover::after` is the only
    // place `.suggestion` appears — it carries no declarations of its own and
    // exists so `.suggestion--insert` and that attribute rule have something to
    // hang off. Without this, every such hook class reports as missing, and a
    // guard that raises false alarms is one people learn to ignore.
    const bracket = unescaped.indexOf('[');
    if (bracket > 0) available.add(unescaped.slice(0, bracket));
  }
}

const libCss = readFileSync(libCssPath, 'utf8');
harvest(libCss);
for (const src of [libCss, readFileSync(appCssPath, 'utf8')]) {
  for (const m of src.matchAll(/(--[a-zA-Z0-9-]+)\s*:/g)) definedTokens.add(m[1]);
}

/**
 * Custom properties a class names with no fallback. `var(--x, #f8fafc)` is
 * fine either way — the fallback IS a definition.
 */
function undefinedTokensIn(cls) {
  const out = [];
  for (const ref of cls.matchAll(/var\((--[a-zA-Z0-9-]+)(\s*,)?/g)) {
    if (!ref[2] && !definedTokens.has(ref[1])) out.push(ref[1]);
  }
  return out;
}

// The app's own build. `src/index.css` is fed to the real compiler rather than
// re-declared here, so this can never disagree with what Vite ships: it carries
// the app's plain CSS (the `.app-sticky-below-*` chrome offsets, `.ProseMirror`)
// AND the `@import "tailwindcss/…"` lines, and compiling it yields both.
const requireFrom = createRequire(resolve(here, '../package.json'));
async function harvestAppBuild(candidates) {
  const compiled = await compile(readFileSync(appCssPath, 'utf8'), {
    base: dirname(appCssPath),
    loadStylesheet: async (id, base) => {
      const path = requireFrom.resolve(id);
      return { path, base, content: readFileSync(path, 'utf8') };
    },
  });
  harvest(compiled.build([...candidates]));
}

// Structural utilities that carry no declarations of their own.
const ALWAYS_OK = /^(group|peer|sr-only|contents)$/;

// The npm script feeds this from `git ls-files`, which reports the INDEX — so
// a file deleted in the working tree but not yet staged is still on the list
// and readFileSync throws ENOENT with a raw node stack. Skip what is gone.
const files = process.argv.slice(2).filter((f) => existsSync(f));
if (!files.length) {
  console.error('usage: check-uic-classes.mjs <file...>');
  process.exit(2);
}

// Pass 1: collect every candidate, per file. The app's Tailwind build only
// emits classes it is asked for, so the full candidate list has to exist before
// anything can be declared missing.
const perFile = new Map();
for (const f of files) {
  const src = readFileSync(f, 'utf8');
  const found = new Map();

  // Two kinds of site, because a class does not have to be written at the
  // `className=` that uses it.
  //
  // The second kind is the one that let a broken class ship: DocumentHeader
  // holds its dropdown styling in module constants
  // (`const DROPDOWN_CLASS = 'absolute right-0 …'`) and writes
  // `className={DROPDOWN_CLASS}`. At the className site there is no string
  // literal at all, so scanning only className sites reported "all classes
  // present" while an entire file's worth of classes went unread — and
  // `max-h-[calc(100vh-13rem)]`, which ui-components never emitted, rendered
  // nothing. Any SCREAMING_SNAKE constant whose name ends in CLASS/CLASSES/CLS
  // and whose initializer is only string literals joined by `+` is a class
  // list by convention here, so read those too.
  const sites = [
    ...src.matchAll(/className\s*=\s*(?:"([^"]*)"|\{(?:[^{}]|\{[^{}]*\})*\})/g),
    ...src.matchAll(
      /\bconst\s+[A-Z][A-Z0-9_]*(?:CLASS|CLASSES|CLS)\s*=\s*((?:\s*(?:'[^']*'|"[^"]*"|`[^`$]*`)\s*\+?)+);/g,
    ),
  ];
  for (const m of sites) {
    // Strip comments FIRST. A `cn(...)` call routinely carries a paragraph of
    // explanation, and one apostrophe in it — "the card's background" — makes
    // the string-literal scan below match from that apostrophe to the next
    // one, swallowing the prose in between and reporting every word as a
    // missing class. Measured on ui-components' social/ directory: 93 false
    // positives, `A`, `and`, `background.` and `cn(` among them. A guard that
    // noisy is a guard nobody reads.
    const withoutComments = m[0]
      .replace(/\/\*[\s\S]*?\*\//g, ' ')
      .replace(/(^|[^:])\/\/[^\n]*/g, '$1');
    // Then drop comparison operands: in `${tone === 'danger' ? 'text-danger'
    // : …}` the string 'danger' is a value being tested, not a class.
    const scanned = withoutComments.replace(/[\w$.[\]]+\s*[=!]==?\s*(['"`])[^'"`]*\1/g, '');
    const literals =
      m[1] !== undefined
        ? [m[1]]
        : [...scanned.matchAll(/'([^']*)'|"([^"]*)"|`([^`]*)`/g)].map((x) => x[1] ?? x[2] ?? x[3]);
    for (const lit of literals) {
      if (!lit) continue;
      for (const raw of lit.split(/\s+/)) {
        // Strip stray delimiters the expression scan can drag in, then keep
        // only things that actually look like a utility class. Ternary
        // operators, braces and quotes are syntax, not classes.
        const cls = raw.trim().replace(/^['"`{(]+|['"`}),;]+$/g, '');
        if (!cls || cls.includes('${') || ALWAYS_OK.test(cls)) continue;
        // Arbitrary values carry parens, commas and operators —
        // `max-h-[calc(100vh-13rem)]`, `w-[min(70vh,32rem)]`. The old shape
        // test rejected them, so the exact classes most likely to be absent
        // from a precompiled sheet were the ones it silently skipped.
        if (!/^[a-zA-Z][a-zA-Z0-9_:./[\]%!(),*+-]*$/.test(cls)) continue;
        found.set(cls, (found.get(cls) ?? 0) + 1);
      }
    }
  }
  if (found.size) perFile.set(f, found);
}

// Pass 2: ask the app's Tailwind build which of those it can generate.
const allCandidates = new Set();
for (const found of perFile.values()) for (const cls of found.keys()) allCandidates.add(cls);
await harvestAppBuild(allCandidates);

// Pass 3: report whatever neither source produces.
let missingTotal = 0;
for (const [f, found] of perFile) {
  const missing = [...found].flatMap(([cls, n]) => {
    if (!available.has(cls)) return [[cls, n]];
    const dead = undefinedTokensIn(cls);
    return dead.map((t) => [`${cls}  → ${t} is defined nowhere`, n]);
  });
  if (!missing.length) continue;
  missingTotal += missing.length;
  console.log(`\n${f}`);
  for (const [cls, n] of missing.sort()) {
    console.log(`  MISSING  ${cls}${n > 1 ? `  (x${n})` : ''}`);
  }
}
if (missingTotal) {
  console.log(
    `\n${missingTotal} class(es) produced by NEITHER ui-components.css nor this` +
      ` app's Tailwind build — these render NOTHING.`,
  );
  process.exit(1);
}
console.log(
  `All classes resolve, via ui-components.css or the app's own Tailwind build` +
    ` (${files.length} file(s) checked).`,
);
