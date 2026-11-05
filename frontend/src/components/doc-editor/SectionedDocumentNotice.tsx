// frontend/src/components/doc-editor/SectionedDocumentNotice.tsx
//
// The deprecation notice a legacy SECTIONED document opens with.
//
// The sectioned editor (section cards, per-section toolbars, Action Items
// panes) is deprecated in favour of the page. Nothing new is created in that
// shape any more, but existing documents still open and still edit — this
// notice is what tells the reader the format is on its way out and gives them
// the one control that moves the document forward.
//
// It does not own the conversion. `CanvasDocumentPane` does (it runs
// `migrateLegacyDocument` over the real sections and arms the page first), and
// portals its "Convert to page" button into whatever element it is handed as
// `convertSlot`. This component exposes such an element through `onSlot`, so
// the page can hand it over and the button renders INSIDE the notice — one
// control, the existing action, no second code path.
//
// See docs/design/documents-editor-handoff/DEPRECATION-sectioned-documents.md.

import { Banner } from '@connorhoehn/ui-components/shared';

export const SECTIONED_DEPRECATION_MESSAGE =
  'This document format is deprecated. Convert to page to keep editing.';

export interface SectionedDocumentNoticeProps {
  /**
   * Receives the element the Convert to page button should be portalled into.
   * Omit it (a reader, a finalized document) and the notice carries no action,
   * and says who can convert instead.
   */
  onSlot?: (el: HTMLElement | null) => void;
}

export default function SectionedDocumentNotice({ onSlot }: SectionedDocumentNoticeProps) {
  return (
    <Banner
      variant="warning"
      data-testid="sectioned-deprecation-notice"
      className="mb-3"
      action={onSlot ? <span ref={onSlot} data-testid="sectioned-deprecation-convert-slot" /> : undefined}
    >
      {onSlot
        ? SECTIONED_DEPRECATION_MESSAGE
        : 'This document format is deprecated. Someone who can edit it can convert it to a page.'}
    </Banner>
  );
}
