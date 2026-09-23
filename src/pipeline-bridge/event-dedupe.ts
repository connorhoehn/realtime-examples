/**
 * NFR #35: one frame per pipeline event when a gateway hears it twice.
 *
 * A gateway can take live pipeline events from two transports at once: the MQ
 * `pipeline-events` queue (`event-bus-subscriber.ts`) and the Redis pattern
 * (`pipeline-relay.ts`, on with PIPELINE_USE_REDIS_RELAY=true). platform-api
 * sends the same BusEvent, same `id`, on both, so the bridge keeps the first
 * copy and drops the second. Bounded: the last `capacity` ids, each for at
 * most `ttlMs` (a copy arrives within milliseconds to seconds of the other).
 */
export class RecentEventIds {
  private readonly ids = new Map<string, number>();

  constructor(
    private readonly capacity = 4_096,
    private readonly ttlMs = 10 * 60_000,
    private readonly now: () => number = Date.now,
  ) {}

  /** True if `id` was seen within the window; records it either way. */
  seen(id: string): boolean {
    const at = this.now();
    const prior = this.ids.get(id);
    if (prior !== undefined && at - prior <= this.ttlMs) return true;
    this.ids.delete(id);
    this.ids.set(id, at);
    while (this.ids.size > this.capacity) {
      const oldest = this.ids.keys().next().value as string;
      this.ids.delete(oldest);
    }
    return false;
  }

  get size(): number { return this.ids.size; }
}
