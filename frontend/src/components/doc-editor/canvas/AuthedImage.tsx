// frontend/src/components/doc-editor/canvas/AuthedImage.tsx
//
// The image node, fetched with the reader's credentials.
//
// A document stores a picture as a URL — `/api/uploads/<id>` on the gateway —
// and the gateway will only serve it to the uploader or a member of the
// channel it was uploaded to. That is the right rule, and it makes a plain
// `<img src>` useless: the browser issues that request with no Authorization
// header of any kind, so every picture in every document came back 403 and
// rendered as a broken-image glyph. The upload had worked perfectly; only the
// reading end was anonymous.
//
// So the node view fetches the bytes itself, with the same bearer the socket
// authenticated with, and points the element at the resulting object URL.
//
// ## Why not put a token in the src
//
// Because the src is stored IN THE DOCUMENT. A token in it would be written
// into the Y.Doc, replicated to every collaborator, kept in the update history
// forever, and expired within the hour — a credential leak and a broken image,
// from one shortcut. The stored src stays clean; the credential lives only in
// this request.

import { useEffect, useState } from 'react';
import Image from '@tiptap/extension-image';
import { NodeViewWrapper, ReactNodeViewRenderer } from '@tiptap/react';
import type { NodeViewProps } from '@tiptap/react';
import { useGateway } from '@connorhoehn/realtime-modules/client';

/** Same-origin gateway uploads are the only srcs that need a credential. */
function needsAuth(src: string): boolean {
  return src.startsWith('/api/uploads/');
}

function AuthedImageView({ node, selected }: NodeViewProps) {
  const src = (node.attrs['src'] as string | null) ?? '';
  const alt = (node.attrs['alt'] as string | null) ?? '';
  const title = (node.attrs['title'] as string | null) ?? '';
  const { authToken } = useGateway();
  const [resolved, setResolved] = useState<string | null>(null);
  const [failed, setFailed] = useState(false);

  useEffect(() => {
    if (!src || !needsAuth(src)) {
      setResolved(src || null);
      setFailed(false);
      return;
    }
    let cancelled = false;
    let objectUrl: string | null = null;
    setFailed(false);
    setResolved(null);

    void (async () => {
      try {
        const res = await fetch(src, {
          headers: authToken ? { Authorization: `Bearer ${authToken}` } : {},
        });
        if (!res.ok) throw new Error(`HTTP ${res.status}`);
        const blob = await res.blob();
        if (cancelled) return;
        objectUrl = URL.createObjectURL(blob);
        setResolved(objectUrl);
      } catch {
        if (!cancelled) setFailed(true);
      }
    })();

    return () => {
      cancelled = true;
      // Revoked on unmount, not on every render: the element is still showing
      // this URL until React swaps it, and revoking early blanks the picture.
      if (objectUrl) URL.revokeObjectURL(objectUrl);
    };
  }, [src, authToken]);

  return (
    <NodeViewWrapper
      as="div"
      data-testid="canvas-document-image"
      data-image-state={failed ? 'failed' : resolved ? 'ready' : 'loading'}
    >
      {resolved && !failed ? (
        <img
          src={resolved}
          alt={alt}
          {...(title ? { title } : {})}
          // ProseMirror's own selection class, so the shared paper stylesheet
          // paints a selected picture the same way whichever node view drew it.
          className={selected ? 'ProseMirror-selectednode' : undefined}
          draggable={false}
        />
      ) : (
        // Honest about which of the two states it is in. A failure that looks
        // like a slow load is a picture the reader waits for forever.
        <span
          className={
            failed
              ? 'text-sm italic text-danger-fg'
              : 'text-sm italic text-text-tertiary'
          }
          data-testid="canvas-document-image-fallback"
        >
          {failed ? `Could not load ${alt || 'image'}` : 'Loading image…'}
        </span>
      )}
    </NodeViewWrapper>
  );
}

/**
 * The `image` node with the authenticated view attached.
 *
 * `allowBase64: false` is not a nicety — the body is a Y.Doc replicated to
 * every participant and kept in the update history forever, so a pasted data
 * URI is a multi-megabyte permanent broadcast. Every image that reaches this
 * schema has already been uploaded and carries a URL.
 *
 * Block, not inline: a figure in a document sits between paragraphs.
 */
export const AuthedImage = Image.configure({ inline: false, allowBase64: false }).extend({
  addNodeView() {
    return ReactNodeViewRenderer(AuthedImageView);
  },
});

export default AuthedImage;
