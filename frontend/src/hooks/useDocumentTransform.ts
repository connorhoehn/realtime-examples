// frontend/src/hooks/useDocumentTransform.ts
//
// "Make this a Bug Report." The document system's premise is that a type is a
// SHAPE a light model can move content between, not a schema authored field by
// field — this is that premise as one call. The page's markdown goes to
// platform-api with the target type's fields; markdown in the target's shape
// comes back and is parsed into the canvas model a new page opens with. The
// source document is never touched.

import { useCallback } from 'react';
import { PLATFORM_API_URL } from '../utils/platformApi';
import type { DocumentType } from '../types/documentType';

export interface TransformInput {
  markdown: string;
  sourceType?: string;
  target: DocumentType;
}

export interface TransformRunReceipt { runId: string; pipelineId: string; documentId: string; sourceDocumentId: string; agent: { userId: string; displayName: string } }

export interface UseDocumentTransform {
  /**
   * The pipeline: read `sourceDocumentId`, plan the target under the type's
   * fields, write `documentId` as a collaborator. Resolves once the run is
   * started; the page fills in live.
   */
  transformRun: (input: { documentId: string; sourceDocumentId: string; target: DocumentType; requestedByName?: string }) => Promise<TransformRunReceipt>;
  /** True from the request until the parsed model is back. */
}

export function useDocumentTransform(idToken: string | null): UseDocumentTransform {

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

  return { transformRun };
}

export default useDocumentTransform;
