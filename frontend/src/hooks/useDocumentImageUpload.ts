// Bind the shared completion-safe upload hook to this application's gateway.
import { useFileUpload } from '@connorhoehn/realtime-modules/client';
import { useDocumentImageUpload as useSharedDocumentImageUpload } from '@connorhoehn/ui-components/integrations/realtime-modules';
export { MAX_IMAGE_BYTES, MAX_ATTACHMENT_BYTES, acceptsDocumentImage as acceptsImage } from '@connorhoehn/ui-components/integrations/realtime-modules';
export type { DocumentImageUpload, UploadedDocumentFile as UploadedFile } from '@connorhoehn/ui-components/integrations/realtime-modules';
export function useDocumentImageUpload(documentId: string | null | undefined, displayName: string) {
  return useSharedDocumentImageUpload(documentId, displayName, useFileUpload);
}
export default useDocumentImageUpload;
