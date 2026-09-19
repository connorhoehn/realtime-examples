import type {
  WorkGraphClientTransport,
  WorkGraphSocketRequest,
} from './contracts';
import type { WorkGraphApiClient } from './api';

export interface WorkGraphGatewayConnection {
  send(message: Record<string, unknown>): void;
  onMessage(handler: (message: unknown) => void): () => void;
}

function isStreamEnvelope(message: unknown): message is { payload: unknown } {
  if (message === null || typeof message !== 'object' || Array.isArray(message)) return false;
  const value = message as Record<string, unknown>;
  return value.type === 'work-graph' && value.action === 'stream' && 'payload' in value;
}

/**
 * Adapts the existing authenticated gateway socket to the frozen work-graph
 * transport. It never creates a second socket and never puts a credential in
 * the subscription frame or URL.
 */
export function createWorkGraphTransport(
  api: Pick<WorkGraphApiClient, 'getGraph'>,
  gateway: WorkGraphGatewayConnection,
): WorkGraphClientTransport {
  return {
    fetchSnapshot: ({ scope, signal }) => api.getGraph({
      personId: scope.personId,
      day: scope.day,
      timezone: scope.timezone,
    }, signal),
    openWebSocket: (request: WorkGraphSocketRequest) => {
      let closed = false;
      const unsubscribeMessages = gateway.onMessage((message) => {
        if (!closed && isStreamEnvelope(message)) request.onMessage(message.payload);
      });
      const handleGatewayResync = () => {
        if (!closed) request.onClose();
      };
      if (typeof window !== 'undefined') {
        window.addEventListener('websocket:resync', handleGatewayResync);
      }

      try {
        gateway.send({
          service: 'work-graph',
          action: 'subscribe',
          personId: request.scope.personId,
          day: request.scope.day,
          timezone: request.scope.timezone,
          cursor: request.cursor,
          subscriptionGeneration: request.subscriptionGeneration,
        });
      } catch (error) {
        unsubscribeMessages();
        if (typeof window !== 'undefined') {
          window.removeEventListener('websocket:resync', handleGatewayResync);
        }
        request.onError();
        throw error;
      }

      return {
        close() {
          if (closed) return;
          closed = true;
          unsubscribeMessages();
          if (typeof window !== 'undefined') {
            window.removeEventListener('websocket:resync', handleGatewayResync);
          }
          gateway.send({
            service: 'work-graph',
            action: 'unsubscribe',
            subscriptionGeneration: request.subscriptionGeneration,
          });
        },
      };
    },
  };
}
