// @connorhoehn/realtime-modules — entry point.
//
// Feature triples (UI + backend + manifest) are exposed as subpath
// imports, e.g.:
//   import { ChatManifest } from '@connorhoehn/realtime-modules/chat';
//   import { CRDTService } from '@connorhoehn/realtime-modules/server';
//
// The top-level entry re-exports the FeatureManifest contract, the
// agent-streaming surface, the editor-agnostic CRDT client surface, and
// (for convenience) the backend CRDT server module. Bundlers that care
// about tree-shaking should still import from the dedicated subpaths.

export type { FeatureManifest } from './feature-manifest/types';

// Re-export the agent-streaming subpath at the top level so consumers
// that already import from the package root don't have to thread a
// subpath through their bundler config.
export * from './agent-streaming';

// Re-export the editor-agnostic CRDT client surface (also importable via
// the `./client` subpath — see package.json `exports`). Tiptap-coupled
// bits stay behind the separate `./adapters/tiptap` subpath so consumers
// using Monaco / CodeMirror / contentEditable don't pull in Tiptap or
// ProseMirror.
export * from './client';

// Re-export the backend CRDT server module (also importable via the
// `./server` subpath). Lifted from gateway in CRDT Cut 1.
export * from './server';
