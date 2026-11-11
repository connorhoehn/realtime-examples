// Browser stand-in for `node:module` inside distributed-core.
//
// The app imports `distributed-core/applications/document` (App.tsx,
// legacyDocModel.ts), and realtime-modules' browser client reaches it too.
// distributed-core's ESM build puts that entry in a shared chunk whose first
// two lines are a Node-only CJS bridge:
//
//   import { createRequire as __dcoreCreateRequire } from 'node:module';
//   const require = __dcoreCreateRequire(import.meta.url);
//
// `createRequire` is CALLED at module evaluation, so the chunk needs a real
// function there; the `require` it returns is only consulted by the chunk's
// `__require` helper, which the document model never reaches.
//
// Vite treats `node:module` differently on its two code paths, so the stub has
// to be installed on both:
//
//   - `vite build` (Rollup) fails to resolve it. The Vite plugin below answers
//     the import first.
//   - `vite dev` pre-bundles distributed-core with esbuild, which never runs
//     Vite plugins. Vite's own dep plugin replaces the builtin with an empty
//     "browser-external" proxy, so `createRequire` is undefined and evaluating
//     the chunk throws "createRequire is not a function" — a blank page on
//     every route. The esbuild plugin below goes into
//     `optimizeDeps.esbuildOptions.plugins`, which run before Vite's.
//
// Both are scoped to importers inside distributed-core, so a real use of
// `node:module` anywhere else still fails loudly.

import type { Plugin } from 'vite'
import type { Plugin as EsbuildPlugin } from 'esbuild'

const STUB_ID = '\0distributed-core-node-module-stub'
const ESBUILD_NAMESPACE = 'distributed-core-node-module-stub'

export const NODE_MODULE_STUB_SOURCE =
  'export function createRequire() { return function browserRequire(id) { throw new Error("require(" + JSON.stringify(id) + ") is not available in the browser"); }; }\n' +
  'export default { createRequire };\n'

export function isDistributedCoreNodeModuleImport(source: string, importer: string | undefined): boolean {
  return (source === 'node:module' || source === 'module') && !!importer && /[\\/]distributed-core[\\/]/.test(importer)
}

/** Rollup/Vite side: used by `vite build` and by modules Vite transforms in dev. */
export function distributedCoreNodeModuleStub(): Plugin {
  return {
    name: 'distributed-core-node-module-stub',
    enforce: 'pre',
    resolveId(source, importer) {
      return isDistributedCoreNodeModuleImport(source, importer) ? STUB_ID : null
    },
    load(id) {
      return id === STUB_ID ? NODE_MODULE_STUB_SOURCE : null
    },
  }
}

/** esbuild side: used by the dev server's dependency pre-bundling. */
export function distributedCoreNodeModuleStubEsbuild(): EsbuildPlugin {
  return {
    name: 'distributed-core-node-module-stub',
    setup(build) {
      build.onResolve({ filter: /^(node:)?module$/ }, (args) =>
        isDistributedCoreNodeModuleImport(args.path, args.importer)
          ? { path: 'node:module', namespace: ESBUILD_NAMESPACE }
          : undefined,
      )
      build.onLoad({ filter: /.*/, namespace: ESBUILD_NAMESPACE }, () => ({
        contents: NODE_MODULE_STUB_SOURCE,
        loader: 'js',
      }))
    },
  }
}
