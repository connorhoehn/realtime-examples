// frontend/src/pages/RoomsPage.tsx
//
// "Browse all rooms" surface. Lists every persistent hangout room the
// caller can see (active by default; toggle to archived). Each row shows
// the name, slug, description, creator and last activity, with a "Join"
// button that joins the room through HangoutDomainProvider.
//
// The page is the library's CollectionPage template with its DataTable body.
// Data via @connorhoehn/realtime-modules/client/hangout-rooms.

import {
  useCallback,
  useEffect,
  useMemo,
  useState,
} from 'react';
import { useNavigateWithIdentity } from '../utils/devIdentityLink';
import {
  Button,
  CollectionPage,
  SegmentedControl,
  Select,
  T,
  type DataTableColumn,
} from '@connorhoehn/ui-components/shared';
import {
  useHangoutRooms,
  type ListRoomsQuery,
  type Room,
  type RoomState,
} from '@connorhoehn/realtime-modules/client/hangout-rooms';
import { useIdentityContext } from '../contexts/IdentityContext';
import { useHangoutDomainOptional } from '../providers/HangoutDomainProvider';
import { PLATFORM_API_URL } from '../utils/platformApi';

// The platform-api `?q=<text>` filter is being added in parallel by
// another agent. Until the type ships in realtime-modules' public
// `ListRoomsQuery`, we widen the local query shape so the field
// round-trips through `useHangoutRooms({ query })`.
type ListRoomsQueryWithSearch = ListRoomsQuery & { q?: string };

type SortMode = 'recent' | 'alpha';

const SEARCH_DEBOUNCE_MS = 300;

const STATE_OPTIONS: Array<{ value: RoomState; label: string }> = [
  { value: 'active', label: 'Active' },
  { value: 'archived', label: 'Archived' },
];

const SORT_OPTIONS: Array<{ value: SortMode; label: string }> = [
  { value: 'recent', label: 'Last active' },
  { value: 'alpha', label: 'Alphabetical' },
];

function relativeTime(iso: string | undefined): string {
  if (!iso) return '—';
  const then = new Date(iso).getTime();
  if (Number.isNaN(then)) return '—';
  const deltaSec = Math.max(0, Math.floor((Date.now() - then) / 1000));
  if (deltaSec < 60) return `${deltaSec}s ago`;
  const min = Math.floor(deltaSec / 60);
  if (min < 60) return `${min}m ago`;
  const hr = Math.floor(min / 60);
  if (hr < 24) return `${hr}h ago`;
  const day = Math.floor(hr / 24);
  if (day < 30) return `${day}d ago`;
  const month = Math.floor(day / 30);
  if (month < 12) return `${month}mo ago`;
  const yr = Math.floor(day / 365);
  return `${yr}y ago`;
}

const ROOM_COLUMNS: DataTableColumn<Room>[] = [
  {
    key: 'name',
    header: 'Room',
    render: (room) => <T weight="medium">{room.name}</T>,
    getFilterText: (room) => room.name,
    truncate: true,
  },
  {
    key: 'slug',
    header: 'Address',
    render: (room) => <T tone="secondary">/r/{room.slug}</T>,
    getFilterText: (room) => `/r/${room.slug}`,
    truncate: true,
  },
  {
    key: 'description',
    header: 'Description',
    render: (room) => <T tone="secondary">{room.description || 'No description'}</T>,
    getFilterText: (room) => room.description ?? '',
    truncate: true,
    width: '35%',
  },
  {
    key: 'createdBy',
    header: 'Created by',
    render: (room) => room.createdBy || '—',
    getFilterText: (room) => room.createdBy ?? '',
    truncate: true,
  },
  {
    key: 'lastActiveAt',
    header: 'Last active',
    render: (room) => relativeTime(room.lastActiveAt),
  },
];

export function RoomsPage() {
  // Optional: this page also renders in a chat-only embed with no call stack,
  // where Join falls back to the URL rather than costing the whole page.
  const hangout = useHangoutDomainOptional();
  const { idToken } = useIdentityContext();
  const navigate = useNavigateWithIdentity();

  const [searchInput, setSearchInput] = useState('');
  const [searchTerm, setSearchTerm] = useState('');
  const [stateTab, setStateTab] = useState<RoomState>('active');
  const [sortMode, setSortMode] = useState<SortMode>('recent');

  // Debounce the search input → searchTerm (re-fetch trigger).
  useEffect(() => {
    const handle = window.setTimeout(() => {
      setSearchTerm(searchInput.trim());
    }, SEARCH_DEBOUNCE_MS);
    return () => window.clearTimeout(handle);
  }, [searchInput]);

  // Build the ListRoomsQuery for useHangoutRooms. Re-fetch happens on
  // baseUrl/getAuthToken change — to force a fresh list when filters
  // change, we drive the query via `refetch()` below.
  const query: ListRoomsQueryWithSearch = useMemo(
    () => ({
      state: stateTab,
      ...(searchTerm ? { q: searchTerm } : {}),
    }),
    [stateTab, searchTerm],
  );

  const {
    rooms,
    isLoading,
    error,
    refetch,
  } = useHangoutRooms({
    baseUrl: PLATFORM_API_URL,
    getAuthToken: () => idToken ?? '',
    query: query as ListRoomsQuery,
  });

  // The hook reads the query lazily off a ref; re-fetch when the
  // user-facing filter values change so the server applies them.
  useEffect(() => {
    void refetch();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [stateTab, searchTerm]);

  const sortedRooms = useMemo<Room[]>(() => {
    const list = [...rooms];
    if (sortMode === 'alpha') {
      list.sort((a, b) => a.name.localeCompare(b.name));
    } else {
      list.sort((a, b) => {
        const at = new Date(a.lastActiveAt).getTime();
        const bt = new Date(b.lastActiveAt).getTime();
        return (Number.isNaN(bt) ? 0 : bt) - (Number.isNaN(at) ? 0 : at);
      });
    }
    return list;
  }, [rooms, sortMode]);

  // Join the room directly rather than routing the intent through a URL.
  //
  // This used to `navigate('/?joinRoom=<slug>')` and let an effect in
  // HangoutDomainProvider pick the param back up. It never fired: `/`
  // redirects to `/previews`, and the redirect strips the query string
  // before the effect reads it — so clicking Join made ZERO API calls and
  // silently did nothing. Verified 2026-09-05 from the network log.
  //
  // A URL is the right carrier for a link someone PASTES (that path still
  // works, and the share link still produces one). It is the wrong carrier
  // for a button on a page that can already reach the domain function.
  const onJoinClick = useCallback(
    (slug: string) => {
      if (hangout) {
        hangout.joinRoomBySlug(slug);
        return;
      }
      // No hangout provider (chat-only embed): fall back to the URL, which is
      // at least honest about needing a page that has one.
      navigate(`/?joinRoom=${encodeURIComponent(slug)}`);
    },
    [hangout, navigate],
  );

  const onCreateClick = useCallback(() => {
    // The sidebar HangoutRoomsSection owns the create dialog. Sending
    // the user back to the app surfaces the existing + control.
    navigate('/?createRoom=1');
  }, [navigate]);

  const clearSearch = useCallback(() => setSearchInput(''), []);

  return (
    <CollectionPage<Room>
      gutter="page"
      className="h-full overflow-y-auto"
      title="Rooms"
      description="Persistent hangout rooms. Join one to drop into an ongoing call."
      headerActions={
        <Button variant="primary" size="sm" onClick={onCreateClick}>
          + New room
        </Button>
      }
      toolbarPlacement="band"
      toolbar={{
        label: 'Room filters',
        search: {
          value: searchInput,
          onChange: setSearchInput,
          placeholder: 'Search rooms...',
          'aria-label': 'Search rooms',
          collapsible: false,
        },
        children: (
          <>
            <SegmentedControl
              aria-label="Room state"
              size="sm"
              value={stateTab}
              onChange={(value) => setStateTab(value as RoomState)}
              options={STATE_OPTIONS}
            />
            <Select
              id="rooms-sort"
              size="sm"
              value={sortMode}
              onChange={(e) => setSortMode(e.target.value as SortMode)}
              aria-label="Sort rooms"
              options={SORT_OPTIONS}
            />
          </>
        ),
      }}
      loading={isLoading}
      error={error && !isLoading ? `Couldn't load rooms: ${error.message}` : undefined}
      onRetry={() => void refetch()}
      empty={{
        title: searchTerm ? 'No rooms match your search' : `No ${stateTab} rooms`,
        description: searchTerm
          ? 'Try a different query or clear the search.'
          : stateTab === 'active'
            ? 'Create one from the main app to get started.'
            : 'Archived rooms will show up here after you archive an active one.',
        action: searchTerm ? (
          <Button variant="secondary" size="sm" onClick={clearSearch}>
            Clear search
          </Button>
        ) : undefined,
      }}
      table={{
        'aria-label': 'Rooms',
        data: sortedRooms,
        columns: ROOM_COLUMNS,
        keyField: (room) => room.slug,
        staticRows: 'A room opens with its Join button',
        narrow: true,
        rowActionsHeader: 'Join',
        rowActionsHeaderHidden: true,
        rowActions: (room) => (
          <Button
            variant="primary"
            size="sm"
            onClick={() => onJoinClick(room.slug)}
            disabled={room.state === 'archived'}
            aria-label={room.state === 'archived' ? `${room.name} is archived` : `Join ${room.name}`}
          >
            {room.state === 'archived' ? 'Archived' : 'Join'}
          </Button>
        ),
      }}
    />
  );
}

export default RoomsPage;
