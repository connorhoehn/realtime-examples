// services/activity-service.ts
/**
 * ActivityService — handles WebSocket subscriptions and publishing for real-time activity
 * feed events.
 *
 * Clients send { service: 'activity', action: 'subscribe', channelId: 'activity:<userId>' }
 * to begin receiving activity events (activity:event) published by the activity-log Lambda
 * via Redis after writing to DynamoDB.
 *
 * Clients can also publish activity events directly through the gateway using:
 *   { service: 'activity', action: 'publish', event: { eventType: string, detail: object } }
 * Published events are broadcast to all subscribers of the 'activity:broadcast' channel.
 *
 * On connect, clients are auto-subscribed to 'activity:broadcast' for global activity events.
 *
 * Durability path (wave2-gw-5):
 * `activity.recorded` flows exclusively through the event-catalog →
 * message-queue (durable, persisted via `MESSAGE_QUEUE_STORE=ddb`). The
 * platform-api activity-consumer drains the queue and writes DynamoDB
 * idempotently. The legacy inline DDB write fallback was removed once
 * message-queue gained durable persistence (MQ Phase 1, commit 5600876)
 * — keeping it was double-bookkeeping.
 */
import {
    ACTIVITY_MAX_HISTORY_ITEMS,
    ACTIVITY_HISTORY_TTL_SEC,
    ACTIVITY_PUBLISH_MAX_ATTEMPTS,
    ACTIVITY_PUBLISH_BACKOFF_BASE_MS,
} from '../config/constants';
import { recordActivityPublishFailure } from '../observability/metrics';

class ActivityService {
  static BROADCAST_CHANNEL = 'activity:broadcast';
  static HISTORY_KEY_PREFIX = 'activity:history:';
  static MAX_HISTORY_ITEMS = ACTIVITY_MAX_HISTORY_ITEMS;

  messageRouter: any;
  logger: any;
  metricsCollector: any;
  redisClient: any;
  clientChannels: Map<string, Set<string>>;
  eventCatalog: any;

  constructor(messageRouter: any, logger: any, metricsCollector: any = null, redisClient: any = null, _dynamoClient: any = null) {
    this.messageRouter = messageRouter;
    this.logger = logger;
    this.metricsCollector = metricsCollector;
    this.redisClient = redisClient;
    // _dynamoClient is accepted for backward-compatible wiring from server.js
    // but is no longer used: as of wave2-gw-5 the inline-DDB fallback for
    // `activity.recorded` was dropped; durability is owned by message-queue
    // via the event-catalog. The platform-api activity-consumer writes DDB.
    this.clientChannels = new Map(); // clientId -> Set of channelIds
    // Optional event-catalog handle. Injected after the catalog completes
    // startup in server.js; null until then (and may stay null in
    // dev/test environments without EVENT_CATALOG_URL).
    this.eventCatalog = null;
  }

  /**
   * Inject the event-catalog instance once the server has stood it up.
   * Until set, the durable activity publish is a no-op — events still
   * broadcast live to subscribers, but no durable copy is recorded.
   * In production the catalog should always be wired.
   */
  setEventCatalog(catalog: any) {
    this.eventCatalog = catalog;
  }

  async handleAction(clientId: string, action: string, data: any) {
    try {
      switch (action) {
        case 'subscribe':
          return await this.handleSubscribe(clientId, data);
        case 'unsubscribe':
          return await this.handleUnsubscribe(clientId, data);
        case 'publish':
          return await this.handlePublish(clientId, data);
        case 'getHistory':
          return await this.handleGetHistory(clientId, data);
        default:
          this.sendError(clientId, `Unknown activity action: ${action}`);
      }
    } catch (error: any) {
      this.logger.error('Error handling activity action', { action, clientId, errorMessage: error && error.message });
      this.sendError(clientId, 'Internal server error');
    }
  }

  async handleSubscribe(clientId: string, { channelId }: { channelId: string }) {
    if (!channelId || typeof channelId !== 'string' || channelId.length === 0 || channelId.length > 100) {
      this.sendError(clientId, 'channelId is required (string, max 100 chars)');
      return;
    }

    // Subscribe to channel via message router (registers node in Redis SET)
    await this.messageRouter.subscribeToChannel(clientId, channelId);

    // Track locally for cleanup on disconnect
    if (!this.clientChannels.has(clientId)) {
      this.clientChannels.set(clientId, new Set());
    }
    this.clientChannels.get(clientId)!.add(channelId);

    this.sendToClient(clientId, {
      type: 'activity',
      action: 'subscribed',
      channelId,
      timestamp: new Date().toISOString(),
    });

    this.logger.info('Client subscribed to activity channel', { clientId, channelId });
  }

  async handleUnsubscribe(clientId: string, { channelId }: { channelId: string }) {
    if (!channelId) {
      this.sendError(clientId, 'channelId is required');
      return;
    }

    await this.messageRouter.unsubscribeFromChannel(clientId, channelId);

    const channels = this.clientChannels.get(clientId);
    if (channels) {
      channels.delete(channelId);
      if (channels.size === 0) {
        this.clientChannels.delete(clientId);
      }
    }

    this.sendToClient(clientId, {
      type: 'activity',
      action: 'unsubscribed',
      channelId,
      timestamp: new Date().toISOString(),
    });

    this.logger.info('Client unsubscribed from activity channel', { clientId, channelId });
  }

  async handlePublish(clientId: string, data: any) {
    const { event } = data;

    // Validate event payload
    if (!event || typeof event !== 'object') {
      this.sendError(clientId, 'event object is required');
      return;
    }

    if (!event.eventType || typeof event.eventType !== 'string') {
      this.sendError(clientId, 'event.eventType is required (string)');
      return;
    }

    // Enrich event with server-side data
    const timestamp = new Date().toISOString();
    const clientData = this.messageRouter ? this.messageRouter.getClientData(clientId) : null;
    const userId = clientData?.userContext?.userId || null;
    const displayName = clientData?.metadata?.displayName
      || clientData?.userContext?.displayName
      || clientData?.userContext?.username
      || userId
      || 'anonymous';

    const enrichedPayload = {
      eventType: event.eventType,
      detail: event.detail || {},
      timestamp,
      userId,
      displayName,
    };

    const broadcastMessage = {
      type: 'activity:event',
      payload: enrichedPayload,
    };

    // Persist event to Redis history list (non-blocking)
    this._persistEvent(ActivityService.BROADCAST_CHANNEL, enrichedPayload)
      .catch((err: any) => this.logger.error('Failed to persist activity event to Redis:', err.message));

    // Durable persistence (wave2-gw-5) — route exclusively through the
    // event-catalog. Message-queue is the sole durable transport now that
    // MQ Phase 1 provides `MESSAGE_QUEUE_STORE=ddb` persistence; the
    // platform-api activity-consumer writes DDB idempotently downstream.
    // No inline-DDB fallback — that path was retired to avoid double-
    // bookkeeping.
    //
    // Best-effort with bounded retries: on transient MQ failure we retry
    // with exponential backoff up to ACTIVITY_PUBLISH_MAX_ATTEMPTS. On
    // final failure we increment `activity_publish_failures_total` and
    // log an error. Fire-and-forget so the live WS broadcast + client
    // acknowledgement are unaffected by MQ health.
    if (this.eventCatalog && typeof this.eventCatalog.publish === 'function') {
      this._publishActivityToCatalogWithRetry(enrichedPayload).catch(() => {
        // _publishActivityToCatalogWithRetry already handles logging +
        // metrics. Outer catch is just to silence the unhandled-rejection
        // contract on the fire-and-forget promise.
      });
    }

    // Broadcast to all subscribers of activity:broadcast
    if (this.messageRouter) {
      await this.messageRouter.sendToChannel(ActivityService.BROADCAST_CHANNEL, broadcastMessage);
    } else {
      // Local-only mode: broadcast directly to all local subscribers
      this._broadcastToLocalSubscribers(ActivityService.BROADCAST_CHANNEL, broadcastMessage);
    }

    // Send confirmation back to the publishing client
    this.sendToClient(clientId, {
      type: 'activity',
      action: 'published',
      eventType: event.eventType,
      timestamp,
    });

    this.logger.info('Client published activity event', { clientId, eventType: event.eventType });
  }

  /**
   * Auto-subscribe a newly connected client to the global activity:broadcast channel.
   * Called by the server on connection setup.
   */
  async onClientConnect(clientId: string) {
    try {
      await this.handleSubscribe(clientId, { channelId: ActivityService.BROADCAST_CHANNEL });
      this.logger.debug('Client auto-subscribed to broadcast channel', { clientId, channel: ActivityService.BROADCAST_CHANNEL });
    } catch (error: any) {
      this.logger.error('Failed to auto-subscribe client to broadcast channel', { clientId, channel: ActivityService.BROADCAST_CHANNEL, errorMessage: error && error.message });
    }
  }

  /**
   * Broadcast a message to all local subscribers of a channel (local-only / no-Redis fallback).
   */
  _broadcastToLocalSubscribers(channelId: string, message: any) {
    for (const [subscriberClientId, channels] of this.clientChannels) {
      if (channels.has(channelId)) {
        this.sendToClient(subscriberClientId, message);
      }
    }
  }

  /**
   * Check if Redis is available for history persistence
   */
  _isRedisAvailable() {
    return this.redisClient && this.messageRouter && this.messageRouter.redisAvailable !== false;
  }

  /**
   * Publish an `activity.recorded` payload to the event-catalog (which
   * lands it on the durable message-queue). Retries with exponential
   * backoff up to ACTIVITY_PUBLISH_MAX_ATTEMPTS times. On final failure
   * increments `activity_publish_failures_total` and logs an error;
   * never throws. Safe to fire-and-forget.
   *
   * Exposed for tests via the underscore-prefixed name; not part of the
   * service's public contract.
   */
  async _publishActivityToCatalogWithRetry(enrichedPayload: any) {
    let lastError: any;
    for (let attempt = 1; attempt <= ACTIVITY_PUBLISH_MAX_ATTEMPTS; attempt += 1) {
      try {
        await this.eventCatalog.publish('activity.recorded', enrichedPayload);
        return;
      } catch (err: any) {
        lastError = err;
        // On any attempt before the last, log a warn + backoff. Don't
        // burn an operator's logs on transient blips that resolve on
        // retry — only the final-failure path is an error.
        if (attempt < ACTIVITY_PUBLISH_MAX_ATTEMPTS) {
          this.logger.warn('[activity] event-catalog publish failed; retrying', {
            eventType: enrichedPayload.eventType,
            attempt,
            maxAttempts: ACTIVITY_PUBLISH_MAX_ATTEMPTS,
            error: err && err.message,
          });
          const delayMs = ACTIVITY_PUBLISH_BACKOFF_BASE_MS * Math.pow(2, attempt - 1);
          await new Promise((resolve) => setTimeout(resolve, delayMs));
        }
      }
    }
    // All attempts exhausted — durable copy is lost for this event.
    try { recordActivityPublishFailure(); } catch (_) { /* metrics best-effort */ }
    this.logger.error('[activity] event-catalog publish failed after retries; durable copy dropped', {
      eventType: enrichedPayload.eventType,
      attempts: ACTIVITY_PUBLISH_MAX_ATTEMPTS,
      error: lastError && lastError.message,
    });
  }

  /**
   * Persist an activity event to a Redis list for history retrieval.
   * Uses LPUSH + LTRIM to maintain a capped list of MAX_HISTORY_ITEMS.
   */
  async _persistEvent(channelId: string, enrichedPayload: any) {
    if (!this._isRedisAvailable()) return;
    try {
      const key = `${ActivityService.HISTORY_KEY_PREFIX}${channelId}`;
      const serialized = JSON.stringify(enrichedPayload);
      await this.redisClient.lPush(key, serialized);
      await this.redisClient.lTrim(key, 0, ActivityService.MAX_HISTORY_ITEMS - 1);
      // Set a TTL so old history eventually expires
      await this.redisClient.expire(key, ACTIVITY_HISTORY_TTL_SEC);
    } catch (err: any) {
      this.logger.error('Failed to persist activity event', { errorMessage: err && err.message });
    }
  }

  /**
   * Return recent activity history from Redis.
   * Client sends: { service: 'activity', action: 'getHistory', limit: 50 }
   */
  async handleGetHistory(clientId: string, data: any) {
    const limit = Math.min(Math.max(parseInt(data.limit, 10) || 50, 1), ActivityService.MAX_HISTORY_ITEMS);
    const channelId = data.channelId || ActivityService.BROADCAST_CHANNEL;

    if (!this._isRedisAvailable()) {
      // No Redis — return empty history
      this.sendToClient(clientId, {
        type: 'activity',
        action: 'history',
        events: [],
        channelId,
        timestamp: new Date().toISOString(),
      });
      return;
    }

    try {
      const key = `${ActivityService.HISTORY_KEY_PREFIX}${channelId}`;
      const items = await this.redisClient.lRange(key, 0, limit - 1);
      const events = items.map((item: string) => {
        try { return JSON.parse(item); } catch { return null; }
      }).filter(Boolean);

      this.sendToClient(clientId, {
        type: 'activity',
        action: 'history',
        events,
        channelId,
        timestamp: new Date().toISOString(),
      });

      this.logger.info('Sent history events to client', { clientId, eventCount: events.length });
    } catch (err: any) {
      this.logger.error('Error retrieving activity history', { clientId, errorMessage: err && err.message });
      this.sendToClient(clientId, {
        type: 'activity',
        action: 'history',
        events: [],
        channelId,
        timestamp: new Date().toISOString(),
      });
    }
  }

  async handleDisconnect(clientId: string) {
    const channels = this.clientChannels.get(clientId);
    if (channels) {
      for (const channelId of channels) {
        try {
          await this.messageRouter.unsubscribeFromChannel(clientId, channelId);
        } catch (error: any) {
          this.logger.error('Error unsubscribing client from activity channel', { clientId, channelId, errorMessage: error && error.message });
        }
      }
      this.clientChannels.delete(clientId);
    }
    this.logger.debug('Client disconnected from activity service', { clientId });
  }

  sendToClient(clientId: string, message: any) {
    if (this.messageRouter) {
      this.messageRouter.sendToClient(clientId, message);
    }
  }

  sendError(clientId: string, message: string) {
    this.sendToClient(clientId, {
      type: 'error',
      service: 'activity',
      message,
      timestamp: new Date().toISOString(),
    });
  }

  getStats() {
    return {
      subscribedClients: this.clientChannels.size,
      totalSubscriptions: Array.from(this.clientChannels.values())
        .reduce((sum, set) => sum + set.size, 0),
    };
  }
}

export = ActivityService;
