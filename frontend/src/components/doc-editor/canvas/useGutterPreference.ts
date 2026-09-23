// The page's comment margin, remembered per browser. The library owns the
// rule (ui-components 2.386.10 `useCommentMarginPreference`): closed until the
// reader opens it — the Folders mockup shows "Comments 3" with no margin — and
// an explicit stored choice always wins. Same storage key as before, so a
// reader who had turned it on or off keeps that.
import { useCommentMarginPreference, type CommentMarginPreference } from '@connorhoehn/ui-components/doc-editor';

export type GutterPreference = CommentMarginPreference;

export function useGutterPreference(): GutterPreference {
  return useCommentMarginPreference();
}
