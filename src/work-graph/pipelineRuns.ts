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
}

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

  constructor(options: { now?: () => number; ttlMs?: number; capacity?: number } = {}) {
    this.now = options.now ?? Date.now;
    this.ttlMs = options.ttlMs ?? DEFAULT_TTL_MS;
    this.capacity = options.capacity ?? DEFAULT_CAPACITY;
  }

  /** Runs a trigger with the authenticated identity bound to its async scope. */
  withTriggerIdentity<T>(identity: GatewayWorkGraphIdentity, operation: () => Promise<T>): Promise<T> {
    return this.storage.run(identity, operation);
  }

  /** The identity of the trigger call currently on the stack, if any. */
  currentTriggerIdentity(): GatewayWorkGraphIdentity | undefined {
    return this.storage.getStore();
  }

  register(pipelineId: string, runId: string, identity: GatewayWorkGraphIdentity): GatewayPipelineRun {
    this.evict();
    const existing = this.runs.get(runId);
    if (existing) return existing;
    const run: GatewayPipelineRun = {
      pipelineId,
      runId,
      identity,
      startedAt: this.now(),
      artifactIds: new Set(),
      published: new Set(),
      attempt: 0,
    };
    this.runs.set(runId, run);
    return run;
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
    const run = this.get(runId);
    if (!run) return;
    for (const artifactId of artifactIds) {
      if (typeof artifactId === 'string' && artifactId.trim().length > 0) run.artifactIds.add(artifactId);
    }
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
