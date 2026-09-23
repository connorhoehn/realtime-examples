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
    // `activity` is present only when the caller opted into schemaVersion 2.
    // Passing it straight through is what turns the v2 layer on; dropping it
    // silently is how the host spent a release rendering the v1 fallback
    // against a server that was already answering v2.
    fetchSnapshot: ({ scope, signal, activity }) => api.getGraph({
      personId: scope.personId,
      day: scope.day,
      timezone: scope.timezone,
    }, signal, undefined, activity),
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
          // NFR #109: a refused snapshot waits without a cursor; the gateway
          // answers `reset-required` / `access-restored` when access is back.
          ...(request.awaitAccess === 1 ? { awaitAccess: 1 } : { cursor: request.cursor }),
          subscriptionGeneration: request.subscriptionGeneration,
          // The gateway validates that this window lies inside the person's
          // own local day, so it is sent exactly as the snapshot asked for it
          // rather than recomputed here from a second clock.
          ...(request.activity
            ? {
              schemaVersion: request.activity.schemaVersion,
              view: {
                windowStart: request.activity.windowStart,
                windowEnd: request.activity.windowEnd,
                mode: request.activity.mode,
              },
              // The hook applies keyed view patches (realtime-modules 0.83,
              // NFR #66); without this the gateway sends the whole ~70 KB view.
              ...(request.viewPatch === 1 ? { viewPatch: 1 } : {}),
              // NFR #85: the snapshot view this stream starts from; the
              // gateway patches the first frame against it once proven.
              ...(request.viewPatch === 1 && request.baseViewHash ? { baseViewHash: request.baseViewHash } : {}),
            }
            : {}),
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
