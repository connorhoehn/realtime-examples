import { SERVICE_AUTH_HEADER, signEnvelope } from '@connorhoehn/service-runtime';
import {
  isWithinWorkGraphEventLimit,
  validateAuthenticatedWorkEvent,
  type AuthenticatedWorkEvent,
} from '@connorhoehn/realtime-modules/work-graph';
import type { WorkGraphSourceOutbox } from './sourceOutbox';

export interface WorkGraphSourcePublisherLogger {
  warn?(message: string, fields?: Record<string, unknown>): void;
  error?(message: string, fields?: Record<string, unknown>): void;
}

export interface GatewayWorkGraphSourcePublisherOptions {
  /** platform-api base URL, without the internal path. */
  platformApiUrl: string;
  /** Shared service-to-service HMAC secret. This must never reach a browser. */
  serviceAuthSecret: string;
  /** Credential id registered for this gateway in the source-account join. */
  credentialId: string;
  fetch?: typeof fetch;
  logger?: WorkGraphSourcePublisherLogger;
  retryDelaysMs?: readonly number[];
  sleep?: (milliseconds: number) => Promise<void>;
  outbox?: WorkGraphSourceOutbox;
  /**
   * NFR #54: when set, `drainOnce` only drains while this returns true (the
   * replica holds the drainer lease, `outboxDrainLease.ts`). Inline publishes
   * are never gated.
   */
  drainGate?: () => boolean;
}

export class WorkGraphSourcePublishError extends Error {
  constructor(
    readonly eventId: string,
    readonly attempts: number,
    readonly status?: number,
    cause?: unknown,
    /**
     * Set when platform-api REFUSED the event itself (`WORK_GRAPH_INGESTION_DENIED`,
     * e.g. `producer-or-source-mismatch`): resending the same bytes can never
     * succeed, so the outbox row is dropped instead of retried.
     */
    readonly refusal?: string,
  ) {
    super(`work graph source publish failed for ${eventId} after ${attempts} attempt(s)${status ? ` (HTTP ${status})` : ''}`);
    this.name = 'WorkGraphSourcePublishError';
    if (cause !== undefined) (this as Error & { cause?: unknown }).cause = cause;
  }
}

const SERVICE_ID = 'websocket-gateway';

function baseUrl(value: string): string {
  return value.replace(/\/+$/, '');
}

function delay(milliseconds: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, milliseconds));
}

function retryableStatus(status: number): boolean {
  return status === 408 || status === 425 || status === 429 || status >= 500;
}

/**
 * Delivers a fully authenticated source event directly to platform-api's
 * ingestion endpoint. It deliberately does not use the gateway event bus:
 * platform-api must receive the original producer identity (`websocket-gateway`)
 * so its source-account join can reject forged actor/org claims.
 */
export class GatewayWorkGraphSourcePublisher {
  private readonly url: string;
  private readonly fetchImpl: typeof fetch;
  private readonly retryDelaysMs: readonly number[];
  private readonly sleep: (milliseconds: number) => Promise<void>;

  readonly credentialId: string;

  constructor(private readonly options: GatewayWorkGraphSourcePublisherOptions) {
    this.url = baseUrl(options.platformApiUrl);
    this.fetchImpl = options.fetch ?? fetch;
    this.retryDelaysMs = options.retryDelaysMs ?? [25, 100, 250];
    this.sleep = options.sleep ?? delay;
    this.credentialId = options.credentialId.trim();
    if (!this.url) throw new Error('GatewayWorkGraphSourcePublisher: platformApiUrl is required');
    if (!options.serviceAuthSecret.trim()) throw new Error('GatewayWorkGraphSourcePublisher: serviceAuthSecret is required');
    if (!this.credentialId) throw new Error('GatewayWorkGraphSourcePublisher: credentialId is required');
  }

  private validate(event: AuthenticatedWorkEvent): void {
    if (!isWithinWorkGraphEventLimit(event) || !validateAuthenticatedWorkEvent(event).ok) {
      throw new WorkGraphSourcePublishError(event?.eventId ?? 'invalid-event', 0, undefined, new Error('invalid-work-graph-event'));
    }
    if (event.producer.serviceId !== SERVICE_ID || event.producer.credentialId !== this.credentialId) {
      throw new WorkGraphSourcePublishError(event.eventId, 0, undefined, new Error('gateway-producer-identity-mismatch'));
    }
  }

  async publish(event: AuthenticatedWorkEvent): Promise<void> {
    this.validate(event);
    await this.options.outbox?.put(event);
    try {
      await this.deliver(event);
    } catch (error) {
      // A refused event is never retried: the row would be resent every drain
      // tick by every replica, and enough of them block the partition's head.
      if (error instanceof WorkGraphSourcePublishError && error.refusal) await this.options.outbox?.remove(event.eventId);
      throw error;
    }
    await this.options.outbox?.remove(event.eventId);
  }

  private async deliver(event: AuthenticatedWorkEvent): Promise<void> {

    let lastStatus: number | undefined;
    let lastError: unknown;
    let refusal: string | undefined;
    const attempts = this.retryDelaysMs.length + 1;
    let made = attempts;
    for (let attempt = 1; attempt <= attempts; attempt += 1) {
      try {
        const response = await this.fetchImpl(`${this.url}/internal/work-graph/ingest`, {
          method: 'POST',
          headers: {
            'content-type': 'application/json',
            [SERVICE_AUTH_HEADER]: signEnvelope(event, {
              secret: this.options.serviceAuthSecret,
              serviceId: SERVICE_ID,
            }),
          },
          body: JSON.stringify(event),
        });
        if (response.ok) return;
        lastStatus = response.status;
        lastError = new Error(`platform-api returned HTTP ${response.status}`);
        made = attempt;
        if (response.status === 400 || response.status === 403) {
          const body = (typeof response.json === 'function' ? await response.json().catch(() => null) : null) as { error?: unknown; reason?: unknown } | null;
          if (body?.error === 'WORK_GRAPH_INGESTION_DENIED') refusal = typeof body.reason === 'string' ? body.reason : 'denied';
        }
        if (!retryableStatus(response.status) || attempt === attempts) break;
      } catch (error) {
        lastError = error;
        made = attempt;
        if (attempt === attempts) break;
      }

      const wait = this.retryDelaysMs[attempt - 1] ?? 0;
      this.options.logger?.warn?.('work graph source delivery retrying', {
        eventId: event.eventId,
        attempt,
        status: lastStatus,
        delayMs: wait,
      });
      await this.sleep(wait);
    }

    const error = new WorkGraphSourcePublishError(event.eventId, made, lastStatus, lastError, refusal);
    this.options.logger?.error?.(refusal ? 'work graph source event refused' : 'work graph source delivery exhausted', {
      eventId: event.eventId,
      attempts: made,
      status: lastStatus,
      source: event.source,
      ...(refusal ? { refusal } : {}),
    });
    throw error;
  }

  private draining = false;

  async drainOnce(limit = 25): Promise<{ delivered: number; retained: number; dropped: number; skipped?: 'not-drainer' | 'in-flight' }> {
    if (!this.options.outbox) return { delivered: 0, retained: 0, dropped: 0 };
    if (this.options.drainGate && !this.options.drainGate()) return { delivered: 0, retained: 0, dropped: 0, skipped: 'not-drainer' };
    // A 1 s interval must not stack drains behind a slow platform.
    if (this.draining) return { delivered: 0, retained: 0, dropped: 0, skipped: 'in-flight' };
    this.draining = true;
    try {
      return await this.drainBatch(limit);
    } finally {
      this.draining = false;
    }
  }

  private async drainBatch(limit: number): Promise<{ delivered: number; retained: number; dropped: number }> {
    const events = await this.options.outbox!.list(limit);
    let delivered = 0;
    let retained = 0;
    let dropped = 0;
    for (const event of events) {
      try {
        this.validate(event);
        await this.deliver(event);
        await this.options.outbox!.remove(event.eventId);
        delivered += 1;
      } catch (error) {
        if (error instanceof WorkGraphSourcePublishError && error.refusal) {
          await this.options.outbox!.remove(event.eventId).catch(() => undefined);
          dropped += 1;
          continue;
        }
        retained += 1;
      }
    }
    return { delivered, retained, dropped };
  }
}

export { SERVICE_ID as GATEWAY_WORK_GRAPH_SERVICE_ID };
