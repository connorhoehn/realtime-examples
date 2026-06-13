// frontend/src/components/GroupPanel.tsx
//
// Group management panel. Supports compact mode for narrow sidebar rendering.
//
// Migrated to @connorhoehn/ui-components composites (Card / Button / Input /
// FormField / Chip / Avatar / AvatarGroup / Switch / EmptyState) + bundled
// Tailwind tokens. Zero inline styles (load-bearing frontend rule).

import { useState } from 'react';
import {
  Avatar,
  AvatarGroup,
  Button,
  Card,
  Chip,
  EmptyState,
  FormField,
  Input,
  Switch,
  type ChipTone,
} from '@connorhoehn/ui-components';
import { useGroups } from '../hooks/useGroups';
import type { GroupItem, MemberItem } from '../hooks/useGroups';
import type { RoomItem } from '../hooks/useRooms';

// ---------------------------------------------------------------------------
// Types
// ---------------------------------------------------------------------------

interface GroupPanelProps {
  idToken: string | null;
  rooms: RoomItem[];
  createGroupRoom: (groupId: string, name: string) => Promise<void>;
  onRoomSelect?: (room: RoomItem) => void;
  roomsLoading: boolean;
  compact?: boolean;
}

const ROLE_TONE: Record<'owner' | 'admin' | 'member', ChipTone> = {
  owner: 'success',
  admin: 'info',
  member: 'neutral',
};

// ---------------------------------------------------------------------------
// CompactGroupRow (sidebar-friendly)
// ---------------------------------------------------------------------------

function CompactGroupRow({ group, isSelected, onClick }: {
  group: GroupItem;
  isSelected: boolean;
  onClick: () => void;
}) {
  return (
    <button
      onClick={onClick}
      className={`flex w-full cursor-pointer items-center gap-1.5 rounded-md px-2 py-1.5 text-left text-sm ${
        isSelected ? 'bg-indigo-50 font-semibold text-indigo-700' : 'font-normal text-slate-700'
      }`}
    >
      <span className={`shrink-0 text-xs ${isSelected ? 'text-indigo-600' : 'text-slate-400'}`}>
        {group.visibility === 'private' ? '🔒' : '👥'}
      </span>
      <span className="flex-1 truncate">{group.name}</span>
    </button>
  );
}

// ---------------------------------------------------------------------------
// CompactCreateGroupForm
// ---------------------------------------------------------------------------

function CompactCreateGroupForm({ onCreate, onDiscard, loading }: {
  onCreate: (name: string, description?: string, visibility?: 'public' | 'private') => Promise<void>;
  onDiscard: () => void;
  loading: boolean;
}) {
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
      setFormError(err instanceof Error ? err.message : 'Failed to create group');
    }
  };

  return (
    <form
      onSubmit={(e) => { void handleSubmit(e); }}
      className="my-2 rounded-md border border-slate-200 bg-slate-50 p-2"
    >
      <FormField label="Group name" error={formError ?? undefined}>
        {(wiring) => (
          <Input
            {...wiring}
            value={name}
            onChange={e => setName(e.target.value.slice(0, 50))}
            placeholder="Group name"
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
// CompactGroupDetail (shown below groups list in sidebar when selected)
// ---------------------------------------------------------------------------

function CompactGroupDetail({ group, members, rooms, groupId, currentUserId, createGroupRoom, onRoomSelect, inviteUser, loading }: {
  group: GroupItem;
  members: MemberItem[];
  rooms: RoomItem[];
  groupId: string;
  currentUserId: string | null;
  createGroupRoom: (groupId: string, name: string) => Promise<void>;
  onRoomSelect?: (room: RoomItem) => void;
  inviteUser: (groupId: string, userId: string) => Promise<void>;
  loading: boolean;
}) {
  const [showInvite, setShowInvite] = useState(false);
  const [inviteId, setInviteId] = useState('');
  const [showCreateRoom, setShowCreateRoom] = useState(false);
  const [roomName, setRoomName] = useState('');

  const isOwner = group.ownerId === currentUserId;
  const groupRooms = rooms.filter(r => r.groupId === groupId);

  const handleInvite = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!inviteId.trim()) return;
    await inviteUser(groupId, inviteId.trim());
    setInviteId('');
    setShowInvite(false);
  };

  const handleCreateRoom = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!roomName.trim()) return;
    await createGroupRoom(groupId, roomName.trim());
    setRoomName('');
    setShowCreateRoom(false);
  };

  return (
    <div className="mt-1 border-t border-slate-200 px-2 pb-2 pt-1">
      {/* Members count + invite */}
      <div className="mb-1 flex items-center justify-between">
        <span className="text-xs font-semibold uppercase tracking-wide text-slate-500">
          Members ({members.length})
        </span>
        {isOwner && (
          <Button variant="ghost" size="sm" className="px-0 text-indigo-600" onClick={() => setShowInvite(v => !v)}>
            + Invite
          </Button>
        )}
      </div>

      {showInvite && (
        <form onSubmit={(e) => { void handleInvite(e); }} className="mb-1.5 flex gap-1">
          <Input
            value={inviteId}
            onChange={e => setInviteId(e.target.value)}
            placeholder="User ID"
            size="sm"
            className="flex-1"
          />
          <Button type="submit" size="sm" disabled={!inviteId.trim()}>
            Invite
          </Button>
        </form>
      )}

      {/* Member avatars row */}
      <div className="mb-2">
        {members.length > 0 && (
          <AvatarGroup
            names={members.map(m => m.displayName ?? m.userId)}
            maxVisible={8}
            size={24}
          />
        )}
      </div>

      {/* Group rooms */}
      <div className="mb-1 flex items-center justify-between">
        <span className="text-xs font-semibold uppercase tracking-wide text-slate-500">
          Rooms ({groupRooms.length})
        </span>
        {isOwner && (
          <Button variant="ghost" size="sm" className="px-0 text-indigo-600" onClick={() => setShowCreateRoom(v => !v)}>
            + Room
          </Button>
        )}
      </div>

      {showCreateRoom && (
        <form onSubmit={(e) => { void handleCreateRoom(e); }} className="mb-1.5 flex gap-1">
          <Input
            value={roomName}
            onChange={e => setRoomName(e.target.value.slice(0, 50))}
            placeholder="Room name"
            size="sm"
            className="flex-1"
          />
          <Button type="submit" size="sm" disabled={!roomName.trim() || loading}>
            Create
          </Button>
        </form>
      )}

      {groupRooms.map(room => (
        <button
          key={room.roomId}
          onClick={() => onRoomSelect?.(room)}
          className="flex w-full cursor-pointer items-center gap-1.5 rounded-md px-2 py-1.5 text-left text-sm text-slate-700"
        >
          <span className="text-xs text-slate-400">#</span>
          <span className="truncate">{room.name}</span>
        </button>
      ))}
    </div>
  );
}

// ---------------------------------------------------------------------------
// Full-size components (for non-compact usage)
// ---------------------------------------------------------------------------

function CreateGroupForm({ onCreate, onDiscard, loading }: {
  onCreate: (name: string, description?: string, visibility?: 'public' | 'private') => Promise<void>;
  onDiscard: () => void;
  loading: boolean;
}) {
  const [name, setName] = useState('');
  const [visibility, setVisibility] = useState<'public' | 'private'>('public');
  const [formError, setFormError] = useState<string | null>(null);

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!name.trim()) return;
    setFormError(null);
    try {
      await onCreate(name.trim(), undefined, visibility);
    } catch (err) {
      setFormError(err instanceof Error ? err.message : 'Failed to create group');
    }
  };

  return (
    <form
      onSubmit={(e) => { void handleSubmit(e); }}
      className="mb-3 rounded-lg border border-slate-200 bg-slate-50 p-3"
    >
      <FormField label="Group name" error={formError ?? undefined} className="mb-3">
        {(wiring) => (
          <Input
            {...wiring}
            value={name}
            onChange={e => setName(e.target.value.slice(0, 50))}
            placeholder="Group name"
            maxLength={50}
            required
          />
        )}
      </FormField>
      <div className="mb-4 flex items-center gap-3">
        <span className="min-w-[42px] text-sm text-slate-700">{visibility === 'public' ? 'Public' : 'Private'}</span>
        <Switch
          checked={visibility === 'private'}
          onChange={checked => setVisibility(checked ? 'private' : 'public')}
          aria-label="Group visibility"
        />
        <span className="text-xs text-slate-400">{visibility === 'public' ? 'Visible to everyone' : 'Invite only'}</span>
      </div>
      <div className="flex gap-2">
        <Button type="submit" fullWidth disabled={!name.trim() || loading}>
          {loading ? 'Creating…' : 'Create Group'}
        </Button>
        <Button type="button" variant="ghost" onClick={onDiscard}>
          Cancel
        </Button>
      </div>
    </form>
  );
}

function GroupCard({ group, currentUserId, isSelected, onSelect, onDelete }: {
  group: GroupItem; currentUserId: string | null; isSelected: boolean;
  onSelect: (groupId: string) => void; onDelete: (groupId: string) => Promise<void>;
}) {
  const [confirmDeleteId, setConfirmDeleteId] = useState<string | null>(null);
  const isOwner = group.ownerId === currentUserId;

  return (
    <div
      className="flex h-14 cursor-pointer items-center border-b border-slate-100"
      onClick={() => onSelect(group.groupId)}
    >
      <div className="min-w-0 flex-1 pr-2">
        <div className={`text-base text-slate-900 ${isSelected ? 'font-semibold' : 'font-normal'}`}>{group.name}</div>
        {group.description && <div className="truncate text-sm text-slate-500">{group.description}</div>}
      </div>
      <Chip tone={group.visibility === 'public' ? 'success' : 'neutral'} size="sm" className="mr-2 shrink-0">
        {group.visibility}
      </Chip>
      {isOwner && (
        <div className="shrink-0" onClick={e => e.stopPropagation()}>
          {confirmDeleteId === group.groupId ? (
            <div role="group" aria-label="Confirm delete group" className="flex items-center gap-1">
              <Button size="sm" variant="secondary" onClick={() => setConfirmDeleteId(null)}>Cancel</Button>
              <Button
                size="sm"
                variant="danger-solid"
                onClick={() => { void onDelete(group.groupId); setConfirmDeleteId(null); }}
              >
                Delete
              </Button>
            </div>
          ) : (
            <Button
              size="sm"
              variant="ghost"
              className="text-red-600"
              onClick={() => setConfirmDeleteId(group.groupId)}
              aria-label={`Delete group ${group.name}`}
            >
              Delete
            </Button>
          )}
        </div>
      )}
    </div>
  );
}

function InviteForm({ groupId, onInvite }: { groupId: string; onInvite: (groupId: string, userId: string) => Promise<void> }) {
  const [userId, setUserId] = useState('');
  const handleSubmit = (e: React.FormEvent) => { e.preventDefault(); if (!userId.trim()) return; void onInvite(groupId, userId.trim()); setUserId(''); };

  return (
    <form onSubmit={handleSubmit} className="mt-2 flex gap-2">
      <Input
        value={userId}
        onChange={e => setUserId(e.target.value)}
        placeholder="User ID to invite"
        className="flex-1"
      />
      <Button type="submit" disabled={!userId.trim()}>Invite</Button>
    </form>
  );
}

function MemberList({ members }: { members: MemberItem[] }) {
  return (
    <div className="mt-2 max-h-52 overflow-y-auto border-t border-slate-200">
      {members.map(member => (
        <div key={member.userId} className="flex h-12 items-center gap-2 border-b border-slate-100">
          <Avatar name={member.displayName ?? member.userId} size={32} />
          <div className="flex-1 text-base text-slate-900">{member.displayName ?? member.userId}</div>
          <Chip tone={ROLE_TONE[member.role]} size="sm">{member.role}</Chip>
        </div>
      ))}
    </div>
  );
}

function GroupRoomList({ rooms, groupId, selectedGroupRole, createGroupRoom, onRoomSelect, loading }: {
  rooms: RoomItem[]; groupId: string; selectedGroupRole: string;
  createGroupRoom: (groupId: string, name: string) => Promise<void>;
  onRoomSelect?: (room: RoomItem) => void; loading: boolean;
}) {
  const [showCreateForm, setShowCreateForm] = useState(false);
  const [roomName, setRoomName] = useState('');
  const groupRooms = rooms.filter(r => r.groupId === groupId);

  const handleCreateRoom = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!roomName.trim()) return;
    await createGroupRoom(groupId, roomName.trim());
    setRoomName('');
    setShowCreateForm(false);
  };

  const canManage = selectedGroupRole === 'owner' || selectedGroupRole === 'admin';

  return (
    <div className="mt-3">
      <h3 className="mb-2 text-xs font-semibold uppercase tracking-wide text-slate-500">Group Rooms</h3>
      {canManage && (
        showCreateForm ? (
          <form onSubmit={handleCreateRoom} className="mb-2 rounded-lg border border-slate-200 bg-slate-50 p-3">
            <div className="flex gap-2">
              <Input
                value={roomName}
                onChange={e => setRoomName(e.target.value.slice(0, 50))}
                placeholder="Room name"
                maxLength={50}
                required
                className="flex-1"
              />
              <Button type="submit" disabled={!roomName.trim() || loading}>
                {loading ? 'Creating…' : 'Create Room'}
              </Button>
              <Button type="button" variant="ghost" onClick={() => setShowCreateForm(false)}>Cancel</Button>
            </div>
          </form>
        ) : (
          <Button fullWidth className="mb-2" onClick={() => setShowCreateForm(true)}>Create Room</Button>
        )
      )}
      {groupRooms.length === 0 ? (
        <div className="py-2 text-sm text-slate-400">No rooms in this group yet.</div>
      ) : (
        groupRooms.map(room => (
          <div
            key={room.roomId}
            onClick={() => onRoomSelect?.(room)}
            className="flex h-12 cursor-pointer items-center border-b border-slate-100 pr-2"
          >
            <div className="flex-1 text-base text-slate-900">{room.name}</div>
            <Chip tone="info" size="sm">group</Chip>
          </div>
        ))
      )}
    </div>
  );
}

// ---------------------------------------------------------------------------
// GroupPanel (exported)
// ---------------------------------------------------------------------------

export function GroupPanel({ idToken, rooms, createGroupRoom, onRoomSelect, roomsLoading, compact }: GroupPanelProps) {
  const {
    groups,
    createGroup,
    deleteGroup,
    inviteUser,
    loadMembers,
    members,
    loading,
  } = useGroups({ idToken });

  const [showCreateForm, setShowCreateForm] = useState(false);
  const [selectedGroupId, setSelectedGroupId] = useState<string | null>(null);

  const currentUserId: string | null = idToken
    ? (() => { try { return (JSON.parse(atob(idToken.split('.')[1])) as { sub: string }).sub; } catch { return null; } })()
    : null;

  const handleCreateGroup = async (name: string, description?: string, visibility?: 'public' | 'private') => {
    await createGroup(name, description, visibility);
    setShowCreateForm(false);
  };

  const handleSelectGroup = (groupId: string) => {
    if (selectedGroupId === groupId) {
      setSelectedGroupId(null);
    } else {
      setSelectedGroupId(groupId);
      void loadMembers(groupId);
    }
  };

  // ---- Compact mode (sidebar) ----
  if (compact) {
    const selectedGroup = selectedGroupId ? groups.find(g => g.groupId === selectedGroupId) : null;

    return (
      <div className="px-2 pt-2">
        <Button
          variant="ghost"
          size="sm"
          fullWidth
          className="justify-start text-indigo-600"
          onClick={() => setShowCreateForm(prev => !prev)}
        >
          + New Group
        </Button>
        {showCreateForm && (
          <CompactCreateGroupForm
            onCreate={handleCreateGroup}
            onDiscard={() => setShowCreateForm(false)}
            loading={loading}
          />
        )}
        <div>
          {loading && groups.length === 0 ? (
            <div className="p-2 text-center text-xs text-slate-400">Loading…</div>
          ) : groups.length === 0 ? (
            <div className="px-2 py-3 text-xs text-slate-400">No groups yet</div>
          ) : (
            groups.map(group => (
              <CompactGroupRow
                key={group.groupId}
                group={group}
                isSelected={group.groupId === selectedGroupId}
                onClick={() => handleSelectGroup(group.groupId)}
              />
            ))
          )}
        </div>
        {selectedGroup && (
          <CompactGroupDetail
            group={selectedGroup}
            members={members}
            rooms={rooms}
            groupId={selectedGroup.groupId}
            currentUserId={currentUserId}
            createGroupRoom={createGroupRoom}
            onRoomSelect={onRoomSelect}
            inviteUser={inviteUser}
            loading={roomsLoading}
          />
        )}
      </div>
    );
  }

  // ---- Full-size mode (standalone card) ----
  const selectedGroup = selectedGroupId ? groups.find(g => g.groupId === selectedGroupId) : null;
  const selectedGroupRole: string = selectedGroup && currentUserId
    ? (selectedGroup.ownerId === currentUserId ? 'owner' : 'member')
    : 'member';

  return (
    <Card padding="lg">
      <h2 className="mb-3 text-xs font-semibold uppercase tracking-wide text-slate-500">Groups</h2>

      <div className="mb-3 max-h-80 overflow-y-auto">
        {groups.length === 0 ? (
          <EmptyState
            title="No groups yet"
            description="Create a group or join a public one."
          />
        ) : (
          groups.map(group => (
            <GroupCard key={group.groupId} group={group} currentUserId={currentUserId} isSelected={selectedGroupId === group.groupId} onSelect={handleSelectGroup} onDelete={deleteGroup} />
          ))
        )}
      </div>

      {selectedGroupId && (
        <div className="mb-3">
          <MemberList members={members} />
          {(selectedGroupRole === 'owner' || selectedGroupRole === 'admin') && (
            <InviteForm groupId={selectedGroupId} onInvite={inviteUser} />
          )}
          <GroupRoomList rooms={rooms} groupId={selectedGroupId} selectedGroupRole={selectedGroupRole} createGroupRoom={createGroupRoom} onRoomSelect={onRoomSelect} loading={roomsLoading} />
        </div>
      )}

      <Button fullWidth className={showCreateForm ? 'mb-2' : ''} onClick={() => setShowCreateForm(prev => !prev)}>
        {showCreateForm ? 'Cancel' : 'Create Group'}
      </Button>
      {showCreateForm && <CreateGroupForm onCreate={handleCreateGroup} onDiscard={() => setShowCreateForm(false)} loading={loading} />}
    </Card>
  );
}
