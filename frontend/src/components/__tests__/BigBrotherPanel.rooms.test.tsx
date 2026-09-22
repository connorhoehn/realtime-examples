// frontend/src/components/__tests__/BigBrotherPanel.rooms.test.tsx
//
// Regression test for the /dashboard route: BigBrotherPanel used to be
// mounted with `rooms={[]}` hard-coded (App.tsx), so the panel's rooms
// table never showed real data no matter how many rooms existed. App.tsx
// now feeds it `useRooms()`'s `RoomItem[]` — this pins the mapping from
// that shape onto the table (and the empty state it falls back to).

import { describe, test, expect } from 'vitest';
import { render, screen } from '@testing-library/react';
import { BigBrotherPanel } from '../BigBrotherPanel';
import { PresenceProvider } from '../../contexts/PresenceContext';
import type { RoomItem } from '../../hooks/useRooms';

function renderPanel(rooms: RoomItem[]) {
  return render(
    <PresenceProvider
      value={{
        presenceUsers: [],
        presenceSessions: [],
        currentClientId: null,
        currentUserId: null,
        setTyping: () => {},
      }}
    >
      <BigBrotherPanel rooms={rooms} activityEvents={[]} activityIsLive={false} />
    </PresenceProvider>,
  );
}

const room: RoomItem = {
  roomId: 'room-1',
  channelId: 'room:general',
  slug: 'general',
  name: 'General',
  type: 'standalone',
  ownerId: 'user-1',
  createdAt: '2026-09-20T12:00:00.000Z',
};

describe('BigBrotherPanel rooms mapping', () => {
  test('renders real rooms in the table, not the empty state', () => {
    renderPanel([room]);

    expect(screen.queryByText('No rooms yet')).not.toBeInTheDocument();
    expect(screen.getByText('General')).toBeInTheDocument();
    expect(screen.getByText('standalone')).toBeInTheDocument();
    expect(screen.getByText('2026-09-20')).toBeInTheDocument();
    // KPI + section chip both echo the count.
    expect(screen.getAllByText('1')).toHaveLength(2);
  });

  test('keeps the honest empty state when there are no rooms', () => {
    renderPanel([]);

    expect(screen.getByText('No rooms yet')).toBeInTheDocument();
    expect(screen.queryByRole('table')).not.toBeInTheDocument();
  });
});
