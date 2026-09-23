import { readFileSync, readdirSync, statSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

/**
 * ui-components (and realtime-modules' CJS subpaths) are `optimizeDeps.exclude`d,
 * which hides their whole import graph from Vite's cold-start scan. Any
 * third-party package the browser reaches only through one of their lazy
 * chunks is then discovered mid-session, added to the deps cache, and Vite
 * full-reloads every open tab ("✨ optimized dependencies changed. reloading").
 * That reload is what emptied the Activity canvas mid-sweep (agent-loops README
 * item 81). The cure is to name every such package up front, in `include` (pre-
 * bundle at cold start) or `exclude` (serve as-is, never optimize) — this test
 * fails the moment a library pin reaches a package the config does not name.
 */
const root = resolve(dirname(fileURLToPath(import.meta.url)), '..', '..');
const config = readFileSync(join(root, 'vite.config.ts'), 'utf8');

const NODE_BUILTINS = new Set(['fs', 'path', 'url', 'http', 'https', 'crypto', 'stream', 'events', 'buffer', 'util', 'os', 'net', 'tls', 'zlib', 'child_process', 'worker_threads', 'assert']);
const BARE = /^(@[a-z0-9][\w.-]*\/)?[a-z0-9][\w.-]*(\/[\w.@/-]+)?$/;

function quotedStrings(block: string): string[] {
  const withoutComments = block.replace(/\/\/[^\n]*/g, '').replace(/\/\*[\s\S]*?\*\//g, '');
  return [...withoutComments.matchAll(/'([^']+)'/g)].map((match) => match[1]);
}

function optimizeDepsList(name: 'include' | 'exclude'): string[] {
  const start = config.indexOf(`${name}: [`, config.indexOf('optimizeDeps: {'));
  if (start < 0) throw new Error(`optimizeDeps.${name} not found`);
  const end = config.indexOf('\n    ],', start);
  return quotedStrings(config.slice(start, end));
}

function jsFiles(dir: string): string[] {
  const out: string[] = [];
  for (const entry of readdirSync(dir)) {
    const path = join(dir, entry);
    if (statSync(path).isDirectory()) out.push(...jsFiles(path));
    else if (entry.endsWith('.js')) out.push(path);
  }
  return out;
}

const ALIASED = new Set(quotedStrings(config.slice(config.indexOf('alias: {'), config.indexOf('\n    },', config.indexOf('alias: {')))));

function isInstalledPackage(packageName: string, libraryDir: string): boolean {
  if (ALIASED.has(packageName)) return true;
  const libraryRoot = libraryDir.slice(0, libraryDir.indexOf('/dist'));
  return [join(root, 'node_modules', packageName), join(libraryRoot, 'node_modules', packageName)]
    .some((dir) => { try { return statSync(dir).isDirectory(); } catch { return false; } });
}

/** Bare import specifiers, keyed by the first chunk that imports them. */
function reachedPackages(dirs: string[]): Map<string, string> {
  const reached = new Map<string, string>();
  for (const dir of dirs) {
    for (const file of jsFiles(dir)) {
      const source = readFileSync(file, 'utf8');
      const specifiers = [
        ...source.matchAll(/\bfrom\s*["']([^"'\n]+)["']/g),
        ...source.matchAll(/\bimport\s*\(\s*["']([^"'\n]+)["']\s*\)/g),
        ...source.matchAll(/\bimport\s+["']([^"'\n]+)["']/g),
      ].map((match) => match[1]);
      for (const specifier of specifiers) {
        // Stylesheets are served, never pre-bundled; a specifier no package
        // dir answers to is a string literal in a comment or template, not an import.
        if (!BARE.test(specifier) || specifier.startsWith('@connorhoehn/') || specifier.endsWith('.css')) continue;
        const packageName = specifier.startsWith('@') ? specifier.split('/').slice(0, 2).join('/') : specifier.split('/')[0];
        if (NODE_BUILTINS.has(packageName) || !isInstalledPackage(packageName, dir)) continue;
        if (!reached.has(specifier)) reached.set(specifier, file.slice(root.length + 1));
      }
    }
  }
  return reached;
}

const named = new Set([...optimizeDepsList('include'), ...optimizeDepsList('exclude')]);
const covered = (specifier: string) => {
  if (named.has(specifier)) return true;
  // `react` covers `react`; it does not cover `react/jsx-runtime` — Vite
  // optimizes each subpath entry separately, so subpaths are named exactly.
  const packageName = specifier.startsWith('@') ? specifier.split('/').slice(0, 2).join('/') : specifier.split('/')[0];
  return packageName === specifier && named.has(packageName);
};

describe('optimizeDeps names every package reached only through an excluded library', () => {
  const libraries = [
    join(root, 'node_modules/@connorhoehn/ui-components/dist'),
    join(root, 'node_modules/@connorhoehn/realtime-modules/dist/client'),
    join(root, 'node_modules/@connorhoehn/realtime-modules/dist/adapters'),
  ];

  it('reads the include and exclude lists from vite.config.ts', () => {
    expect(optimizeDepsList('include')).toContain('@connorhoehn/realtime-modules/client');
    expect(optimizeDepsList('exclude')).toContain('@connorhoehn/ui-components');
  });

  it('leaves nothing for the optimizer to discover mid-session', () => {
    const reached = reachedPackages(libraries);
    expect(reached.size).toBeGreaterThan(10);
    const missing = [...reached].filter(([specifier]) => !covered(specifier)).map(([specifier, file]) => `${specifier} (first via ${file})`);
    expect(missing, 'add each to optimizeDeps.include (pre-bundle) or .exclude (serve as-is) — a late discovery reloads every tab').toEqual([]);
  });

  it('the IVS import name is excluded, not just its alias target', () => {
    // The optimizer keys on the import specifier; the alias to @local-ivs
    // does not carry the exclusion across.
    expect(optimizeDepsList('exclude')).toContain('amazon-ivs-web-broadcast');
    expect(optimizeDepsList('exclude')).toContain('@local-ivs/web-broadcast');
  });
});
