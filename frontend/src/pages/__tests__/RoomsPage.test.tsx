import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { MemoryRouter, useLocation } from 'react-router';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { chooseOptionByLabel, getSelect } from '../../test-utils/listboxSelect';
import type { Room } from '@connorhoehn/realtime-modules/client/hangout-rooms';

const h = vi.hoisted(() => ({
  rooms: [] as unknown[],
  isLoading: false,
  error: null as Error | null,
  refetch: vi.fn(),
  queries: [] as unknown[],
  joinRoomBySlug: vi.fn(),
  hasHangout: true,
}));

vi.mock('@connorhoehn/realtime-modules/client/hangout-rooms', () => ({
  useHangoutRooms: ({ query }: { query: unknown }) => {
    h.queries.push(query);
    return { rooms: h.rooms, isLoading: h.isLoading, error: h.error, refetch: h.refetch };
  },
}));
vi.mock('../../contexts/IdentityContext', () => ({
  useIdentityContext: () => ({ idToken: 't', userId: 'dev-eve', displayName: 'Eve' }),
}));
vi.mock('../../providers/HangoutDomainProvider', () => ({
  useHangoutDomainOptional: () => (h.hasHangout ? { joinRoomBySlug: h.joinRoomBySlug } : null),
}));

import { RoomsPage } from '../RoomsPage';

const room = (over: Partial<Room>): Room => ({
  slug: 'design',
  name: 'Design',
  state: 'active',
  createdBy: 'dev-alice',
  lastActiveAt: new Date(Date.now() - 5 * 60_000).toISOString(),
  ...over,
} as Room);

const Where = () => {
  const { pathname, search } = useLocation();
  return <output data-testid="where">{pathname + search}</output>;
};
const renderPage = () =>
  render(<MemoryRouter initialEntries={['/rooms']}><RoomsPage /><Where /></MemoryRouter>);
const names = () =>
  within(screen.getByRole('table', { name: 'Rooms' })).getAllByRole('row').slice(1)
    .map((row) => within(row).getAllByRole('cell')[0].textContent);

beforeEach(() => {
  h.rooms = [
    room({ slug: 'design', name: 'Design', description: 'Weekly crit' }),
    room({ slug: 'alpha', name: 'Alpha', lastActiveAt: new Date(Date.now() - 3 * 3_600_000).toISOString() }),
  ];
  h.isLoading = false;
  h.error = null;
  h.refetch = vi.fn();
  h.joinRoomBySlug = vi.fn();
  h.queries = [];
  h.hasHangout = true;
});
afterEach(() => { cleanup(); vi.useRealTimers(); });

describe('RoomsPage', () => {
  it('lists each room with its address, description, creator and last activity', () => {
    renderPage();
    expect(screen.getByRole('heading', { name: 'Rooms' })).toBeInTheDocument();
    const row = screen.getByText('Design').closest('tr')!;
    for (const text of ['/r/design', 'Weekly crit', 'dev-alice', '5m ago']) {
      expect(row).toHaveTextContent(text);
    }
    expect(screen.getByText('Alpha').closest('tr')).toHaveTextContent('No description');
  });

  it('orders by last activity, or by name when asked', () => {
    renderPage();
    expect(names()).toEqual(['Design', 'Alpha']);
    chooseOptionByLabel(getSelect('Sort rooms'), 'Alphabetical');
    expect(names()).toEqual(['Alpha', 'Design']);
  });

  it('joins the room directly', () => {
    renderPage();
    fireEvent.click(screen.getByRole('button', { name: 'Join Design' }));
    expect(h.joinRoomBySlug).toHaveBeenCalledWith('design');
    expect(screen.getByTestId('where')).toHaveTextContent('/rooms');
  });

  it('joins through the URL when there is no call stack on the page', () => {
    h.hasHangout = false;
    renderPage();
    fireEvent.click(screen.getByRole('button', { name: 'Join Design' }));
    expect(screen.getByTestId('where')).toHaveTextContent('/?joinRoom=design');
  });

  it('asks for archived rooms, which cannot be joined', () => {
    h.rooms = [room({ slug: 'old', name: 'Old', state: 'archived' })];
    renderPage();
    h.refetch.mockClear();
    fireEvent.click(screen.getByText('Archived', { selector: '[aria-label="Room state"] *' }));
    expect(h.queries.at(-1)).toEqual({ state: 'archived' });
    expect(h.refetch).toHaveBeenCalledTimes(1);
    expect(screen.getByRole('button', { name: 'Old is archived' })).toBeDisabled();
  });

  it('searches on the server once typing stops, and can clear the search', () => {
    vi.useFakeTimers();
    h.rooms = [];
    renderPage();
    h.refetch.mockClear();
    const box = screen.getByPlaceholderText('Search rooms...');
    fireEvent.change(box, { target: { value: ' crit ' } });
    expect(h.refetch).not.toHaveBeenCalled();
    act(() => { vi.advanceTimersByTime(300); });
    expect(h.queries.at(-1)).toEqual({ state: 'active', q: 'crit' });
    expect(h.refetch).toHaveBeenCalledTimes(1);
    expect(screen.getByText('No rooms match your search')).toBeInTheDocument();

    const clear = screen.getAllByRole('button', { name: 'Clear search' }).at(-1)!;
    fireEvent.click(clear);
    act(() => { vi.advanceTimersByTime(300); });
    expect(h.queries.at(-1)).toEqual({ state: 'active' });
    expect(screen.getByText('No active rooms')).toBeInTheDocument();
  });

  it('says why the list failed and tries again', () => {
    h.rooms = [];
    h.error = new Error('HTTP 503');
    renderPage();
    expect(screen.getByText(/Couldn't load rooms: HTTP 503/)).toBeInTheDocument();
    h.refetch.mockClear();
    fireEvent.click(screen.getByRole('button', { name: /retry|try again/i }));
    expect(h.refetch).toHaveBeenCalledTimes(1);
  });

  it('does not show an empty list while loading', () => {
    h.rooms = [];
    h.isLoading = true;
    renderPage();
    expect(screen.queryByText('No active rooms')).toBeNull();
  });

  it('sends a new room to the create control', () => {
    renderPage();
    fireEvent.click(screen.getByRole('button', { name: '+ New room' }));
    expect(screen.getByTestId('where')).toHaveTextContent('/?createRoom=1');
  });
});
