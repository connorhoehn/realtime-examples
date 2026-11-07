import { defineConfig } from 'vitest/config'
import react from '@vitejs/plugin-react'
import tailwindcss from '@tailwindcss/vite'
import path from 'path'
import { loadEnv } from 'vite'
import { buildCsp } from './scripts/csp'

// The `@connorhoehn/realtime-modules/client/video` import path resolves
// straight to the realtime-modules package. The previous bifurcation
// (an alias that rewrote the path to `@connorhoehn/lvs-react` when
// VITE_VIDEO_PROVIDER was unset) silently broke production: HangoutOverlay
// destructures `hangoutResult.participants` (the realtime-modules shape)
// but lvs-react returns `members` instead, so participants was always
// undefined and the room widget showed "Waiting for others to join"
// forever. The alias is removed; both consumer paths now run the
// actually-imported package.
//
// VideoCallPanel still imports from `@connorhoehn/lvs-react` directly
// (its render code is written against SessionMember[] shape). That
// consumer is unaffected by this cleanup.

// https://vite.dev/config/
export default defineConfig(({ mode }) => {
  const cspEnv = { ...loadEnv(mode, __dirname, 'VITE_'), ...Object.fromEntries(Object.entries(process.env).filter(([k]) => k.startsWith('VITE_')) as [string, string][]) }

  return ({
  // Tailwind runs as a UTILITIES-ONLY build — no preflight, no theme output,
  // no extra cascade layer. See the header comment in src/index.css for why
  // each of those exclusions is what keeps it from colliding with
  // @connorhoehn/ui-components' own precompiled Tailwind sheet, and why the
  // `@layer` order statement there is load-bearing.
  plugins: [
    react(),
    tailwindcss(),
    {
      // realtime-modules' browser client (useCanvasDocument and the tiptap
      // canvas adapter) requires `distributed-core/applications/document`.
      // distributed-core 0.50.1's ESM build shares a chunk whose first line is
      // `import { createRequire } from 'node:module'` (a Node-only CJS bridge),
      // which Rollup cannot resolve for the browser. The document model never
      // calls it: the chunk's `__require` only fires when a CJS `require` is
      // missing, and the document entry never takes that path. Stub the
      // import for distributed-core importers only, so a real use of
      // `node:module` anywhere else still fails the build.
      name: 'distributed-core-node-module-stub',
      apply: 'build',
      enforce: 'pre',
      resolveId(source: string, importer?: string) {
        if (source === 'node:module' && importer && /[\\/]distributed-core[\\/]/.test(importer)) {
          return '\0distributed-core-node-module-stub'
        }
        return null
      },
      load(id: string) {
        if (id !== '\0distributed-core-node-module-stub') return null
        return 'export function createRequire() { return function browserRequire(id) { throw new Error("require(" + JSON.stringify(id) + ") is not available in the browser"); }; }'
      },
    },
    {
      // Production builds only: swaps the <!--csp--> marker in index.html for
      // the policy meta (dev needs inline scripts for HMR).
      name: 'html-csp',
      apply: 'build',
      transformIndexHtml: (html: string) =>
        html.replace('<!--csp-->', `<meta http-equiv="Content-Security-Policy" content="${buildCsp(cspEnv)}" />`),
    },
  ],
  envPrefix: ['VITE_'],
  // realtime-modules now ships CJS dist via a github: pin (v0.11.1+);
  // must be INCLUDED in optimize-deps so Vite pre-bundles its CJS exports
  // for ESM browser consumption. The legacy `exclude` was correct only
  // while RM was a `file:` symlink; that's no longer the case so excluding
  // it caused "module does not provide an export named 'useWebSocket'"
  // because the browser was loading the raw CJS file as ESM.
  // ui-components stays excluded — still uses same-React-instance semantics.
  // @local-ivs is excluded to avoid re-bundling its WebRTC native bindings.
  optimizeDeps: {
    include: [
      // Load runtime singletons before serving the first page. The library is
      // excluded below, so its lazy imports are invisible to the cold scan.
      // Discovering these later can mix old and new optimizer URLs in a tab.
      'react',
      'react-dom',
      'react-dom/client',
      'react/jsx-runtime',
      'react/jsx-dev-runtime',
      'yjs',
      'y-protocols/awareness',
      'y-protocols/sync',
      // ESM peers reached by the excluded collaboration editor. Warm them as
      // one graph rather than re-optimizing when the first document opens.
      'lib0/buffer', 'lib0/mutex', 'lib0/math', 'lib0/object', 'lib0/set',
      'lib0/diff', 'lib0/error', 'lib0/random', 'lib0/environment',
      'lib0/dom', 'lib0/eventloop', 'lib0/map', 'lib0/hash/sha256',
      '@tiptap/starter-kit',
      '@tiptap/extension-task-list',
      '@tiptap/extension-task-item',
      '@tiptap/extension-placeholder',
      '@tiptap/extension-collaboration',
      // ui-components 2.402+ graph/ (OrgGraph, RecordGraph force layout).
      'd3-force',

      '@connorhoehn/realtime-modules',
      '@connorhoehn/realtime-modules/client',
      '@connorhoehn/realtime-modules/client/ws',
      '@connorhoehn/realtime-modules/client/video',
      '@connorhoehn/realtime-modules/client/hangout-rooms',
      '@connorhoehn/realtime-modules/adapters/tiptap',
      // Same CJS-subpath rule as every entry above: RM's excalidraw adapter
      // dist is `"use strict"` + `exports.*`, so without pre-bundling the
      // browser loads it as ESM and throws
      //   does not provide an export named 'useCollaborativeDiagram'
      // Each RM subpath is a separate optimizer entry — adding a new one to
      // the package does not cover it.
      '@connorhoehn/realtime-modules/adapters/excalidraw',
      // VideoCallPanel imports from lvs-react directly; pre-bundle it too
      // so the CJS exports are wrapped as ESM for the browser.
      // react-markdown and its chain reach the browser ONLY through
      // ui-components' dist (MarkdownView / SummaryPanel), and ui-components is
      // `exclude`d below — so the cold-start scanner never sees them. Several
      // links in that chain are CJS (`style-to-js` in particular), which the
      // browser then loads as ESM and throws
      //   does not provide an export named 'default'
      // Listing the roots makes the optimizer pull the whole graph as ESM.
      'react-markdown',
      'remark-gfm',
      // zustand reaches the browser only through a lazily loaded chunk
      // (Excalidraw's), so the cold scan never sees it either; its ESM entry
      // imports the CJS `use-sync-external-store` shim by default import,
      // which the browser rejects with the same "does not provide an export
      // named 'default'" once the deps cache has been rebuilt without it.
      'zustand',
      'zustand/traditional',
      'use-sync-external-store/shim/with-selector',
      '@connorhoehn/lvs-react',
      '@connorhoehn/lvs-client',
      // Excalidraw is imported ONLY from inside ui-components' lazy
      // `ExcalidrawCanvas` chunk, and ui-components is `exclude`d below — so
      // Vite's cold-start dep scan never walks to it and it stays
      // un-prebundled. It then loads as raw source, and its CommonJS
      // transitive dep `es6-promise-pool` (no "module", no "type": "module")
      // is served as-is, so the browser throws
      //   does not provide an export named 'default'
      // and the /diagram route dies inside its ErrorBoundary. Listing it here
      // forces the CJS→ESM interop wrap. An `exclude`d package hides its whole
      // import graph from the scanner; anything only it reaches must be
      // named explicitly.
      '@excalidraw/excalidraw',
      // recharts is imported directly (Chart.tsx, PipelineMetrics.tsx) AND
      // through ui-components' dist (excluded). Its es6 build default-imports
      // several es-toolkit COMPAT entries — `import get from 'es-toolkit/compat/get'`
      // in util/DataUtils.js is the one that crashed — and es-toolkit's compat
      // dir is CommonJS (`module.exports = require('../dist/...').get`, no
      // "type":"module"). Served raw as ESM the browser throws
      //   does not provide an export named 'default' (at DataUtils.js)
      // Pinning recharts here forces the optimizer to bundle its whole graph,
      // which generates the CJS→ESM default-interop wrap for the compat
      // entries. es-toolkit is named too so the compat subpaths it reaches
      // ONLY through recharts are covered even when the scanner races.
      'recharts',
      'es-toolkit',
      'es-toolkit/compat',
      // Every other third-party package that the browser reaches ONLY through
      // ui-components' lazy chunks. None of these is CJS-broken; the point is
      // WHEN the optimizer learns about them. A package found after the cold
      // scan is added to the deps cache mid-session and Vite answers with
      //   ✨ new dependencies optimized: @tiptap/react, amazon-ivs-web-broadcast
      //   ✨ optimized dependencies changed. reloading
      // — a full page reload of every open tab, ~20–50 s after whichever
      // pane first imported the chunk. In the Activity panel that read as
      // "10 of 29 cards left the DOM mid-sweep" (agent-loops README item 81),
      // because the sweep kept clicking while the page was reloading. It
      // happens again after every deps-cache reset (each ui-components
      // re-pin restarts the server), so name them here once.
      // `src/__tests__/viteOptimizeDeps.test.ts` keeps this list complete.
      '@dnd-kit/core',
      '@dnd-kit/sortable',
      '@dnd-kit/utilities',
      '@tiptap/core',
      '@tiptap/extension-mention',
      '@tiptap/react',
      '@xterm/addon-fit',
      '@xterm/xterm',
      '@xyflow/react',
      'amazon-cognito-identity-js',
      'clsx',
      'cmdk',
      'react-router',
      'tailwind-merge',
      // ajv is CommonJS and reached only through ui-components' services
      // chunk; pre-bundling also gives it the CJS→ESM interop wrap.
      'ajv',
    ],
    exclude: [
      '@connorhoehn/ui-components',
      '@local-ivs/web-broadcast',
      // The optimizer sees the IMPORT name, not the alias target: ui-components'
      // video chunk says `import 'amazon-ivs-web-broadcast'`, the alias below
      // points that at @local-ivs, and excluding only the target left the
      // alias name to be discovered — and pre-bundled — mid-session (see the
      // reload note in `include`). The ESM copy is served as-is under both names.
      'amazon-ivs-web-broadcast',
      // ProseMirror must exist exactly ONCE at runtime, and pre-bundling is
      // what breaks that. realtime-modules' tiptap adapter is CommonJS, so the
      // optimizer inlines its entire require graph — prosemirror-view included
      // — into one chunk, while the app's own `@tiptap/pm/*` imports get their
      // own chunks. Two DecorationSet classes, two ReplaceStep classes.
      //
      // That is a crash, not untidiness. The app registers its own extensions
      // on the adapter's editor (suggestion mode), and a plugin's `decorations`
      // prop hands back a DecorationSet built by the app's copy.
      // prosemirror-view's `DecorationGroup.from` sorts members by
      // `instanceof DecorationSet`; a foreign-but-identical DecorationSet fails
      // that test, is assumed to be a DecorationGroup, and gets flattened
      // through its nonexistent `.members` — putting `undefined` in the member
      // list and throwing "Cannot read properties of undefined (reading
      // 'localsInner')" the moment a rich-text section editor mounts. The
      // suggestion machinery's `step instanceof ReplaceStep` checks would fail
      // the same silent way.
      //
      // These are peer dependencies with a single copy on disk and they ship
      // real ESM, so excluding them makes both sides import one module URL.
      // Keep @tiptap/core and @tiptap/react OUT of this list — excluding those
      // breaks the adapter's CJS interop and the whole app renders blank.
      '@tiptap/pm/model',
      '@tiptap/pm/state',
      '@tiptap/pm/transform',
      '@tiptap/pm/view',
      // The BARE prosemirror packages, and they are NOT redundant with the four
      // `@tiptap/pm/*` entries above. Those are thin re-exports, so excluding
      // them only covers imports WRITTEN that way. realtime-modules' tiptap
      // adapter is CommonJS and requires the bare packages, and it must stay in
      // `include` for its CJS interop — so the optimizer walked into them and
      // inlined a second copy of each into the adapter chunk, while
      // ui-components (excluded) loaded the raw dist. Both URLs present at once,
      // confirmed from performance.getEntriesByType('resource').
      //
      // The symptom was navigating between a canvas document and a sectioned one
      // in one SPA session: "Adding different instances of a keyed plugin
      // (plugin$56)". Always latent; it became REACHABLE when the canvas became
      // the default document shape, because the two editor stacks now meet on
      // ordinary navigation.
      //
      // THE WHOLE FAMILY, not just the package that happened to crash first.
      // Excluding `prosemirror-state` ALONE makes it a singleton and immediately
      // exposes the next duplicate: two copies of prosemirror-gapcursor both
      // calling Selection.jsonID('gapcursor') on the now-shared state module ->
      // "RangeError: Duplicate use of selection JSON ID gapcursor", and the app
      // renders BLANK. Every one of these keeps a registry (selection JSON ids,
      // plugin keys, node specs), so a half-deduped graph is worse than a fully
      // duplicated one. Dedupe all of them or none.
      //
      // Safe: each is `"type": "module"` with a real ESM export and npm has
      // exactly ONE physical copy of each on disk, so both sides resolve to the
      // same module URL. (Verified per package before adding them.)
      'prosemirror-state',
      'prosemirror-model',
      'prosemirror-transform',
      'prosemirror-view',
      'prosemirror-gapcursor',
      'prosemirror-dropcursor',
      'prosemirror-history',
      'prosemirror-keymap',
      'prosemirror-commands',
      'prosemirror-schema-list',
      'prosemirror-tables',
      'prosemirror-changeset',
      // Same argument, one package further out, and it bites HARDER because
      // the collision is on a plugin KEY rather than an instanceof check.
      //
      // ySyncPlugin is keyed. Pre-bundling inlines a second copy of it into
      // the adapter chunk, and ProseMirror's Configuration constructor refuses
      // two different instances sharing one key:
      //
      //   RangeError: Adding different instances of a keyed plugin (plugin$)
      //     at Editor.createView
      //
      // which takes down the whole document page, not just a feature. The
      // `alias` entries below pin the bare specifier and are NOT enough on
      // their own — an aliased import and a pre-bundled inlined copy are still
      // two modules.
      //
      // Safe to exclude for the same reason @tiptap/pm/* is: y-tiptap is
      // `type: module` with a real ESM export, so both sides land on one URL.
      // (Surfaced when realtime-modules' tiptap adapter began importing
      // y-tiptap for the canvas Y.Doc binding.)
      //
      // ONLY y-tiptap. `yjs` and `y-protocols` belong in `include` even though
      // they are also ESM, because realtime-modules' CJS client does a dynamic
      // `require('y-protocols/awareness')` from GatewayProvider — excluding
      // them turns that into "Dynamic require of y-protocols/awareness is not
      // supported" and the app renders blank. Being ESM is necessary for
      // exclusion here, not sufficient; nothing may be excluded if a CJS
      // consumer requires it at runtime.
      '@tiptap/y-tiptap',
    ],
  },
  resolve: {
    preserveSymlinks: true,
    dedupe: ['react', 'react-dom', 'yjs', 'y-protocols', 'lib0'],
    alias: {
      // Force a single copy of React even when consumed via symlinked file:
      // deps (realtime-modules, ui-components). Without this, the symlinked
      // dep's own node_modules/react gets loaded and React hooks crash with
      // "Cannot read properties of null (reading 'useRef')" because each
      // copy keeps its own internal dispatcher state.
      react: path.resolve(__dirname, 'node_modules/react'),
      'react-dom': path.resolve(__dirname, 'node_modules/react-dom'),
      // Peer deps of realtime-modules — when we resolve its src/ files via
      // alias above, Rollup walks imports from inside `.realtime-modules/src/`
      // where there's no node_modules. Pin every bare import the dep uses to
      // frontend/node_modules so resolution succeeds in production build.
      yjs: path.resolve(__dirname, 'node_modules/yjs'),
      'y-protocols': path.resolve(__dirname, 'node_modules/y-protocols'),
      lib0: path.resolve(__dirname, 'node_modules/lib0'),
      '@tiptap/react': path.resolve(__dirname, 'node_modules/@tiptap/react'),
      '@tiptap/core': path.resolve(__dirname, 'node_modules/@tiptap/core'),
      '@tiptap/starter-kit': path.resolve(__dirname, 'node_modules/@tiptap/starter-kit'),
      '@tiptap/extension-collaboration': path.resolve(__dirname, 'node_modules/@tiptap/extension-collaboration'),
      '@tiptap/extension-placeholder': path.resolve(__dirname, 'node_modules/@tiptap/extension-placeholder'),
      '@tiptap/extension-task-item': path.resolve(__dirname, 'node_modules/@tiptap/extension-task-item'),
      '@tiptap/extension-task-list': path.resolve(__dirname, 'node_modules/@tiptap/extension-task-list'),
      '@tiptap/y-tiptap': path.resolve(__dirname, 'node_modules/@tiptap/y-tiptap'),
      // Sibling deps (realtime-modules, ui-components) resolve via standard
      // node_modules from the github: pins in package.json. For tight inner-
      // loop work on a sibling, use `npm link` (see
      // docs/runbooks/local-dev-with-sibling.md). The rsync workflow + the
      // `../.realtime-modules/src/...` aliases that used to live here were
      // deleted 2026-05-28 because they silently mutated sibling repos'
      // tracked package.json/package-lock.json.
      //
      // Ensure collaboration-cursor's y-prosemirror imports resolve to the
      // same package that @tiptap/extension-collaboration uses internally.
      'y-prosemirror': '@tiptap/y-tiptap',
      '@schemas': path.resolve(__dirname, '../schemas'),
      // ui-components' video bundle has an unguarded `import 'amazon-ivs-web-broadcast'`
      // from its useHangoutEmbed code-path. We don't consume that hook (we use a
      // local @local-ivs adapted copy), but Rollup still resolves the symbol when
      // tree-shaking the shared video chunk. Alias to the shim so the import
      // resolves to API-compatible code.
      'amazon-ivs-web-broadcast': '@local-ivs/web-broadcast',
    },
  },
  build: {
    rollupOptions: {
      output: {
        manualChunks: {
          'vendor-react': ['react', 'react-dom', 'react-router'],
          'vendor-yjs': ['yjs'],
          'vendor-tiptap': ['@tiptap/core', '@tiptap/react', '@tiptap/starter-kit'],
        },
      },
    },
  },
  server: {
    port: 15174,
    strictPort: true,
    // Disable browser caching of dev assets — without this, Vite's `?v=HASH`
    // optimizeDeps URLs get aggressively cached by Chrome, and any time we
    // invalidate the deps cache (file: dep update, `rm .vite/deps`, etc.)
    // the browser keeps serving stale bodies for the same `?v=` hash and
    // throws "Outdated Optimize Dep" 504s on subsequent loads. `no-store`
    // ends that whole class of "Empty Cache and Hard Reload" pain. Dev-only
    // — production bundles are content-hashed and benefit from caching.
    headers: {
      'Cache-Control': 'no-store',
    },
    proxy: {
      // File bytes go to the GATEWAY, not platform-api.
      //
      // The gateway's file-upload service issues ROOT-RELATIVE upload and
      // download URLs (`/api/uploads/<id>`) on the documented assumption that
      // the browser's origin is the gateway's own — true in a deployment
      // where one host fronts both. In local dev it is not: the origin is
      // this dev server, and everything under `/api` was proxied to
      // platform-api, which has no such route. So every upload PUT 404'd and
      // every download 404'd after it, with the failure surfacing as
      // "Upload failed: HTTP 404" and no hint that the bytes went to the
      // wrong service entirely.
      //
      // Listed FIRST because Vite matches proxy keys in insertion order.
      '/api/uploads': {
        // Project-prefixed port — see Tiltfile HOST_PORT_GATEWAY, and
        // VITE_WS_URL in .env, which points at the same process.
        target: 'http://localhost:18080',
        changeOrigin: true,
      },
      '/api': {
        // Project-prefixed port — see Tiltfile HOST_PORT_PLATFORM_API.
        // Override with PLATFORM_API_PROXY_TARGET when running platform-api
        // host-side (`npm run dev` binds 3001) instead of under Tilt.
        target: process.env.PLATFORM_API_PROXY_TARGET ?? 'http://localhost:13001',
        changeOrigin: true,
      },
    },
  },
  test: {
    globals: true,
    environment: 'jsdom',
    setupFiles: ['./src/test-setup.ts'],
    // The suite's endpoints, fixed. Vitest also loads the developer's
    // `.env`/`.env.local`, so without these a module-level base URL
    // (`PLATFORM_API_URL`, the gateway's HTTP base, …) was `http://localhost:…`
    // in a set-up checkout and '' in a fresh clone or worktree — where the
    // hooks that no-op without a base (api health, active-call resume, the
    // presence snapshot, channel previews, the deck reads) never fetched and
    // their suites timed out. These override the files, so every checkout runs
    // the same suite. Nothing is listening on them: `fetch` is offline under
    // test (src/test-setup.ts) and each suite stubs what it expects.
    env: {
      VITE_PLATFORM_API_URL: 'http://platform-api.test',
      VITE_SOCIAL_API_URL: 'http://platform-api.test',
      VITE_WS_URL: 'ws://gateway.test',
      VITE_VIDEO_ENDPOINT: 'http://sfu.test',
    },
    // e2e/ and e2e-integration/ are Playwright, not Vitest — skip so `vitest run` doesn't choke.
    exclude: ['e2e/**', 'e2e-integration/**', 'node_modules/**', 'dist/**'],
    server: {
      deps: {
        // Force Vite to transform realtime-modules so its `require("react")`
        // calls get rewritten through our react alias above. Without inlining,
        // Vitest hands the symlinked CJS file straight to Node, which resolves
        // react via the nested node_modules and crashes hooks with two React
        // copies. ui-components is ESM and routes through Vite naturally.
        //
        // ui-components also inlined: its root barrel transitively pulls a
        // pipelineAudit chunk that does `import '@schemas/pipeline.schema.json'`,
        // an alias defined in resolve.alias above. Without inlining, Vitest
        // resolves the package via Node and the alias is invisible inside
        // node_modules; with inlining, the alias is honored.
        //
        // lvs-react inlined for the same react-dedupe reason: its
        // LVSHangoutSessionProvider + useLVSHangoutShared call React's
        // createContext/useContext. Without inlining, Vitest resolves
        // react via lvs-react's own nested node_modules (a stray React
        // 18.3.1 next to the file: pin) and hooks crash with
        // "Cannot read properties of null (reading 'useContext')" — two
        // React copies. Inlining routes its imports through the react alias.
        inline: ['@connorhoehn/realtime-modules', '@connorhoehn/ui-components', '@connorhoehn/lvs-react'],
      },
    },
  },
  });
});

// repin: ui-components 2.356.0 (ea32e60a) — touch to move Vite browserHash
