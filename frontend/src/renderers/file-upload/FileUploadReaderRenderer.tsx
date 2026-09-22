// Phase 51 / hub#71 — File Upload reader renderer (read-only viewer).
//
// Re-exports the library's own `FileUploadReaderRenderer`
// (`@connorhoehn/ui-components`), which ships from the identical source
// path (src/renderers/file-upload/FileUploadReaderRenderer.tsx, see
// node_modules/@connorhoehn/ui-components/dist/index.d.ts) with the same
// `SectionRendererProps` contract, the same `metadata` shape
// (fileName/fileDataUrl/fileSize) and the same data-testid conventions
// (`file-upload-reader-<id>`, `file-upload-reader-empty-<id>`,
// `file-upload-link-<id>` — see newSectionTypes.test.tsx) — restyled with
// Tailwind token classes instead of hex colors and inline styles. No
// local behaviour to preserve, so this is a straight re-export rather
// than a hand-rolled restyle.
export { FileUploadReaderRenderer as default } from '@connorhoehn/ui-components';
