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
    exclude: ['@connorhoehn/ui-components', '@local-ivs/web-broadcast'],
  },
  resolve: {
    preserveSymlinks: true,
    dedupe: ['react', 'react-dom'],
    alias: {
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
  },
})
