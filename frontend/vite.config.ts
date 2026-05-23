import { defineConfig } from 'vitest/config'
import react from '@vitejs/plugin-react'
import path from 'path'

// https://vite.dev/config/
export default defineConfig({
  plugins: [react()],
  envPrefix: ['VITE_'],
  // file:-linked deps need explicit optimizeDeps.exclude so Vite doesn't
  // freeze a pre-bundled copy in node_modules/.vite/deps that ignores
  // on-disk source changes. ui-components also needed this to avoid a
  // second React copy crashing hooks.
  optimizeDeps: {
    exclude: [
      '@connorhoehn/ui-components',
      '@connorhoehn/realtime-modules',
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
      // realtime-modules ships CommonJS dist files (`require("react")`).
      // Resolving the package via dist confuses Vite's React dedup because
      // CJS requires bypass Vite's alias rewrite. Point both subpath exports
      // at the TypeScript source so Vite transforms them through the normal
      // ESM pipeline and react aliases above are honored.
      // More specific alias must come BEFORE the prefix-matched one;
      // vite's alias resolution is order-sensitive (first match wins).
      '@connorhoehn/realtime-modules/client/video': path.resolve(
        __dirname,
        '../.realtime-modules/src/client/video/index.ts',
      ),
      '@connorhoehn/realtime-modules/client/hangout-rooms': path.resolve(
        __dirname,
        '../.realtime-modules/src/client/hangout-rooms/index.ts',
      ),
      // ui-components subpath: the installed node_modules dist is pinned
      // to an older version; alias to the live rsynced source so the
      // new HangoutRoomsSection composite resolves without a full
      // build+publish cycle.
      '@connorhoehn/ui-components/integrations/realtime-modules': path.resolve(
        __dirname,
        '../.ui-components/src/integrations/realtime-modules/index.ts',
      ),
      '@connorhoehn/realtime-modules/client': path.resolve(
        __dirname,
        '../.realtime-modules/src/client/index.ts',
      ),
      '@connorhoehn/realtime-modules/adapters/tiptap': path.resolve(
        __dirname,
        '../.realtime-modules/src/adapters/tiptap/index.ts',
      ),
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
        inline: ['@connorhoehn/realtime-modules'],
      },
    },
  },
})
