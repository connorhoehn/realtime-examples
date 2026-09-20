// Gateway identity is application wiring; authenticated rendering lives in the shared node view.
import { useCallback, type ReactNode } from 'react';
import Image from '@tiptap/extension-image';
import { useGateway } from '@connorhoehn/realtime-modules/client';
import { DocumentImageProvider, createAuthenticatedDocumentImage } from '@connorhoehn/ui-components/doc-editor';
export const AuthedImage = createAuthenticatedDocumentImage(Image);
export default AuthedImage;
export function GatewayDocumentImages({ children }: { children: ReactNode }) {
  const { authToken } = useGateway();
  const loadImage = useCallback(async (src: string, signal: AbortSignal) => {
    if (!authToken) throw new Error('Sign in to load this image');
    const response = await fetch(src, { signal, headers: { Authorization: `Bearer ${authToken}` } });
    if (!response.ok) throw new Error(`HTTP ${response.status}`);
    return response.blob();
  }, [authToken]);
  return <DocumentImageProvider loadImage={loadImage}>{children}</DocumentImageProvider>;
}
