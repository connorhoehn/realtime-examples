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
// Every call carries the signed-in user's bearer (`platformAuthHeaders`).
// Without it platform-api's SKIP_AUTH fallback runs the request as
// `dev-user`, which owns none of the user's pipelines (404 in the editor) and
// takes the attribution of every save.

import { normaliseDefinition, normaliseDefinitions } from './normaliseDefinition';
import type { PipelineCatalogListEntry, PipelineDefinition, ValidationIssue } from '../../../types/pipeline';
import {
  cachePipelineLocally,
  deletePipeline as deletePipelineLocal,
  listPipelines as listPipelinesLocal,
  loadPipeline as loadPipelineLocal,
  type PipelineIndexEntry,
} from './pipelineStorage';
import { validatePipeline } from '../validation/validatePipeline';
import {
  RateLimitedError,
  checkResponseForRateLimit,
  throwIfRateLimited,
} from '../../../api/rateLimitGate';
import { platformAuthHeaders } from '../../../api/platformAuth';

// ---------------------------------------------------------------------------
// Base URL
// ---------------------------------------------------------------------------

function defsUrl(path = ''): string {
  const base = (import.meta.env as Record<string, string>).VITE_PLATFORM_API_URL ?? '';
  return `${base}/api/pipelines/defs${path}`;
}


// ---------------------------------------------------------------------------
// Core API calls (all authenticated — see platformAuth)
// ---------------------------------------------------------------------------

/**
 * One GET, full definitions. The list route has always returned complete
 * `PipelineDefinition`s — callers that need more than index fields (e.g. the
 * pipelines list page's node counts) should use this instead of issuing a
 * per-id `loadPipeline` fan-out that burns the read budget (429 storm).
 */
export interface ListPipelinesOptions {
  /**
   * Ask the platform for `?include=rollup`: each definition then carries its
   * last-run rollup (`rollup: PipelineRunRollup | null`) and `readOnly`. A
   * platform that predates the field ignores the query and the entries come
   * back without `rollup` — callers render honestly in that case (no pill
   * meta) rather than inventing one.
   */
  includeRollup?: boolean;
}

export async function listPipelinesFullRemote(
  options: ListPipelinesOptions = {},
): Promise<PipelineCatalogListEntry[]> {
  throwIfRateLimited();
  const res = await fetch(defsUrl(options.includeRollup ? '/?include=rollup' : '/'), {
    headers: platformAuthHeaders(),
    credentials: 'include',
  });
  checkResponseForRateLimit(res);
  if (!res.ok) throw new Error(`listPipelinesRemote failed (${res.status})`);
  const body = (await res.json()) as { pipelines: PipelineCatalogListEntry[] };
  // Repaired on the way in — see normaliseDefinition. The stats and cost pages
  // read `node.data.type` off these straight away. The spread keeps `rollup`
  // and `readOnly`, which the definition-only normaliser does not know about.
  const raw = body.pipelines ?? [];
  const normalised = normaliseDefinitions(raw);
  return normalised === raw
    ? raw
    : normalised.map((def, i) => ({ ...def, rollup: raw[i]?.rollup, readOnly: raw[i]?.readOnly }));
}

export async function listPipelinesRemote(): Promise<PipelineIndexEntry[]> {
  const defs = await listPipelinesFullRemote();
  return defs.map((def): PipelineIndexEntry => ({
    id: def.id,
    name: def.name,
    status: def.status,
    updatedAt: def.updatedAt,
    ...(def.icon ? { icon: def.icon } : {}),
    ...(def.tags && def.tags.length > 0 ? { tags: [...def.tags] } : {}),
  }));
}

export async function loadPipelineRemote(id: string): Promise<PipelineDefinition | null> {
  throwIfRateLimited();
  const res = await fetch(defsUrl(`/${encodeURIComponent(id)}`), {
    headers: platformAuthHeaders(),
    credentials: 'include',
  });
  if (res.status === 404) return null;
  checkResponseForRateLimit(res);
  if (!res.ok) throw new Error(`loadPipelineRemote failed (${res.status})`);
  return normaliseDefinition((await res.json()) as PipelineDefinition);
}

/**
 * Thrown when a save is rejected because the stored version moved on since
 * the client loaded it (optimistic-lock conflict — HTTP 409). Callers should
 * reload the latest definition rather than clobbering the other writer.
 */
export class VersionConflictError extends Error {
  readonly currentVersion: number;
  constructor(currentVersion: number) {
    super(`pipeline modified by another writer (current version ${currentVersion})`);
    this.name = 'VersionConflictError';
    this.currentVersion = currentVersion;
  }
}

export async function savePipelineRemote(def: PipelineDefinition): Promise<PipelineDefinition> {
  const res = await fetch(defsUrl(`/${encodeURIComponent(def.id)}`), {
    method: 'PUT',
    headers: platformAuthHeaders({ 'Content-Type': 'application/json' }),
    credentials: 'include',
    body: JSON.stringify(def),
  });
  if (res.status === 409) {
    const body = (await res.json().catch(() => ({}))) as { currentVersion?: number };
    throw new VersionConflictError(body.currentVersion ?? 0);
  }
  if (!res.ok) throw new Error(`savePipelineRemote failed (${res.status})`);
  return normaliseDefinition((await res.json()) as PipelineDefinition);
}

export async function deletePipelineRemote(id: string): Promise<void> {
  const res = await fetch(defsUrl(`/${encodeURIComponent(id)}`), {
    method: 'DELETE',
    headers: platformAuthHeaders(),
    credentials: 'include',
  });
  if (!res.ok && res.status !== 404) {
    throw new Error(`deletePipelineRemote failed (${res.status})`);
  }
}

export async function publishPipelineRemote(id: string): Promise<PipelineDefinition | null> {
  const res = await fetch(defsUrl(`/${encodeURIComponent(id)}/publish`), {
    method: 'POST',
    headers: platformAuthHeaders(),
    credentials: 'include',
  });
  if (res.status === 404) return null;
  if (res.status === 422) {
    // platform-api's structural gate refused it. The response names every
    // problem it found, and those sentences are the whole point of the gate —
    // "publishPipelineRemote failed (422)" tells an operator nothing.
    const body = (await res.json().catch(() => ({}))) as {
      validation?: { errors?: Array<{ message?: string }> };
    };
    const reasons = (body.validation?.errors ?? [])
      .map((e) => e.message)
      .filter((m): m is string => typeof m === 'string' && m.length > 0);
    throw new Error(
      reasons.length > 0
        ? `The server refused to publish this pipeline: ${reasons.join(' ')}`
        : 'The server refused to publish this pipeline because its shape is not valid.',
    );
  }
  if (!res.ok) throw new Error(`publishPipelineRemote failed (${res.status})`);
  return normaliseDefinition((await res.json()) as PipelineDefinition);
}

// ---------------------------------------------------------------------------
// Public API — remote-first with localStorage fallback
//
// These are the functions the UI should call. They write through to
// localStorage for instant reads on next page load, but the API is the
// source of truth.
// ---------------------------------------------------------------------------

function isNetworkError(err: unknown): boolean {
  // Rate-limit suppression behaves exactly like a network failure from the
  // caller's perspective: take the localStorage fallback, never crash the
  // page. Backing off (the gate's cool-down) is what stops the cascade.
  if (err instanceof RateLimitedError) return true;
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

/**
 * Full definitions in ONE request (remote), with a localStorage fallback.
 * Also write-through caches each definition so subsequent `loadPipeline`
 * calls are warm.
 */
export async function listPipelinesFull(
  options: ListPipelinesOptions = {},
): Promise<PipelineCatalogListEntry[]> {
  try {
    const defs = await listPipelinesFullRemote(options);
    // The local cache holds definitions, not rollups: a rollup is derived from
    // runs and would go stale in localStorage, so it is dropped here and the
    // cached copy is served with `rollup` absent — the honest "unknown".
    for (const { rollup: _rollup, readOnly: _readOnly, ...def } of defs) cachePipelineLocally(def);
    return defs;
  } catch (err) {
    if (!isNetworkError(err)) throw err;
    const out: PipelineCatalogListEntry[] = [];
    for (const entry of listPipelinesLocal()) {
      const def = loadPipelineLocal(entry.id);
      if (def) out.push(def);
    }
    return out;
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
  // The SERVER now owns the version (monotonic bump on PUT). We send the
  // loaded version as `expectedVersion` for optimistic locking and apply the
  // server's authoritative version back. Never mutate the caller's object
  // (it may be React state).
  const expectedVersion = def.version;
  const toSend = {
    ...def,
    expectedVersion,
    updatedAt: new Date().toISOString(),
  } as PipelineDefinition & { expectedVersion: number };

  // Optimistic local cache (offline fallback).
  //
  // The version deliberately does NOT move. The server owns it, and a fallback
  // write means the server never saw this edit — so the next attempt must still
  // declare the version it last got FROM the server as `expectedVersion`.
  //
  // Bumping it here poisoned the cache: `isNetworkError` counts a 500 as
  // offline, so one 5xx left the cache a version ahead of the server, and every
  // subsequent save then sent a stale-high expectedVersion and came back 409 —
  // permanently, until a reload. Observed as "one failed save and the editor
  // stops accepting edits".
  const localGuess: PipelineDefinition = {
    ...def,
    updatedAt: toSend.updatedAt,
  };
  // What the cache held before the optimistic write, so a server *rejection*
  // (as opposed to an offline blip) can be rolled back instead of leaving a
  // phantom definition that later reads back as "it saved".
  const previous = loadPipelineLocal(def.id);
  cachePipelineLocally(localGuess);

  try {
    const saved = await savePipelineRemote(toSend);
    cachePipelineLocally(saved); // server is the version authority — trust it
    return saved;
  } catch (err) {
    if (isNetworkError(err)) return localGuess;
    // The server was reachable and said no (409, 400, 4xx). The optimistic
    // local write is now a lie — undo it so nothing downstream mistakes the
    // cache for a persisted pipeline.
    if (previous) cachePipelineLocally(previous);
    else deletePipelineLocal(def.id);
    throw err; // includes VersionConflictError (409) for the caller to handle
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

/**
 * Thrown when a publish is refused because the definition has blocking
 * validation errors. The editor's Publish button already gates on
 * `validatePipeline` — but the pipelines list page's bulk-publish used to
 * call straight through to the API, letting empty-prompt (MISSING_CONFIG)
 * pipelines go live. Every publish path now funnels through this gate.
 */
export class PublishBlockedError extends Error {
  readonly issues: ValidationIssue[];
  constructor(pipelineName: string, issues: ValidationIssue[]) {
    super(
      `'${pipelineName}' has ${issues.length} validation error${issues.length === 1 ? '' : 's'} — fix them before publishing`,
    );
    this.name = 'PublishBlockedError';
    this.issues = issues;
  }
}

export async function publishPipeline(id: string): Promise<PipelineDefinition | null> {
  // Errors block publish (warnings do not) — same contract as the editor's
  // Publish button (canPublish = !hasErrors, PipelineEditorPage).
  const def = await loadPipeline(id);
  if (def) {
    const { errors } = validatePipeline(def);
    if (errors.length > 0) throw new PublishBlockedError(def.name, errors);
  }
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
