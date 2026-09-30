// frontend/src/contexts/GatewayBridgeContext.tsx
//
// Bridges the gateway frontend's in-tree WebSocket connection onto the
// @connorhoehn/realtime-modules library GatewayContext, so the library's
// context-coupled feature hooks (usePresence, useChat, …) can ride the
// EXISTING socket instead of opening a second one via GatewaySocketProvider.
//
// The library hooks only read `send` + `onMessage` off GatewayContext; the
// remaining UseWebSocketHookReturn fields are satisfied from the app's
// wsReturn (UseWebSocketReturn). subscribe / unsubscribe / publish are not
// consumed by usePresence/useChat — they are derived thinly from sendMessage
// so the GatewayContextValue contract is structurally complete.

import { useMemo } from 'react';
import type { ReactNode } from 'react';
import { GatewayContext, createGatewayRest, httpBaseFromSocketUrl } from '@connorhoehn/realtime-modules/client';
import type { GatewayContextValue } from '@connorhoehn/realtime-modules/client';
import type { ConnectionState, GatewayMessage } from '../types/gateway';
import type { UseWebSocketReturn } from '../hooks/useWebSocket';

export interface GatewayBridgeProviderProps {
  /** The app's logged send wrapper — routed to GatewayContext.send. */
  sendMessage: (msg: Record<string, unknown>) => void;
  /** The app's message-bus registrar — routed to GatewayContext.onMessage. */
  onMessage: (handler: (msg: GatewayMessage) => void) => () => void;
  /** The app's useWebSocket return — supplies connectionState / clientId / etc. */
  ws: UseWebSocketReturn;
  /**
   * The socket URL, used to derive the gateway's REST origin.
   *
   * Load-bearing, and easy to miss: riding the app's existing socket means
   * GatewaySocketProvider — which builds this shim by default — is never
   * mounted. Without it the capability hooks find nothing to ask, take their
   * optimistic fallback and report every capability enabled, so a
   * capability-gated surface renders every view whether or not the gateway
   * provisions it. The gate is complete on both sides and never fires.
   */
  wsUrl?: string;
  /** Bearer token for the REST calls, when the deployment authenticates them. */
  idToken?: string | null;
  children: ReactNode;
}

export function GatewayBridgeProvider({
  sendMessage,
  onMessage,
  ws,
  wsUrl,
  idToken,
  children,
}: GatewayBridgeProviderProps) {
  const rest = useMemo(
    () => (wsUrl ? createGatewayRest(wsUrl, idToken ?? undefined) : null),
    [wsUrl, idToken],
  );

  const value = useMemo<GatewayContextValue>(() => {
    return {
      // UseWebSocketReturn surface (from the app's connection).
      connectionState: ws.connectionState as ConnectionState,
      lastError: ws.lastError,
      sessionToken: ws.sessionToken,
      clientId: ws.clientId,
      // Library hooks resubscribe per epoch; without it a subscribe sent
      // before the socket opened was lost for the life of the page.
      sessionEpoch: ws.sessionEpoch,
      currentChannel: ws.currentChannel,
      switchChannel: ws.switchChannel,
      sendMessage: ws.sendMessage,
      disconnect: ws.disconnect,
      reconnect: ws.reconnect,
      // UseWebSocketHookReturn additions the library context expects.
      send: sendMessage,
      subscribe: (channel: string) =>
        sendMessage({ service: 'subscribe', action: 'subscribe', channel }),
      unsubscribe: (channel: string) =>
        sendMessage({ service: 'subscribe', action: 'unsubscribe', channel }),
      publish: (channel: string, frame: Record<string, unknown>) =>
        sendMessage({ ...frame, channel }),
      // Post-init message bus for child feature hooks.
      onMessage,
      // The non-socket half: capability resolution.
      rest,
      // Where a root-relative upload URL (`/api/uploads/<id>`, which is what
      // the gateway issues) resolves, and the origin the upload bearer is
      // scoped to. Without it useFileUpload has no base, `new URL()` throws
      // "Invalid URL" before the PUT goes out, and every attachment send
      // failed — the composer only said "Unable to send".
      httpBase: wsUrl ? httpBaseFromSocketUrl(wsUrl) : null,
      // And the half that is neither socket nor REST: file bytes.
      //
      // An upload PUTs to the gateway's own HTTP surface, which checks that
      // the caller is the user who requested the upload id. Riding the app's
      // existing socket means GatewaySocketProvider — the thing that normally
      // puts the token on the context — is never mounted, so without this the
      // PUT went out unauthenticated and came back 403 with the bytes
      // discarded.
      ...(idToken ? { authToken: idToken } : {}),
    };
  }, [sendMessage, onMessage, ws, rest, idToken, wsUrl]);

  return (
    <GatewayContext.Provider value={value}>
      {children}
    </GatewayContext.Provider>
  );
}
