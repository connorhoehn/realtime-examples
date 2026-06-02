import { defineConfig } from 'vitest/config'
import { loadEnv } from 'vite'
import react from '@vitejs/plugin-react'
import path from 'path'

// VITE_VIDEO_PROVIDER selects the underlying SDK behind the
// `@connorhoehn/realtime-modules/client/video` import path.
//   - unset (default) → @connorhoehn/lvs-react (drop-in API-compat shipped
//     with SessionMember[] / lvs-client v0.2.0). Production consumers
//     (HangoutOverlay b972d05, VideoCallPanel 91b646d, HangoutDemoPage
//     00ce27e) have already migrated to import from `@connorhoehn/lvs-react`
//     directly, so the alias mostly serves any future consumer that
//     keeps the legacy specifier.
//   - `realtime-modules` → opt-back-in to the pre-Wave-3 SDK. Kept for
//     one validation cycle in case a lvs-react regression surfaces.
//
// The other consumers (4 HangoutOverlay test mocks @ 2d6fe85; 29 e2e
// specs @ cfccc21) have also been brought across.

// https://vite.dev/config/
export default defineConfig(({ mode }) => {
  const env = loadEnv(mode, process.cwd(), '');
  // Default flipped to lvs-react 2026-06-02 after the consumer migration
  // wave (b972d05 + 91b646d + 00ce27e + 2d6fe85 + cfccc21). Only opt
  // back into realtime-modules with an explicit env override.
  const videoProvider = env.VITE_VIDEO_PROVIDER === 'realtime-modules' ? 'realtime-modules' : 'lvs-react';
  const useLvsReact = videoProvider === 'lvs-react';

  return ({
  plugins: [react()],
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
      '@connorhoehn/realtime-modules',
      '@connorhoehn/realtime-modules/client',
      '@connorhoehn/realtime-modules/client/ws',
      // Only pre-bundle the realtime-modules video bundle when it's the
      // active provider. Under VITE_VIDEO_PROVIDER=lvs-react the
      // `@connorhoehn/realtime-modules/client/video` specifier is aliased
      // to @connorhoehn/lvs-react below; pre-bundling the RM video chunk
      // we'll never load wastes startup time + can pin a stale optimizer
      // entry that the alias rewrite then doesn't shadow cleanly.
      ...(useLvsReact ? [] : ['@connorhoehn/realtime-modules/client/video']),
      '@connorhoehn/realtime-modules/client/hangout-rooms',
      '@connorhoehn/realtime-modules/adapters/tiptap',
      ...(useLvsReact ? ['@connorhoehn/lvs-react', '@connorhoehn/lvs-client'] : []),
    ],
    exclude: [
      '@connorhoehn/ui-components',
      '@local-ivs/web-broadcast',
    ],
  },
  resolve: {
    preserveSymlinks: true,
    dedupe: ['react', 'react-dom'],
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
      // VITE_VIDEO_PROVIDER=lvs-react — alias the realtime-modules video
      // subpath to @connorhoehn/lvs-react (drop-in API compat asserted in
      // lvs-react's test/compat.test.ts). Application code keeps importing
      // from `@connorhoehn/realtime-modules/client/video`; the new SDK
      // serves those symbols transparently. Per LVS handoff 2026-06-02.
      ...(useLvsReact
        ? {
            '@connorhoehn/realtime-modules/client/video': '@connorhoehn/lvs-react',
          }
        : {}),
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
      '/api': {
        // Project-prefixed port — see Tiltfile HOST_PORT_PLATFORM_API.
        target: 'http://localhost:13001',
        changeOrigin: true,
      },
    },
  },
  test: {
    globals: true,
    environment: 'jsdom',
    setupFiles: ['./src/test-setup.ts'],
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
        inline: ['@connorhoehn/realtime-modules', '@connorhoehn/ui-components'],
      },
    },
  },
  });
});
