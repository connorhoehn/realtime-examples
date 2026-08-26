// NotificationsContext — ONE notification store for the whole app.
//
// `useNotifications()` from @connorhoehn/realtime-modules/client holds its
// list in component-local `useState`. Calling it twice gives you two
// independent stores fed by the same socket: AppLayout had one (the nav
// badge) and MessagesPage had another (the per-thread unread pills).
//
// The consequence was the measured badge bug: opening a thread called
// markAsRead on the MessagesPage store, and the nav badge — a different
// store — never heard about it. It kept counting, 2 → 5 → 30 across a
// session, and only "cleared" when MessagesPage remounted with an empty
// list. The read-state written to localStorage did not help either: it is
// applied to frames as they ARRIVE, so a mark made after arrival never
// reached the other instance.
//
// Mounting the hook once and sharing its value makes markAsRead authoritative
// for every reader of the badge.

import { createContext, useContext } from 'react';
import { useNotifications } from '@connorhoehn/realtime-modules/client';

type NotificationsApi = ReturnType<typeof useNotifications>;

const NotificationsContext = createContext<NotificationsApi | null>(null);

export function NotificationsProvider({ children }: { children: React.ReactNode }) {
  const value = useNotifications();
  return (
    <NotificationsContext.Provider value={value}>{children}</NotificationsContext.Provider>
  );
}

/**
 * The app-wide notification store. Every reader of unread state — the nav
 * badge, the DM thread list — must go through this so a mark-as-read is
 * visible to all of them.
 */
export function useSharedNotifications(): NotificationsApi {
  const ctx = useContext(NotificationsContext);
  if (!ctx) {
    throw new Error('useSharedNotifications must be used inside <NotificationsProvider>');
  }
  return ctx;
}

export default NotificationsProvider;
