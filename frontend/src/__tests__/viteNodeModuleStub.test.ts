/**
 * @vitest-environment node
 */
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { build, type Plugin as EsbuildPlugin } from 'esbuild';
import type { Plugin, UserConfig } from 'vite';
import { afterAll, describe, expect, it } from 'vitest';
import viteConfig from '../../vite.config';

/**
 * The dev server pre-bundles `distributed-core/applications/document` with
 * esbuild, which does not run Vite plugins. distributed-core's ESM chunk calls
 * `createRequire` from `node:module` at load time, and Vite's dep optimizer
 * replaces that builtin with an empty "browser-external" module — so without
 * the esbuild-side stub every dev route rendered blank with
 * "createRequire is not a function", while `vite build` (which does run the
 * Vite plugin) was fine.
 *
 * This bundles the real distributed-core entry the way the optimizer does
 * (browser platform, the config's own esbuild plugins first, unresolved Node
 * builtins turned into empty modules last) and evaluates the result.
 */

const frontendRoot = resolve(dirname(fileURLToPath(import.meta.url)), '..', '..');
const documentEntry = createRequire(join(frontendRoot, 'package.json')).resolve('distributed-core/applications/document')
  // The optimizer resolves the browser ("import") condition: the ESM build.
  .replace(/[\\/]dist[\\/]applications[\\/]/, '/dist/esm/applications/');

/** What Vite's dep plugin does with a Node builtin in a browser bundle. */
const browserExternal: EsbuildPlugin = {
  name: 'browser-external',
  setup(b) {
    b.onResolve({ filter: /^node:/ }, (args) => ({ path: args.path, namespace: 'browser-external' }));
    b.onLoad({ filter: /.*/, namespace: 'browser-external' }, () => ({ contents: 'module.exports = {}', loader: 'js' }));
  },
};

const workDir = mkdtempSync(join(tmpdir(), 'vite-node-module-stub-'));
afterAll(() => rmSync(workDir, { recursive: true, force: true }));

function resolvedConfig(command: 'serve' | 'build'): UserConfig {
  const factory = viteConfig as unknown as (env: { mode: string; command: string }) => UserConfig;
  return factory({ mode: 'development', command });
}

async function bundleAndLoad(plugins: EsbuildPlugin[], name: string): Promise<Record<string, unknown>> {
  const result = await build({
    entryPoints: [documentEntry],
    bundle: true,
    format: 'esm',
    platform: 'browser',
    write: false,
    logLevel: 'silent',
    plugins: [...plugins, browserExternal],
  });
  const file = join(workDir, `${name}.mjs`);
  writeFileSync(file, result.outputFiles[0].text);
  return import(/* @vite-ignore */ pathToFileURL(file).href);
}

describe('distributed-core node:module stub', () => {
  it('reproduces the dev failure when the optimizer has no stub', async () => {
    await expect(bundleAndLoad([], 'unstubbed')).rejects.toThrow(/createRequire\)? is not a function/);
  });

  it('dev dependency pre-bundling loads the document model in the browser', async () => {
    const plugins = resolvedConfig('serve').optimizeDeps?.esbuildOptions?.plugins ?? [];
    const mod = await bundleAndLoad(plugins, 'stubbed');
    const parseDocument = mod.parseDocument as (text: string) => { content: unknown[] };
    expect(typeof parseDocument).toBe('function');
    expect(parseDocument('# Title\n\nBody').content.length).toBeGreaterThan(0);
  });

  it('the Vite plugin applies to dev and build alike', () => {
    for (const command of ['serve', 'build'] as const) {
      const plugin = (resolvedConfig(command).plugins ?? [])
        .flat()
        .find((p): p is Plugin => !!p && typeof p === 'object' && 'name' in p && p.name === 'distributed-core-node-module-stub');
      expect(plugin, command).toBeDefined();
      expect(plugin?.apply, command).toBeUndefined();
    }
  });
});
