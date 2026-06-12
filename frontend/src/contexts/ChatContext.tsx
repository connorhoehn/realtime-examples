// frontend/src/contexts/ChatContext.tsx
//
// Provides chat messages + send to the tree, fed by the chat adapter (which
// rides the library useChat via GatewayContext). Mount <ChatBridge> inside a
// <GatewayBridgeProvider> so the adapter's library hook has context.

import { createContext, useContext } from 'react';
import type { ReactNode } from 'react';
import { useChat } from '../hooks/useChat';
import type { ChatMessage, UseChatOptions } from '../hooks/useChat';

// ---------------------------------------------------------------------------
// Types
// ---------------------------------------------------------------------------

export interface ChatContextValue {
  messages: ChatMessage[];
  send: (content: string) => void;
}

// ---------------------------------------------------------------------------
// Context
// ---------------------------------------------------------------------------

const ChatContext = createContext<ChatContextValue | null>(null);

// ---------------------------------------------------------------------------
// Bridge
// ---------------------------------------------------------------------------

export function ChatBridge({
  options,
  children,
}: {
  options: UseChatOptions;
  children: ReactNode;
}) {
  const { messages, send } = useChat(options);
  return (
    <ChatContext.Provider value={{ messages, send }}>
      {children}
    </ChatContext.Provider>
  );
}

// ---------------------------------------------------------------------------
// Consumer hook
// ---------------------------------------------------------------------------

export function useChatContext(): ChatContextValue {
  const ctx = useContext(ChatContext);
  if (!ctx) {
    throw new Error('useChatContext must be used within a <ChatBridge>');
  }
  return ctx;
}
