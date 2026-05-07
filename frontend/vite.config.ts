import { defineConfig } from 'vitest/config'
import react from '@vitejs/plugin-react'
import path from 'path'

// https://vite.dev/config/
export default defineConfig({
  plugins: [react()],
  envPrefix: ['VITE_'],
  resolve: {
    preserveSymlinks: true,
    alias: {
      // Ensure collaboration-cursor's y-prosemirror imports resolve to the
      // same package that @tiptap/extension-collaboration uses internally.
      'y-prosemirror': '@tiptap/y-tiptap',
      '@schemas': path.resolve(__dirname, '../schemas'),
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
