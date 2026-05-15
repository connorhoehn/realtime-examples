// services/ingest-service.ts
/**
 * IngestService — handles WebSocket subscriptions for real-time ingest progress events.
 *
 * Clients send { service: 'ingest', action: 'subscribe', channel: 'ingest:progress' }
 * to begin receiving ingest progress events (sync.started, sync.file.fetched,
 * item.status, item.mapped, item.materialized, item.pipeline.spawned, item.failed,
 * sync.completed, source.status) broadcast by the ingest engine via the ingest bridge.
 *
 * Valid channels:
 *   - ingest:progress          — all ingest progress events
 *   - ingest:source:{sourceId} — events for a specific source only
 *
 * Frame shape delivered to subscribers:
 *   { type: 'ingest:event', event: <IngestEvent>, channel, timestamp }
 *
 * This mirrors the PipelineService channel-subscription pattern.
 */
class IngestService {
  static VALID_CHANNELS: string[] = ['ingest:progress'];
  static MAX_CHANNEL_LENGTH: number = 100;

  messageRouter: any;
  logger: any;
  metricsCollector: any;
  clientChannels: Map<string, Set<string>>;

  constructor(messageRouter: any, logger: any, metricsCollector: any = null) {
    this.messageRouter = messageRouter;
    this.logger = logger;
    this.metricsCollector = metricsCollector;
    this.clientChannels = new Map(); // clientId -> Set of channels
  }

  /**
   * Dispatch an incoming action to its handler. Unknown actions reply with an error frame.
   */
  async handleAction(clientId: string, action: string, data: any): Promise<void> {
    try {
      switch (action) {
        case 'subscribe':
          return await this.handleSubscribe(clientId, data);
        case 'unsubscribe':
          return await this.handleUnsubscribe(clientId, data);
        default:
          this.sendError(clientId, `Unknown ingest action: ${action}`);
      }
    } catch (error) {
      this.logger.error(`Error handling ingest action ${action} for client ${clientId}:`, error);
      this.sendError(clientId, 'Internal server error');
    }
  }

  /**
   * Subscribe a client to an ingest channel. Valid formats:
   *   - ingest:progress
   *   - ingest:source:{sourceId}
   */
  async handleSubscribe(clientId: string, { channel }: { channel: string }): Promise<void> {
    if (!this._isValidChannel(channel)) {
      this.sendError(clientId, 'channel is required (ingest:progress | ingest:source:{sourceId})');
      return;
    }

    await this.messageRouter.subscribeToChannel(clientId, channel);

    if (!this.clientChannels.has(clientId)) {
      this.clientChannels.set(clientId, new Set());
    }
    this.clientChannels.get(clientId)!.add(channel);

    this.sendToClient(clientId, {
      type: 'ingest',
      action: 'subscribed',
      channel,
      timestamp: new Date().toISOString(),
    });

    this.logger.info(`Client ${clientId} subscribed to ingest channel ${channel}`);
  }

  /**
   * Unsubscribe a client from a previously-subscribed ingest channel.
   */
  async handleUnsubscribe(clientId: string, { channel }: { channel: string }): Promise<void> {
    if (!channel) {
      this.sendError(clientId, 'channel is required');
      return;
    }

    await this.messageRouter.unsubscribeFromChannel(clientId, channel);

    const channels = this.clientChannels.get(clientId);
    if (channels) {
      channels.delete(channel);
      if (channels.size === 0) {
        this.clientChannels.delete(clientId);
      }
    }

    this.sendToClient(clientId, {
      type: 'ingest',
      action: 'unsubscribed',
      channel,
      timestamp: new Date().toISOString(),
    });

    this.logger.info(`Client ${clientId} unsubscribed from ingest channel ${channel}`);
  }

  /**
   * Broadcast an ingest event to all subscribers of the given channel.
   * Called by the ingest bridge when an IngestEvent arrives from the engine's
   * event bus. Mirrors PipelineService.emitEvent().
   */
  async emitEvent(channel: string, event: any): Promise<void> {
    if (!channel || !event) {
      this.logger.warn('[ingest] emitEvent called with missing channel/event', { channel });
      return;
    }

    const frame = {
      type: 'ingest:event',
      event,
      channel,
      timestamp: new Date().toISOString(),
    };

    if (this.messageRouter) {
      try {
        await this.messageRouter.sendToChannel(channel, frame);
      } catch (err: any) {
        this.logger.error(`[ingest] Failed to broadcast event to ${channel}:`, err.message);
      }
    } else {
      this._broadcastToLocalSubscribers(channel, frame);
    }
  }

  /**
   * Local-only fallback broadcast (used when no messageRouter is available, e.g. tests).
   */
  _broadcastToLocalSubscribers(channel: string, message: any): void {
    for (const [subscriberClientId, channels] of this.clientChannels) {
      if (channels.has(channel)) {
        this.sendToClient(subscriberClientId, message);
      }
    }
  }

  /**
   * Validates that a channel string matches one of the allowed ingest channel formats.
   */
  _isValidChannel(channel: any): boolean {
    if (!channel || typeof channel !== 'string') return false;
    if (channel.length === 0 || channel.length > IngestService.MAX_CHANNEL_LENGTH) return false;
    if (channel === 'ingest:progress') return true;
    if (channel.startsWith('ingest:source:') && channel.length > 'ingest:source:'.length) return true;
    return false;
  }

  /**
   * Cleanup on client disconnect — unsubscribes from all tracked channels.
   */
  async handleDisconnect(clientId: string): Promise<void> {
    const channels = this.clientChannels.get(clientId);
    if (channels) {
      for (const channel of channels) {
        try {
          await this.messageRouter.unsubscribeFromChannel(clientId, channel);
        } catch (error) {
          this.logger.error(`Error unsubscribing client ${clientId} from ingest channel ${channel}:`, error);
        }
      }
      this.clientChannels.delete(clientId);
    }
    this.logger.debug(`Client ${clientId} disconnected from ingest service`);
  }

  sendToClient(clientId: string, message: any): void {
    if (this.messageRouter) {
      this.messageRouter.sendToClient(clientId, message);
    }
  }

  sendError(clientId: string, message: string): void {
    this.sendToClient(clientId, {
      type: 'error',
      service: 'ingest',
      message,
      timestamp: new Date().toISOString(),
    });
  }

  getStats(): object {
    return {
      subscribedClients: this.clientChannels.size,
      totalSubscriptions: Array.from(this.clientChannels.values())
        .reduce((sum, set) => sum + set.size, 0),
    };
  }
}

export = IngestService;
