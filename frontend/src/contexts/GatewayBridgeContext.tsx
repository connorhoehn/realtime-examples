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
import { GatewayContext } from '@connorhoehn/realtime-modules/client';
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
  children: ReactNode;
}

export function GatewayBridgeProvider({
  sendMessage,
  onMessage,
  ws,
  children,
}: GatewayBridgeProviderProps) {
  const value = useMemo<GatewayContextValue>(() => {
    return {
      // UseWebSocketReturn surface (from the app's connection).
      connectionState: ws.connectionState as ConnectionState,
      lastError: ws.lastError,
      sessionToken: ws.sessionToken,
      clientId: ws.clientId,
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
    };
  }, [sendMessage, onMessage, ws]);

  return (
    <GatewayContext.Provider value={value}>
      {children}
    </GatewayContext.Provider>
  );
}
