// Phase 51 / hub#71 — Link Block reader renderer (read-only viewer).
//
// Re-exports the library's own `LinkBlockReaderRenderer`
// (`@connorhoehn/ui-components`), which ships from the identical source
// path (src/renderers/link-block/LinkBlockReaderRenderer.tsx, see
// node_modules/@connorhoehn/ui-components/dist/index.d.ts) with the same
// `SectionRendererProps` contract, the same `metadata.links` shape and
// the same data-testid conventions (`link-block-reader-<id>`,
// `link-block-reader-empty-<id>` — see newSectionTypes.test.tsx) —
// restyled with Tailwind token classes instead of hex colors and inline
// styles. No local behaviour to preserve, so this is a straight
// re-export rather than a hand-rolled restyle.
export { LinkBlockReaderRenderer as default } from '@connorhoehn/ui-components';
