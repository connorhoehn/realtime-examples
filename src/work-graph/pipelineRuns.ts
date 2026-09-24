import { AsyncLocalStorage } from 'node:async_hooks';

import type { GatewayWorkGraphIdentity } from './sourceHooks';

/** A run the gateway itself started, with the actor who started it. */
export interface GatewayPipelineRun {
  pipelineId: string;
  runId: string;
  identity: GatewayWorkGraphIdentity;
  startedAt: number;
  /** Resources the run declared it produces. Never inferred from timing. */
  artifactIds: Set<string>;
  /** Lifecycle transitions already published, for replay-safe idempotence. */
  published: Set<string>;
  attempt: number;
  /** True when this replica learned the run from the shared store, not from its own trigger. */
  shared?: boolean;
}

/**
 * The slice of a node-redis client the shared ledger uses (the gateway's cache
 * Redis, the same client as the pipeline run-meta map, NFR #141).
 */
export interface RunLedgerKv {
  isReady?: boolean;
  get(key: string): Promise<string | null>;
  set(key: string, value: string, options: { EX: number }): Promise<unknown>;
  sAdd(key: string, member: string): Promise<unknown>;
  sMembers(key: string): Promise<string[]>;
  expire(key: string, seconds: number): Promise<unknown>;
}

/** Where a replica found a run when a pipeline event named it (NFR #14 measurement). */
export type RunLedgerResolution = 'local' | 'shared' | 'none';

const runKey = (runId: string) => `workgraph:runledger:${runId}`;
const artifactKey = (artifactId: string) => `workgraph:runledger-artifact:${artifactId}`;
const MISS_TTL_MS = 15_000;

const DEFAULT_TTL_MS = 6 * 60 * 60 * 1_000;
const DEFAULT_CAPACITY = 500;

/**
 * Remembers who triggered each run this gateway executed.
 *
 * Run lifecycle events arrive from the pipeline event source carrying a runId
 * and nothing that authenticates an actor. The actor therefore comes from
 * here — captured at the authenticated trigger call — and never from the event
 * payload, which a producer could otherwise use to attribute work to someone
 * else.
 */
export class GatewayPipelineRunLedger {
  private readonly runs = new Map<string, GatewayPipelineRun>();
  private readonly storage = new AsyncLocalStorage<GatewayWorkGraphIdentity>();
  private readonly now: () => number;
  private readonly ttlMs: number;
  private readonly capacity: number;
  private kv: RunLedgerKv | null = null;
  private readonly misses = new Map<string, number>();
  /** Pipeline run events this replica could attribute, by where the run was found. */
  readonly stats: Record<RunLedgerResolution, number> = { local: 0, shared: 0, none: 0 };
  onResolution?: (resolution: RunLedgerResolution) => void;

  constructor(options: { now?: () => number; ttlMs?: number; capacity?: number } = {}) {
    this.now = options.now ?? Date.now;
    this.ttlMs = options.ttlMs ?? DEFAULT_TTL_MS;
    this.capacity = options.capacity ?? DEFAULT_CAPACITY;
  }

  /**
   * NFR #14: share the ledger through the cache Redis, so a run triggered on
   * one replica is known — and its declared outputs are credited to it — on
   * every replica, including one that restarted after the trigger. The local
   * map stays in front of it; nothing is read on the event path for a run
   * this replica already knows.
   */
  attachShared(kv: RunLedgerKv | null): void {
    this.kv = kv;
  }

  get sharedEnabled(): boolean {
    return !!this.kv;
  }

  private kvReady(): RunLedgerKv | null {
    return this.kv && this.kv.isReady !== false ? this.kv : null;
  }

  /** Runs a trigger with the authenticated identity bound to its async scope. */
  withTriggerIdentity<T>(identity: GatewayWorkGraphIdentity, operation: () => Promise<T>): Promise<T> {
    return this.storage.run(identity, operation);
  }

  /** The identity of the trigger call currently on the stack, if any. */
  currentTriggerIdentity(): GatewayWorkGraphIdentity | undefined {
    return this.storage.getStore();
  }

  register(
    pipelineId: string,
    runId: string,
    identity: GatewayWorkGraphIdentity,
    options: { startedAt?: number } = {},
  ): GatewayPipelineRun {
    this.evict();
    const existing = this.runs.get(runId);
    if (existing) return existing;
    const startedAt = typeof options.startedAt === 'number' && Number.isFinite(options.startedAt)
      && options.startedAt <= this.now() ? options.startedAt : this.now();
    const run: GatewayPipelineRun = {
      pipelineId,
      runId,
      identity,
      startedAt,
      artifactIds: new Set(),
      published: new Set(),
      attempt: 0,
    };
    this.runs.set(runId, run);
    this.misses.delete(runId);
    const kv = this.kvReady();
    if (kv) {
      const record = JSON.stringify({ pipelineId, runId, identity, startedAt: run.startedAt });
      kv.set(runKey(runId), record, { EX: Math.ceil(this.ttlMs / 1_000) }).catch(() => {});
    }
    return run;
  }

  /**
   * The run, from this replica's map or else the shared store (hydrated into
   * the map). A miss is not asked again for a few seconds.
   */
  async resolve(runId: string, options: { skipMissCache?: boolean } = {}): Promise<GatewayPipelineRun | undefined> {
    const local = this.get(runId);
    if (local) return local;
    const kv = this.kvReady();
    if (!kv) return undefined;
    const missAt = this.misses.get(runId);
    if (!options.skipMissCache && missAt !== undefined && this.now() - missAt < MISS_TTL_MS) return undefined;
    try {
      const raw = await kv.get(runKey(runId));
      if (!raw) {
        this.misses.set(runId, this.now());
        if (this.misses.size > this.capacity) this.misses.delete(this.misses.keys().next().value as string);
        return undefined;
      }
      const stored = JSON.parse(raw) as { pipelineId: string; runId: string; identity: GatewayWorkGraphIdentity; startedAt: number };
      if (typeof stored?.startedAt !== 'number' || this.now() - stored.startedAt > this.ttlMs) return undefined;
      const existing = this.runs.get(runId);
      if (existing) return existing;
      this.evict();
      const run: GatewayPipelineRun = {
        pipelineId: stored.pipelineId,
        runId,
        identity: stored.identity,
        startedAt: stored.startedAt,
        artifactIds: new Set(),
        published: new Set(),
        attempt: 0,
        shared: true,
      };
      this.runs.set(runId, run);
      return run;
    } catch {
      return undefined;
    }
  }

  /**
   * Resolves the run a terminal pipeline event names and counts where it was
   * found. A run's start can reach another replica before the triggering
   * replica has registered it, so only the end is counted, and a recent miss
   * is asked again.
   */
  async observeRunEvent(runId: string): Promise<RunLedgerResolution> {
    const run = this.get(runId) ?? await this.resolve(runId, { skipMissCache: true });
    const resolution: RunLedgerResolution = !run ? 'none' : (run.shared ? 'shared' : 'local');
    this.stats[resolution] += 1;
    this.onResolution?.(resolution);
    return resolution;
  }

  get(runId: string): GatewayPipelineRun | undefined {
    const run = this.runs.get(runId);
    if (!run) return undefined;
    if (this.now() - run.startedAt > this.ttlMs) {
      this.runs.delete(runId);
      return undefined;
    }
    return run;
  }

  /** Records what a run said it produces. Only the run may name its outputs. */
  declareArtifacts(runId: string, artifactIds: readonly string[]): void {
    const valid = artifactIds.filter((artifactId) => typeof artifactId === 'string' && artifactId.trim().length > 0);
    const run = this.get(runId);
    if (run) for (const artifactId of valid) run.artifactIds.add(artifactId);
    // Every replica hears the event; the declaration is recorded against the
    // run id whether or not this replica knows the run yet. Only a run some
    // replica registered from an authenticated trigger is ever credited
    // (checked at read time), so an unregistered run's claim is inert.
    const kv = this.kvReady();
    if (!kv) return;
    const ttlSec = Math.ceil(this.ttlMs / 1_000);
    for (const artifactId of valid) {
      kv.sAdd(artifactKey(artifactId), runId)
        .then(() => kv.expire(artifactKey(artifactId), ttlSec))
        .catch(() => {});
    }
  }

  /**
   * `runForArtifact`, then the shared store: the newest registered run that
   * declared this resource, whichever replica triggered it or heard it.
   */
  async resolveRunForArtifact(artifactId: string): Promise<GatewayPipelineRun | undefined> {
    const local = this.runForArtifact(artifactId);
    if (local) return local;
    const kv = this.kvReady();
    if (!kv) return undefined;
    let runIds: string[];
    try {
      runIds = await kv.sMembers(artifactKey(artifactId));
    } catch {
      return undefined;
    }
    let best: GatewayPipelineRun | undefined;
    for (const runId of runIds.slice(0, 50)) {
      const run = await this.resolve(runId);
      if (!run) continue;
      run.artifactIds.add(artifactId);
      if (!best || run.startedAt > best.startedAt) best = run;
    }
    return best;
  }

  /**
   * The run that declared this resource as an output, or undefined. A document
   * that merely changed while a run was open is not that run's artifact.
   */
  runForArtifact(artifactId: string): GatewayPipelineRun | undefined {
    for (const run of this.runs.values()) {
      if (this.now() - run.startedAt > this.ttlMs) {
        this.runs.delete(run.runId);
        continue;
      }
      if (run.artifactIds.has(artifactId)) return run;
    }
    return undefined;
  }

  /** True the first time a given transition is seen; false for redeliveries. */
  claimTransition(runId: string, transition: string): boolean {
    const run = this.get(runId);
    if (!run) return false;
    if (run.published.has(transition)) return false;
    run.published.add(transition);
    return true;
  }

  forget(runId: string): void {
    this.runs.delete(runId);
  }

  get size(): number {
    return this.runs.size;
  }

  private evict(): void {
    const cutoff = this.now() - this.ttlMs;
    for (const [runId, run] of this.runs) {
      if (run.startedAt <= cutoff) this.runs.delete(runId);
    }
    while (this.runs.size >= this.capacity) {
      const oldest = this.runs.keys().next();
      if (oldest.done) break;
      this.runs.delete(oldest.value);
    }
  }
}
