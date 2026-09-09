// frontend/src/hooks/useDocumentTransform.ts
//
// "Make this a Bug Report." The document system's premise is that a type is a
// SHAPE a light model can move content between, not a schema authored field by
// field — this is that premise as one call. The page's markdown goes to
// platform-api with the target type's fields; markdown in the target's shape
// comes back and is parsed into the canvas model a new page opens with. The
// source document is never touched.

import { useCallback, useState } from 'react';
import { parseDocument, type DocModel } from 'distributed-core/applications/document';
import { PLATFORM_API_URL } from '../utils/platformApi';
import type { DocumentType } from '../types/documentType';

export interface TransformInput {
  markdown: string;
  sourceType?: string;
  target: DocumentType;
}

export interface TransformRunReceipt { runId: string; pipelineId: string; documentId: string; sourceDocumentId: string; agent: { userId: string; displayName: string } }

export interface UseDocumentTransform {
  /** Legacy: markdown in, markdown out, applied client-side. */
  transform: (input: TransformInput) => Promise<DocModel>;
  /**
   * The pipeline: read `sourceDocumentId`, plan the target under the type's
   * fields, write `documentId` as a collaborator. Resolves once the run is
   * started; the page fills in live.
   */
  transformRun: (input: { documentId: string; sourceDocumentId: string; target: DocumentType; requestedByName?: string }) => Promise<TransformRunReceipt>;
  /** True from the request until the parsed model is back. */
  busy: boolean;
  error: string | null;
}

export function useDocumentTransform(idToken: string | null): UseDocumentTransform {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const transform = useCallback(async (input: TransformInput): Promise<DocModel> => {
    if (!idToken) throw new Error('Not signed in.');
    setBusy(true);
    setError(null);
    try {
      const res = await fetch(`${PLATFORM_API_URL}/api/documents/transform`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${idToken}` },
        body: JSON.stringify({
          markdown: input.markdown,
          ...(input.sourceType ? { sourceType: input.sourceType } : {}),
          target: {
            name: input.target.name,
            fields: input.target.fields.map((f) => ({ name: f.name, sectionType: f.sectionType })),
          },
        }),
      });
      if (!res.ok) {
        const body = (await res.json().catch(() => ({}))) as { error?: string; message?: string };
        throw new Error(body.error || body.message || `Transform failed (${res.status})`);
      }
      const { markdown } = (await res.json()) as { markdown: string };
      // The chassis parser: macro fences come back as macro blocks, so every
      // citizen the source had is a live block on the new page.
      return parseDocument(markdown);
    } catch (err) {
      const message = err instanceof Error ? err.message : 'Transform failed';
      setError(message);
      throw err;
    } finally {
      setBusy(false);
    }
  }, [idToken]);

  const transformRun = useCallback(async (input: { documentId: string; sourceDocumentId: string; target: DocumentType; requestedByName?: string }): Promise<TransformRunReceipt> => {
    if (!idToken) throw new Error('Not signed in.');
    const res = await fetch(`${PLATFORM_API_URL}/api/documents/${encodeURIComponent(input.documentId)}/transform-run`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${idToken}` },
      body: JSON.stringify({
        sourceDocumentId: input.sourceDocumentId,
        requestedByName: input.requestedByName,
        target: { id: input.target.id, name: input.target.name, icon: input.target.icon, fields: input.target.fields.map((f) => ({ name: f.name, sectionType: f.sectionType })) },
      }),
    });
    if (!res.ok) {
      const body = (await res.json().catch(() => ({}))) as { error?: string; message?: string };
      throw new Error(body.error || body.message || `Transform failed (${res.status})`);
    }
    return (await res.json()) as TransformRunReceipt;
  }, [idToken]);

  return { transform, transformRun, busy, error };
}

export default useDocumentTransform;
