// The document's automations, from platform-api. See the API's
// documents/documentAutomations.ts for what one is.
import { useCallback, useEffect, useState } from 'react';
import { PLATFORM_API_URL } from '../../../utils/platformApi';

export interface DocumentAutomation {
  id: string;
  documentId: string;
  instruction: string;
  cron: string;
  createdAt: string;
  createdBy: string;
  createdByName: string;
  nextRunAt: string | null;
}

export interface UseDocumentAutomations {
  automations: DocumentAutomation[];
  loading: boolean;
  error: string | null;
  refresh: () => Promise<void>;
  create: (input: { instruction: string; cron: string }) => Promise<DocumentAutomation | null>;
  remove: (id: string) => Promise<boolean>;
  runNow: (id: string) => Promise<string | null>;
}

export function useDocumentAutomations(documentId: string, idToken: string | null, requestedByName?: string): UseDocumentAutomations {
  const [automations, setAutomations] = useState<DocumentAutomation[]>([]);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const base = `${PLATFORM_API_URL}/api/documents/${encodeURIComponent(documentId)}/automations`;
  const headers = useCallback((): HeadersInit => ({
    'Content-Type': 'application/json',
    ...(idToken ? { Authorization: `Bearer ${idToken}` } : {}),
  }), [idToken]);

  const refresh = useCallback(async () => {
    setLoading(true);
    try {
      const res = await fetch(base, { headers: headers() });
      if (!res.ok) throw new Error(`Couldn’t load automations (${res.status})`);
      const body = (await res.json()) as { automations?: DocumentAutomation[] };
      setAutomations(body.automations ?? []);
      setError(null);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setLoading(false);
    }
  }, [base, headers]);

  useEffect(() => { void refresh(); }, [refresh]);

  const create = useCallback(async (input: { instruction: string; cron: string }) => {
    setError(null);
    try {
      const res = await fetch(base, { method: 'POST', headers: headers(), body: JSON.stringify({ ...input, ...(requestedByName ? { requestedByName } : {}) }) });
      const body = (await res.json().catch(() => ({}))) as { automation?: DocumentAutomation; error?: string };
      if (!res.ok || !body.automation) throw new Error(body.error ?? `Couldn’t add the automation (${res.status})`);
      setAutomations((prev) => [...prev, body.automation!]);
      return body.automation;
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
      return null;
    }
  }, [base, headers, requestedByName]);

  const remove = useCallback(async (id: string) => {
    setError(null);
    try {
      const res = await fetch(`${base}/${encodeURIComponent(id)}`, { method: 'DELETE', headers: headers() });
      if (!res.ok && res.status !== 404) throw new Error(`Couldn’t remove the automation (${res.status})`);
      setAutomations((prev) => prev.filter((a) => a.id !== id));
      return true;
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
      return false;
    }
  }, [base, headers]);

  const runNow = useCallback(async (id: string) => {
    setError(null);
    try {
      const res = await fetch(`${base}/${encodeURIComponent(id)}/run`, { method: 'POST', headers: headers() });
      const body = (await res.json().catch(() => ({}))) as { runId?: string; error?: string };
      if (!res.ok || !body.runId) throw new Error(body.error ?? `Couldn’t start a run (${res.status})`);
      return body.runId;
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
      return null;
    }
  }, [base, headers]);

  return { automations, loading, error, refresh, create, remove, runNow };
}
