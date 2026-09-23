// frontend/src/components/pipelines/stepOutputs/downloadRevisionFile.ts
//
// Saves one presentation revision's .pptx. The file route sits behind a bearer,
// so a plain `<a href download>` would answer 401 — the bytes are fetched with
// the token and handed to the browser as an object URL. Shared by the run cards
// that offer "Download .pptx" (a `deck` step, a `deck-revise` write step).
//
// Resolves true when the browser was handed a file, false otherwise. A failure
// is not thrown: the button stays, and nothing is claimed to have downloaded.

import { PLATFORM_API_URL } from '../../../utils/platformApi';

export async function downloadRevisionFile(
  documentId: string,
  revisionId: string,
  title: string,
  idToken: string,
): Promise<boolean> {
  try {
    const res = await fetch(
      `${PLATFORM_API_URL}/api/documents/${encodeURIComponent(documentId)}/revisions/${encodeURIComponent(revisionId)}/file`,
      { headers: { authorization: `Bearer ${idToken}` } },
    );
    if (!res.ok) return false;
    const blob = await res.blob();
    const url = URL.createObjectURL(blob);
    const link = document.createElement('a');
    link.href = url;
    link.download = `${title.replace(/[^\w.-]+/g, '-')}-${revisionId}.pptx`;
    link.rel = 'noopener';
    document.body.appendChild(link);
    link.click();
    link.remove();
    window.setTimeout(() => URL.revokeObjectURL(url), 0);
    return true;
  } catch {
    return false;
  }
}
