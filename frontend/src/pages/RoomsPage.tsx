// frontend/src/pages/RoomsPage.tsx
//
// "Browse all rooms" surface. Lists every persistent hangout room the
// caller can see (active by default; toggle to archived). Each card
// surfaces name + slug + description + active-member count + createdBy
// + lastActiveAt and a "Join" button that punts back into the main
// app with a `?joinRoom=<slug>` query param — AppLayout reads that on
// mount and opens the hangout overlay.
//
// All chrome is from @connorhoehn/ui-components — no inline styles.
// Data via @connorhoehn/realtime-modules/client/hangout-rooms.

import {
  useCallback,
  useEffect,
  useMemo,
  useState,
} from 'react';
import { useNavigate } from 'react-router';
import {
  Button,
  Card,
  EmptyState,
  PageHeader,
  SearchInput,
} from '@connorhoehn/ui-components';
import { HangoutRoomRow } from '@connorhoehn/ui-components/integrations/realtime-modules';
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

export function RoomsPage() {
  // Optional: this page also renders in a chat-only embed with no call stack,
  // where Join falls back to the URL rather than costing the whole page.
  const hangout = useHangoutDomainOptional();
  const { idToken } = useIdentityContext();
  const navigate = useNavigate();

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

  return (
    <div className="flex flex-col h-full bg-[var(--color-surface)] text-[var(--color-text-primary)] overflow-y-auto">
      <div className="px-6 py-5 border-b border-[var(--color-border)]">
        <PageHeader
          title="Rooms"
          description="Persistent hangout rooms. Join one to drop into an ongoing call."
          actions={
            <Button variant="primary" size="sm" onClick={onCreateClick}>
              + New room
            </Button>
          }
        />
        <div className="mt-4 flex flex-col gap-3 md:flex-row md:items-center md:justify-between">
          <div className="flex-1 md:max-w-md">
            <SearchInput
              value={searchInput}
              onChange={setSearchInput}
              onClear={() => setSearchInput('')}
              placeholder="Search rooms..."
              aria-label="Search rooms"
            />
          </div>
          <div className="flex items-center gap-2">
            <label
              htmlFor="rooms-sort"
              className="text-xs text-[var(--color-text-secondary)]"
            >
              Sort
            </label>
            <select
              id="rooms-sort"
              value={sortMode}
              onChange={(e) => setSortMode(e.target.value as SortMode)}
              aria-label="Sort rooms"
              className="text-sm rounded-md border border-[var(--color-border)] bg-[var(--color-surface)] text-[var(--color-text-primary)] px-2 py-1.5 focus:outline-none focus:ring-2 focus:ring-[var(--color-accent)]"
            >
              <option value="recent">Last active</option>
              <option value="alpha">Alphabetical</option>
            </select>
          </div>
        </div>
        <div
          role="tablist"
          aria-label="Room state"
          className="mt-4 inline-flex items-center gap-1 rounded-md border border-[var(--color-border)] p-0.5 bg-[var(--color-surface-2,transparent)]"
        >
          {(['active', 'archived'] as RoomState[]).map((s) => {
            const selected = s === stateTab;
            return (
              <button
                key={s}
                type="button"
                role="tab"
                aria-selected={selected}
                onClick={() => setStateTab(s)}
                className={
                  'text-xs px-3 py-1.5 rounded capitalize transition-colors ' +
                  (selected
                    ? 'bg-[var(--color-accent)] text-white'
                    : 'text-[var(--color-text-secondary)] hover:text-[var(--color-text-primary)]')
                }
              >
                {s}
              </button>
            );
          })}
        </div>
      </div>

      <div className="flex-1 px-6 py-6">
        {error && !isLoading && (
          <div
            role="alert"
            className="mb-4 px-3 py-2 text-sm text-rose-500 bg-rose-500/10 border border-rose-500/30 rounded-md flex items-center justify-between gap-3"
          >
            <span className="truncate">
              Couldn&apos;t load rooms: {error.message}
            </span>
            <button
              type="button"
              onClick={() => void refetch()}
              className="text-rose-400 hover:text-rose-300 underline text-xs"
            >
              Retry
            </button>
          </div>
        )}

        {isLoading && (
          <div
            aria-busy="true"
            aria-live="polite"
            className="grid gap-4 grid-cols-1 md:grid-cols-2 lg:grid-cols-3"
          >
            {[0, 1, 2, 3, 4, 5].map((i) => (
              <div
                key={i}
                aria-hidden="true"
                className="h-44 rounded-lg border border-[var(--color-border)] bg-[var(--color-surface-2,rgba(255,255,255,0.03))] animate-pulse"
              />
            ))}
          </div>
        )}

        {!isLoading && !error && sortedRooms.length === 0 && (
          <EmptyState
            title={searchTerm ? 'No rooms match your search' : `No ${stateTab} rooms`}
            body={
              searchTerm
                ? 'Try a different query or clear the search.'
                : stateTab === 'active'
                  ? 'Create one from the main app to get started.'
                  : 'Archived rooms will show up here after you archive an active one.'
            }
            actionLabel={searchTerm ? 'Clear search' : undefined}
            onAction={searchTerm ? () => setSearchInput('') : undefined}
          />
        )}

        {!isLoading && !error && sortedRooms.length > 0 && (
          <ul
            role="list"
            data-testid="rooms-grid"
            className="grid gap-4 grid-cols-1 md:grid-cols-2 lg:grid-cols-3"
          >
            {sortedRooms.map((room) => (
              <li key={room.slug}>
                <RoomCard room={room} onJoin={() => onJoinClick(room.slug)} />
              </li>
            ))}
          </ul>
        )}
      </div>
    </div>
  );
}

interface RoomCardProps {
  room: Room;
  onJoin: () => void;
}

function RoomCard({ room, onJoin }: RoomCardProps) {
  // Tab+Enter on the card should fall through to the Join button.
  const onCardKeyDown = (e: React.KeyboardEvent<HTMLDivElement>) => {
    if (e.key === 'Enter' || e.key === ' ') {
      // Only handle when the focus is on the card itself, not on the
      // inner button (which fires its own click on Enter/Space).
      if (e.target === e.currentTarget) {
        e.preventDefault();
        onJoin();
      }
    }
  };

  return (
    <Card padding="md" className="h-full flex flex-col">
      <div
        role="group"
        aria-label={`Room ${room.name}`}
        tabIndex={0}
        onKeyDown={onCardKeyDown}
        className="flex-1 flex flex-col gap-3 focus:outline-none focus:ring-2 focus:ring-[var(--color-accent)] rounded-md"
      >
        <div className="flex items-start justify-between gap-3">
          <div className="min-w-0">
            <div className="flex items-center gap-2 min-w-0">
              <span aria-hidden="true" className="text-[var(--color-text-tertiary)] font-semibold">
                #
              </span>
              <h2 className="text-base font-semibold truncate">{room.name}</h2>
            </div>
            <p className="text-xs text-[var(--color-text-tertiary)] mt-0.5 truncate font-mono">
              /r/{room.slug}
            </p>
          </div>
          {room.state === 'archived' && (
            <span className="text-[10px] uppercase tracking-wide font-semibold text-[var(--color-text-tertiary)] border border-[var(--color-border)] rounded px-1.5 py-0.5">
              archived
            </span>
          )}
        </div>

        {room.description ? (
          <p className="text-sm text-[var(--color-text-secondary)] line-clamp-2">
            {room.description}
          </p>
        ) : (
          <p className="text-sm text-[var(--color-text-tertiary)] italic">
            No description
          </p>
        )}

        <div className="mt-auto">
          <HangoutRoomRow
            slug={room.slug}
            name={room.name}
            occupancy={null}
            className="!cursor-default pointer-events-none"
          />
        </div>

        <dl className="grid grid-cols-2 gap-2 text-xs text-[var(--color-text-secondary)]">
          <div className="min-w-0">
            <dt className="text-[var(--color-text-tertiary)]">Created by</dt>
            <dd className="truncate">{room.createdBy || '—'}</dd>
          </div>
          <div className="min-w-0 text-right">
            <dt className="text-[var(--color-text-tertiary)]">Last active</dt>
            <dd className="truncate">{relativeTime(room.lastActiveAt)}</dd>
          </div>
        </dl>

        <div className="pt-2 flex justify-end">
          <Button
            variant="primary"
            size="sm"
            onClick={onJoin}
            disabled={room.state === 'archived'}
          >
            {room.state === 'archived' ? 'Archived' : 'Join'}
          </Button>
        </div>
      </div>
    </Card>
  );
}

export default RoomsPage;
