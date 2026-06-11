// frontend/src/components/pipelines/persistence/pipelineStorageRemote.ts
//
// DynamoDB-backed pipeline storage via platform-api REST endpoints.
// Primary source of truth — localStorage is used only as a write-through
// cache for instant page loads (stale-while-revalidate pattern).
//
// Backend contract:
//   platform-api/src/routes/pipelineDefinitions.ts
//   mounted at `/api/pipelines/defs`
//
// With SKIP_AUTH=true the backend sets req.user = { sub: 'dev-user' }
// automatically — no Authorization header needed for local dev.

import type { PipelineDefinition } from '../../../types/pipeline';
import {
  cachePipelineLocally,
  deletePipeline as deletePipelineLocal,
  listPipelines as listPipelinesLocal,
  loadPipeline as loadPipelineLocal,
  type PipelineIndexEntry,
} from './pipelineStorage';

// ---------------------------------------------------------------------------
// Base URL
// ---------------------------------------------------------------------------

function defsUrl(path = ''): string {
  const base = (import.meta.env as Record<string, string>).VITE_PLATFORM_API_URL ?? '';
  return `${base}/api/pipelines/defs${path}`;
}

const JSON_HEADERS = { 'Content-Type': 'application/json' };

// ---------------------------------------------------------------------------
// Core API calls (no auth token needed with SKIP_AUTH=true)
// ---------------------------------------------------------------------------

export async function listPipelinesRemote(): Promise<PipelineIndexEntry[]> {
  const res = await fetch(defsUrl('/'), { credentials: 'include' });
  if (!res.ok) throw new Error(`listPipelinesRemote failed (${res.status})`);
  const body = (await res.json()) as { pipelines: PipelineDefinition[] };
  return (body.pipelines ?? []).map((def): PipelineIndexEntry => ({
    id: def.id,
    name: def.name,
    status: def.status,
    updatedAt: def.updatedAt,
    ...(def.icon ? { icon: def.icon } : {}),
    ...(def.tags && def.tags.length > 0 ? { tags: [...def.tags] } : {}),
  }));
}

export async function loadPipelineRemote(id: string): Promise<PipelineDefinition | null> {
  const res = await fetch(defsUrl(`/${encodeURIComponent(id)}`), {
    credentials: 'include',
  });
  if (res.status === 404) return null;
  if (!res.ok) throw new Error(`loadPipelineRemote failed (${res.status})`);
  return (await res.json()) as PipelineDefinition;
}

export async function savePipelineRemote(def: PipelineDefinition): Promise<PipelineDefinition> {
  const res = await fetch(defsUrl(`/${encodeURIComponent(def.id)}`), {
    method: 'PUT',
    headers: JSON_HEADERS,
    credentials: 'include',
    body: JSON.stringify(def),
  });
  if (!res.ok) throw new Error(`savePipelineRemote failed (${res.status})`);
  return (await res.json()) as PipelineDefinition;
}

export async function deletePipelineRemote(id: string): Promise<void> {
  const res = await fetch(defsUrl(`/${encodeURIComponent(id)}`), {
    method: 'DELETE',
    credentials: 'include',
  });
  if (!res.ok && res.status !== 404) {
    throw new Error(`deletePipelineRemote failed (${res.status})`);
  }
}

export async function publishPipelineRemote(id: string): Promise<PipelineDefinition | null> {
  const res = await fetch(defsUrl(`/${encodeURIComponent(id)}/publish`), {
    method: 'POST',
    credentials: 'include',
  });
  if (res.status === 404) return null;
  if (!res.ok) throw new Error(`publishPipelineRemote failed (${res.status})`);
  return (await res.json()) as PipelineDefinition;
}

// ---------------------------------------------------------------------------
// Public API — remote-first with localStorage fallback
//
// These are the functions the UI should call. They write through to
// localStorage for instant reads on next page load, but the API is the
// source of truth.
// ---------------------------------------------------------------------------

function isNetworkError(err: unknown): boolean {
  const msg = (err as Error).message || String(err);
  return (
    msg.includes('NetworkError') ||
    msg.includes('Failed to fetch') ||
    msg.includes('network') ||
    msg.includes('ECONNREFUSED') ||
    msg.includes('500') ||
    msg.includes('502') ||
    msg.includes('503') ||
    msg.includes('504')
  );
}

export async function listPipelines(): Promise<PipelineIndexEntry[]> {
  try {
    return await listPipelinesRemote();
  } catch (err) {
    if (isNetworkError(err)) return listPipelinesLocal();
    throw err;
  }
}

export async function loadPipeline(id: string): Promise<PipelineDefinition | null> {
  try {
    const remote = await loadPipelineRemote(id);
    if (remote) {
      // Cache the server's version locally (without bumping version again).
      cachePipelineLocally(remote);
    }
    return remote ?? loadPipelineLocal(id);
  } catch (err) {
    if (isNetworkError(err)) return loadPipelineLocal(id);
    throw err;
  }
}

export async function savePipeline(def: PipelineDefinition): Promise<PipelineDefinition> {
  // Bump version + timestamp without mutating the caller's object — React
  // state objects must not be mutated in place (pipelineStorage.savePipeline
  // mutates its argument; we avoid that here by working on a copy).
  const toSave: PipelineDefinition = {
    ...def,
    version: (def.version ?? 0) + 1,
    updatedAt: new Date().toISOString(),
  };
  // Write to the local cache first (fast-path for the next page load).
  // Use cachePipelineLocally so the version isn't incremented a second time
  // (pipelineStorage.savePipeline also bumps version — calling it here
  // would result in a double-increment in every editor save cycle).
  cachePipelineLocally(toSave);
  try {
    return await savePipelineRemote(toSave);
  } catch (err) {
    if (isNetworkError(err)) return toSave;
    throw err;
  }
}

export async function deletePipeline(id: string): Promise<void> {
  deletePipelineLocal(id);
  try {
    await deletePipelineRemote(id);
  } catch (err) {
    if (isNetworkError(err)) return;
    throw err;
  }
}

export async function publishPipeline(id: string): Promise<PipelineDefinition | null> {
  try {
    const published = await publishPipelineRemote(id);
    if (published) {
      // Cache the server's published version without bumping version.
      cachePipelineLocally(published);
    }
    return published;
  } catch (err) {
    if (isNetworkError(err)) return null;
    throw err;
  }
}

/**
 * Persist a fully-formed pipeline definition produced by client-side logic
 * (e.g. freezeRunIntoDefinition). Unlike `savePipeline`, this does NOT bump
 * the version — the caller owns the version field. Extra opaque fields on
 * `def` (e.g. `frozenFromRunId`) survive because the remote uses a PUT that
 * stores the raw body; they are filtered to PipelineDefinition in the local
 * cache write.
 */
export async function saveFrozenPipeline(
  def: PipelineDefinition & Record<string, unknown>,
): Promise<PipelineDefinition> {
  // The caller (freezeRunIntoDefinition) owns the version field — write to
  // the local cache without bumping it again.
  cachePipelineLocally(def);
  try {
    return await savePipelineRemote(def);
  } catch (err) {
    if (isNetworkError(err)) return def;
    throw err;
  }
}

export async function createPipeline(
  partial: Partial<PipelineDefinition> & { name: string; createdBy: string },
): Promise<PipelineDefinition> {
  const now = new Date().toISOString();
  const triggerNode = {
    id: crypto.randomUUID(),
    type: 'trigger' as const,
    position: { x: 40, y: 120 },
    data: { type: 'trigger' as const, triggerType: 'manual' as const },
  };

  const def: PipelineDefinition = {
    id: partial.id ?? crypto.randomUUID(),
    name: partial.name,
    description: partial.description,
    tags: partial.tags ?? [],
    icon: partial.icon ?? '🔀',
    version: 1,
    status: 'draft',
    publishedVersion: partial.publishedVersion,
    triggerBinding: partial.triggerBinding,
    nodes: partial.nodes ?? [triggerNode],
    edges: partial.edges ?? [],
    createdAt: partial.createdAt ?? now,
    updatedAt: now,
    createdBy: partial.createdBy,
  };

  cachePipelineLocally(def);
  try {
    await savePipelineRemote(def);
  } catch (err) {
    if (!isNetworkError(err)) throw err;
  }
  return def;
}
