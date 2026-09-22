// Phase 51 / hub#71 — Diagram reader renderer (read-only viewer).
//
// Re-exports the library's own `DiagramReaderRenderer`
// (`@connorhoehn/ui-components`), which ships from the identical source
// path (src/renderers/diagram/DiagramReaderRenderer.tsx, see
// node_modules/@connorhoehn/ui-components/dist/index.d.ts) with the same
// `SectionRendererProps` contract, the same `metadata`
// (imageDataUrl/alt) shape and the same data-testid conventions
// (`diagram-reader-<id>`, `diagram-reader-empty-<id>` — see
// newSectionTypes.test.tsx) — restyled with Tailwind token classes
// instead of hex colors and inline styles. No local behaviour to
// preserve, so this is a straight re-export rather than a hand-rolled
// restyle.
export { DiagramReaderRenderer as default } from '@connorhoehn/ui-components';
