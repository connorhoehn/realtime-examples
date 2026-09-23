/**
 * MQ cluster fan-out (NFR #63).
 *
 * The MQ `pipeline-events` queue is a work queue: each message goes to ONE
 * gateway replica. Frames still reached every subscriber (cluster send), but
 * the bridge's other consumers only ran on the consuming replica — most
 * visibly the work-graph run-lifecycle event, which only the replica that
 * accepted the trigger can attribute (its ledger is per process). With the
 * Redis relay off and 2 replicas, measured: every lifecycle event of a
 * WS-triggered run landed on the other replica, `run-not-attributed` ×2, no
 * work event at all.
 *
 * The consuming replica now republishes each MQ event once on a
 * distributed-core pub/sub topic, and every replica emits it into its own
 * pipeline event source — so every replica hears every event, as with the
 * Redis relay, and the bridge delivers to its own sockets only
 * (`deliveryScope: 'local'`). A replica that hears an event twice (its MQ
 * copy and a relay copy) keeps the first by BusEvent id (#35).
 */

const DEFAULT_TOPIC = 'gateway:pipeline-mq-fanout';

export interface FanoutPubSub {
  publish(topic: string, payload: unknown): Promise<void> | void;
  subscribe(topic: string, handler: (topic: string, payload: unknown, metadata?: { publisherNodeId?: string }) => void): string;
  unsubscribe(subscriptionId: string): boolean;
}

export interface MqClusterFanoutOpts {
  /** The replica's local pipeline event source (the bridge listens on 'event'). */
  eventSource: { emit(name: string, evt: unknown): boolean };
  pubSub: FanoutPubSub;
  localNodeId: string;
  logger?: { warn?: (...a: any[]) => void; debug?: (...a: any[]) => void };
  topic?: string;
}

export interface MqClusterFanout {
  /** Hand this to the MQ subscriber in place of the event source. */
  ingress: { emit(name: string, evt: unknown): boolean };
  stop(): void;
  stats: { consumed: number; republished: number; received: number; publishErrors: number };
}

export function startMqClusterFanout(opts: MqClusterFanoutOpts): MqClusterFanout {
  const { eventSource, pubSub, localNodeId, logger } = opts;
  const topic = opts.topic ?? DEFAULT_TOPIC;
  const stats = { consumed: 0, republished: 0, received: 0, publishErrors: 0 };

  const subscriptionId = pubSub.subscribe(topic, (_topic, payload, metadata) => {
    if (metadata?.publisherNodeId === localNodeId) return; // our own republish
    let evt: unknown = payload;
    if (typeof payload === 'string') {
      try { evt = JSON.parse(payload); } catch { return; }
    }
    if (!evt || typeof evt !== 'object') return;
    stats.received += 1;
    eventSource.emit('event', evt);
  });

  const ingress = {
    emit(name: string, evt: unknown): boolean {
      if (name !== 'event') return eventSource.emit(name, evt);
      stats.consumed += 1;
      // Local first: this replica's sockets do not wait on Redis.
      eventSource.emit('event', evt);
      Promise.resolve()
        .then(() => pubSub.publish(topic, evt))
        .then(() => { stats.republished += 1; })
        .catch((err: any) => {
          stats.publishErrors += 1;
          logger?.warn?.(`[pipeline-mq-fanout] republish failed: ${err?.message ?? err}`);
        });
      return true;
    },
  };

  return {
    ingress,
    stats,
    stop() {
      try { pubSub.unsubscribe(subscriptionId); } catch { /* already gone */ }
    },
  };
}

export { DEFAULT_TOPIC as PIPELINE_MQ_FANOUT_TOPIC };
