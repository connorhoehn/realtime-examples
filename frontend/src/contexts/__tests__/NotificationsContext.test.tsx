// The other half of the unread-badge bug: two stores, not one.
//
// AppLayout (nav badge) and MessagesPage (thread pills) each called
// useNotifications(), which keeps its list in component-local state. Marking
// a notification read in one instance was invisible to the other, so the nav
// badge kept counting — 2 → 5 → 30 over a session — no matter what the thread
// list did. One provider, one store, one answer.

import { render, screen, fireEvent } from '@testing-library/react';
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { useState } from 'react';

// A fake of the library hook: each call creates a SEPARATE store, exactly
// like the real one. That is the property under test.
const instances = vi.fn();
vi.mock('@connorhoehn/realtime-modules/client', () => ({
  useNotifications: () => {
    instances();
    const [notifications, setNotifications] = useState([
      { id: 'n1', type: 'chat', read: false },
      { id: 'n2', type: 'chat', read: false },
    ]);
    return {
      notifications,
      unreadCount: notifications.filter((n) => !n.read).length,
      markAsRead: (id: string) =>
        setNotifications((prev) => prev.map((n) => (n.id === id ? { ...n, read: true } : n))),
      markAllRead: () => {},
      remove: () => {},
      clearAll: () => {},
    };
  },
}));

import { NotificationsProvider, useSharedNotifications } from '../NotificationsContext';

/** Stands in for AppLayout's nav badge. */
function Badge() {
  const { notifications } = useSharedNotifications();
  return <span data-testid="badge">{notifications.filter((n) => !n.read).length}</span>;
}

/** Stands in for MessagesPage clearing a thread. */
function Reader() {
  const { markAsRead } = useSharedNotifications();
  return (
    <button data-testid="read-n1" onClick={() => markAsRead('n1')}>
      read
    </button>
  );
}

describe('NotificationsProvider', () => {
  beforeEach(() => instances.mockClear());

  it('mounts the underlying store exactly once no matter how many consumers read it', () => {
    render(
      <NotificationsProvider>
        <Badge />
        <Reader />
        <Badge />
      </NotificationsProvider>,
    );
    expect(instances).toHaveBeenCalledTimes(1);
  });

  it('a mark-as-read in one consumer is visible to the badge in another', () => {
    render(
      <NotificationsProvider>
        <Badge />
        <Reader />
      </NotificationsProvider>,
    );
    expect(screen.getByTestId('badge')).toHaveTextContent('2');

    fireEvent.click(screen.getByTestId('read-n1'));

    expect(screen.getByTestId('badge')).toHaveTextContent('1');
  });

  it('refuses to run outside the provider rather than silently forking the store', () => {
    const spy = vi.spyOn(console, 'error').mockImplementation(() => {});
    expect(() => render(<Badge />)).toThrow(/NotificationsProvider/);
    spy.mockRestore();
  });
});
