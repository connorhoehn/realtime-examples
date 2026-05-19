// services/document-events-service.ts
import { SubscriptionTracker } from '../utils/subscription-tracker';

/**
 * DocumentEventsService — handles WebSocket subscriptions for real-time document events.
 *
 * Clients send { service: 'document-events', action: 'subscribe', documentId: '<id>' }
 * to begin receiving document events (comments, reviews, items, workflows) broadcast
 * by social-api via Redis channels `doc-comments:{documentId}` and `doc:{documentId}`.
 *
 * This service ONLY manages subscriptions. Publishing is handled by social-api's
 * BroadcastService which publishes directly to Redis.
 */
class DocumentEventsService {
  messageRouter: any;
  logger: any;
  metricsCollector: any;
  clientChannels: SubscriptionTracker;

  constructor(messageRouter: any, logger: any, metricsCollector: any = null) {
    this.messageRouter = messageRouter;
    this.logger = logger;
    this.metricsCollector = metricsCollector;
    this.clientChannels = new SubscriptionTracker();
  }

  async handleAction(clientId: string, action: string, data: any) {
    try {
      switch (action) {
        case 'subscribe':
          return await this.handleSubscribe(clientId, data);
        case 'unsubscribe':
          return await this.handleUnsubscribe(clientId, data);
        default:
          this.sendError(clientId, `Unknown document-events action: ${action}`);
      }
    } catch (error: any) {
      this.logger.error(`Error handling document-events action ${action} for client ${clientId}:`, error);
      this.sendError(clientId, 'Internal server error');
    }
  }

  async handleSubscribe(clientId: string, { documentId }: { documentId: string }) {
    if (!documentId || typeof documentId !== 'string' || documentId.length === 0 || documentId.length > 100) {
      this.sendError(clientId, 'documentId is required (string, max 100 chars)');
      return;
    }

    const channels = [
      `doc-comments:${documentId}`,
      `doc:${documentId}`,
    ];

    // Subscribe to both channels via message router
    for (const channel of channels) {
      await this.messageRouter.subscribeToChannel(clientId, channel);
    }

    // Track locally for cleanup on disconnect
    for (const channel of channels) {
      this.clientChannels.addSubscription(clientId, channel);
    }

    this.sendToClient(clientId, {
      type: 'document-events',
      action: 'subscribed',
      documentId,
      timestamp: new Date().toISOString(),
    });

    this.logger.info(`Client ${clientId} subscribed to document events for ${documentId}`);
  }

  async handleUnsubscribe(clientId: string, { documentId }: { documentId: string }) {
    if (!documentId) {
      this.sendError(clientId, 'documentId is required');
      return;
    }

    const channels = [
      `doc-comments:${documentId}`,
      `doc:${documentId}`,
    ];

    for (const channel of channels) {
      await this.messageRouter.unsubscribeFromChannel(clientId, channel);
      this.clientChannels.removeSubscription(clientId, channel);
    }

    this.sendToClient(clientId, {
      type: 'document-events',
      action: 'unsubscribed',
      documentId,
      timestamp: new Date().toISOString(),
    });

    this.logger.info(`Client ${clientId} unsubscribed from document events for ${documentId}`);
  }

  async handleDisconnect(clientId: string) {
    const channels = this.clientChannels.removeClient(clientId);
    for (const channelId of channels) {
      try {
        await this.messageRouter.unsubscribeFromChannel(clientId, channelId);
      } catch (error: any) {
        this.logger.error(`Error unsubscribing client ${clientId} from document-events channel ${channelId}:`, error);
      }
    }
    this.logger.debug(`Client ${clientId} disconnected from document-events service`);
  }

  sendToClient(clientId: string, message: any) {
    if (this.messageRouter) {
      this.messageRouter.sendToClient(clientId, message);
    }
  }

  sendError(clientId: string, message: string) {
    this.sendToClient(clientId, {
      type: 'error',
      service: 'document-events',
      message,
      timestamp: new Date().toISOString(),
    });
  }

  getStats() {
    return this.clientChannels.getStats();
  }
}

export = DocumentEventsService;
