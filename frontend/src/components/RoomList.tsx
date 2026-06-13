// frontend/src/components/RoomList.tsx
//
// Room list section card — all sub-components co-located as unexported internals.
// Only RoomList is exported. Rooms state is owned by AppLayout (single useRooms instance).
//
// Migrated to @connorhoehn/ui-components composites (Card / Button / Input /
// Select / FormField / Chip / EmptyState / Spinner) + bundled Tailwind tokens.
// Zero inline styles (load-bearing frontend rule).

import { useState } from 'react';
import {
  Button,
  Card,
  Chip,
  EmptyState,
  FormField,
  Input,
  Select,
  Spinner,
  type ChipTone,
} from '@connorhoehn/ui-components';
import type { RoomItem } from '../hooks/useRooms';
import { useFriends } from '../hooks/useFriends';
import type { PublicProfile } from '../hooks/useFriends';

// ---------------------------------------------------------------------------
// Types
// ---------------------------------------------------------------------------

interface RoomListProps {
  idToken: string | null;
  rooms: RoomItem[];
  createRoom: (name: string) => Promise<void>;
  createDM: (peerId: string) => Promise<void>;
  loading: boolean;
  /** Inline-render an error + retry control instead of the empty state when set. */
  error?: string | null;
  onRetry?: () => void;
  onRoomSelect: (room: RoomItem) => void;
  activeRoomId?: string | null;
  compact?: boolean;
}

const ROOM_TYPE_TONE: Record<RoomItem['type'], ChipTone> = {
  standalone: 'purple',
  group: 'info',
  dm: 'success',
};

// ---------------------------------------------------------------------------
// CreateRoomForm (internal)
// ---------------------------------------------------------------------------

interface CreateRoomFormProps {
  onCreate: (name: string) => Promise<void>;
  onDiscard: () => void;
  loading: boolean;
}

function CreateRoomForm({ onCreate, onDiscard, loading }: CreateRoomFormProps) {
  const [name, setName] = useState('');
  const [formError, setFormError] = useState<string | null>(null);

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!name.trim()) return;
    setFormError(null);
    try {
      await onCreate(name.trim());
      setName('');
    } catch (err) {
      setFormError(err instanceof Error ? err.message : 'Failed to create room');
    }
  };

  return (
    <form
      onSubmit={(e) => { void handleSubmit(e); }}
      className="my-2 rounded-md border border-slate-200 bg-slate-50 p-2"
    >
      <FormField label="Room name" error={formError ?? undefined}>
        {(wiring) => (
          <Input
            {...wiring}
            value={name}
            onChange={e => setName(e.target.value.slice(0, 50))}
            placeholder="Room name"
            maxLength={50}
            required
            autoFocus
            size="sm"
          />
        )}
      </FormField>
      <div className="mt-2 flex gap-2">
        <Button type="submit" size="sm" fullWidth disabled={!name.trim() || loading}>
          {loading ? 'Creating…' : 'Create'}
        </Button>
        <Button type="button" size="sm" variant="secondary" onClick={onDiscard}>
          Cancel
        </Button>
      </div>
    </form>
  );
}

// ---------------------------------------------------------------------------
// DMRoomButton (internal)
// ---------------------------------------------------------------------------

interface DMRoomButtonProps {
  onCreateDM: (peerId: string) => Promise<void>;
  loading: boolean;
  friends: PublicProfile[];
}

function DMRoomButton({ onCreateDM, loading, friends }: DMRoomButtonProps) {
  const [peerId, setPeerId] = useState('');
  const [showForm, setShowForm] = useState(false);
  const [formError, setFormError] = useState<string | null>(null);

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!peerId.trim()) return;
    setFormError(null);
    try {
      await onCreateDM(peerId.trim());
      setPeerId('');
      setShowForm(false);
    } catch (err) {
      setFormError(err instanceof Error ? err.message : 'Failed to open DM');
    }
  };

  if (!showForm) {
    return (
      <Button
        variant="ghost"
        size="sm"
        fullWidth
        className="mb-1 justify-start text-indigo-600"
        onClick={() => setShowForm(true)}
      >
        + New DM
      </Button>
    );
  }

  return (
    <form
      onSubmit={(e) => { void handleSubmit(e); }}
      className="my-2 rounded-md border border-slate-200 bg-slate-50 p-2"
    >
      <FormField label="Friend" error={formError ?? undefined}>
        {(wiring) => (
          <Select
            {...wiring}
            value={peerId}
            onChange={e => setPeerId(e.target.value)}
            disabled={friends.length === 0}
            size="sm"
            placeholder={friends.length === 0 ? 'No mutual friends yet' : 'Select a friend…'}
            options={friends.map(f => ({ value: f.userId, label: f.displayName }))}
          />
        )}
      </FormField>
      <div className="mt-2 flex gap-2">
        <Button
          type="submit"
          size="sm"
          fullWidth
          disabled={!peerId.trim() || loading || friends.length === 0}
        >
          Open DM
        </Button>
        <Button type="button" size="sm" variant="secondary" onClick={() => setShowForm(false)}>
          Cancel
        </Button>
      </div>
    </form>
  );
}

// ---------------------------------------------------------------------------
// RoomRow (internal — named RoomRow to avoid conflict with RoomItem type)
// ---------------------------------------------------------------------------

interface RoomRowProps {
  room: RoomItem;
  isActive: boolean;
  onClick: () => void;
}

function RoomRow({ room, isActive, onClick }: RoomRowProps) {
  return (
    <div
      onClick={onClick}
      className={`flex h-14 cursor-pointer items-center border-b border-slate-100 border-l-2 pr-2 ${
        isActive ? 'border-l-indigo-500 bg-slate-100 pl-3' : 'border-l-transparent'
      }`}
    >
      <div className={`flex-1 text-base text-slate-900 ${isActive ? 'font-semibold' : 'font-normal'}`}>
        {room.name}
      </div>
      <Chip tone={ROOM_TYPE_TONE[room.type]} size="sm">{room.type}</Chip>
    </div>
  );
}

// ---------------------------------------------------------------------------
// CompactRoomRow (internal — sidebar style)
// ---------------------------------------------------------------------------

function CompactRoomRow({ room, isActive, onClick }: RoomRowProps) {
  return (
    <button
      onClick={onClick}
      className={`flex w-full cursor-pointer items-center gap-1.5 rounded-md px-2 py-1.5 text-left text-sm ${
        isActive ? 'bg-indigo-50 font-semibold text-indigo-700' : 'font-normal text-slate-700'
      }`}
    >
      <span className={`shrink-0 text-sm ${isActive ? 'text-indigo-600' : 'text-slate-400'}`}>
        {room.type === 'dm' ? '●' : '#'}
      </span>
      <span className="flex-1 truncate">{room.name}</span>
    </button>
  );
}

// ---------------------------------------------------------------------------
// RoomsErrorState (internal)
// ---------------------------------------------------------------------------

interface RoomsErrorStateProps {
  message: string;
  onRetry?: () => void;
  compact?: boolean;
}

function RoomsErrorState({ message, onRetry, compact }: RoomsErrorStateProps) {
  return (
    <div role="alert" className={compact ? 'px-2 py-3' : 'px-4 py-6'}>
      <EmptyState
        title="Couldn't load rooms"
        description={message}
        actionLabel={onRetry ? 'Retry' : undefined}
        onAction={onRetry}
      />
    </div>
  );
}

// ---------------------------------------------------------------------------
// RoomList (exported)
// ---------------------------------------------------------------------------

export function RoomList({ idToken, rooms, createRoom, createDM, loading, error, onRetry, onRoomSelect, activeRoomId, compact }: RoomListProps) {
  const { friends } = useFriends({ idToken });

  const [showCreateForm, setShowCreateForm] = useState(false);

  const handleCreateRoom = async (name: string) => {
    await createRoom(name);
    setShowCreateForm(false);
  };

  if (compact) {
    return (
      <div className="px-2 pt-2">
        <Button
          variant="ghost"
          size="sm"
          fullWidth
          className="justify-start text-indigo-600"
          onClick={() => setShowCreateForm(prev => !prev)}
        >
          + New Room
        </Button>
        {showCreateForm && (
          <CreateRoomForm
            onCreate={handleCreateRoom}
            onDiscard={() => setShowCreateForm(false)}
            loading={loading}
          />
        )}
        <DMRoomButton onCreateDM={createDM} loading={loading} friends={friends} />
        <div>
          {loading && rooms.length === 0 ? (
            <div className="flex items-center justify-center gap-2 p-2 text-xs text-slate-400">
              <Spinner size="sm" /> Loading…
            </div>
          ) : error && rooms.length === 0 ? (
            <RoomsErrorState message={error} onRetry={onRetry} compact />
          ) : rooms.length === 0 ? (
            <div className="px-2 py-3 text-xs text-slate-400">No rooms yet</div>
          ) : (
            rooms.map(room => (
              <CompactRoomRow
                key={room.roomId}
                room={room}
                isActive={room.roomId === activeRoomId}
                onClick={() => onRoomSelect(room)}
              />
            ))
          )}
        </div>
      </div>
    );
  }

  return (
    <Card padding="lg">
      <h2 className="mb-3 text-xs font-semibold uppercase tracking-wide text-slate-500">Rooms</h2>
      <Button fullWidth className="mb-2" onClick={() => setShowCreateForm(prev => !prev)}>
        Create Room
      </Button>
      {showCreateForm && (
        <CreateRoomForm
          onCreate={handleCreateRoom}
          onDiscard={() => setShowCreateForm(false)}
          loading={loading}
        />
      )}
      <DMRoomButton onCreateDM={createDM} loading={loading} friends={friends} />
      <div className="max-h-80 overflow-y-auto">
        {loading && rooms.length === 0 ? (
          <div className="flex items-center justify-center gap-2 p-4 text-slate-500">
            <Spinner size="sm" /> Loading...
          </div>
        ) : error && rooms.length === 0 ? (
          <RoomsErrorState message={error} onRetry={onRetry} />
        ) : rooms.length === 0 ? (
          <EmptyState
            title="No rooms yet"
            description="Create a room or ask to be added."
          />
        ) : (
          rooms.map(room => (
            <RoomRow
              key={room.roomId}
              room={room}
              isActive={room.roomId === activeRoomId}
              onClick={() => onRoomSelect(room)}
            />
          ))
        )}
      </div>
    </Card>
  );
}
