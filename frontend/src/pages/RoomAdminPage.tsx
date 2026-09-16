// frontend/src/pages/RoomAdminPage.tsx
//
// W6 — per-room administration. Owners (and explicit admins) can edit a
// hangout room's metadata + settings, manage members on private rooms,
// and archive the room.
//
// URL:   /rooms/:slug/admin
// Data:  @connorhoehn/realtime-modules/client/hangout-rooms  (useHangoutRooms,
//        updateRoom, archiveRoom, listMembers, addMember, removeMember)
// Chrome: @connorhoehn/ui-components  (PageHeader, PageSection, Card,
//        FormField, Switch, Button, ConfirmDialog)
//
// No inline styles. All forms are label-associated via FormField's
// render-prop wiring. Archive dialog is described by the warning text.

import { useCallback, useEffect, useMemo, useState } from 'react';
import { Link, useNavigate, useParams } from 'react-router';
import {
  Button,
  Card,
  ConfirmDialog,
  FormField,
  PageHeader,
  PageSection,
  Switch,
} from '@connorhoehn/ui-components';
import {
  addMember as apiAddMember,
  archiveRoom as apiArchiveRoom,
  listMembers as apiListMembers,
  removeMember as apiRemoveMember,
  updateRoom as apiUpdateRoom,
  useHangoutRooms,
  type Room,
  type RoomMember,
  type RoomSettings,
} from '@connorhoehn/realtime-modules/client/hangout-rooms';
import { useIdentityContext } from '../contexts/IdentityContext';
import { usePeopleDirectory } from '../hooks/usePeopleDirectory';
import { PLATFORM_API_URL } from '../utils/platformApi';

const SOFT_CAP_MIN = 2;
const SOFT_CAP_MAX = 200;

export function RoomAdminPage() {
  const { idToken, userId, displayName: myName } = useIdentityContext();
  // Names for the conversation's system line ("Eve added Carol"): the
  // directory here is presence-fed; the server only has profiles.
  const people = usePeopleDirectory({ includeSelf: true });
  const nameOf = useCallback((id: string) => people.find((p) => p.userId === id)?.displayName, [people]);
  const { slug = '' } = useParams<{ slug: string }>();
  const navigate = useNavigate();

  const { rooms, isLoading, refetch } = useHangoutRooms({
    baseUrl: PLATFORM_API_URL,
    getAuthToken: () => idToken ?? '',
  });

  const room = useMemo<Room | undefined>(
    () => rooms.find((r) => r.slug === slug),
    [rooms, slug],
  );

  // Owner-or-admin gate. Admin = member with role 'owner' on the room.
  // We refetch the member list once the room loads so the gate is
  // accurate on first paint for private rooms.
  const [members, setMembers] = useState<RoomMember[]>([]);
  const [membersLoading, setMembersLoading] = useState(false);
  const [membersError, setMembersError] = useState<string | null>(null);

  const refreshMembers = useCallback(async () => {
    if (!room) return;
    if (room.visibility !== 'private') {
      setMembers([]);
      return;
    }
    setMembersLoading(true);
    setMembersError(null);
    try {
      const list = await apiListMembers(
        { baseUrl: PLATFORM_API_URL, getAuthToken: () => idToken ?? '' },
        room.slug,
      );
      setMembers(list);
    } catch (err) {
      setMembersError(err instanceof Error ? err.message : String(err));
    } finally {
      setMembersLoading(false);
    }
  }, [room, idToken]);

  useEffect(() => {
    void refreshMembers();
  }, [refreshMembers]);

  const isOwner = !!room && room.createdBy === userId;
  const isAdmin =
    !!room &&
    members.some((m) => m.userId === userId && m.role === 'owner');
  const canManage = isOwner || isAdmin;

  // ---- General (name + description) ----------------------------------------
  const [generalName, setGeneralName] = useState('');
  const [generalDesc, setGeneralDesc] = useState('');
  const [savingGeneral, setSavingGeneral] = useState(false);
  const [generalError, setGeneralError] = useState<string | null>(null);

  useEffect(() => {
    if (!room) return;
    setGeneralName(room.name);
    setGeneralDesc(room.description ?? '');
  }, [room]);

  const generalDirty =
    !!room &&
    (generalName.trim() !== room.name ||
      (generalDesc || '') !== (room.description || ''));

  const onSaveGeneral = useCallback(async () => {
    if (!room) return;
    setSavingGeneral(true);
    setGeneralError(null);
    try {
      await apiUpdateRoom(
        { baseUrl: PLATFORM_API_URL, getAuthToken: () => idToken ?? '' },
        room.slug,
        {
          name: generalName.trim(),
          description: generalDesc,
        },
      );
      await refetch();
    } catch (err) {
      setGeneralError(err instanceof Error ? err.message : String(err));
    } finally {
      setSavingGeneral(false);
    }
  }, [room, generalName, generalDesc, idToken, refetch]);

  // ---- Settings (audioOnly + recordingEnabled + softCap) -------------------
  const [settings, setSettings] = useState<RoomSettings>({
    audioOnly: false,
    recordingEnabled: false,
    softCap: 25,
  });
  const [savingSettings, setSavingSettings] = useState(false);
  const [settingsError, setSettingsError] = useState<string | null>(null);

  useEffect(() => {
    if (!room) return;
    setSettings({
      audioOnly: !!room.settings.audioOnly,
      recordingEnabled: !!room.settings.recordingEnabled,
      softCap:
        typeof room.settings.softCap === 'number' && room.settings.softCap > 0
          ? room.settings.softCap
          : 25,
    });
  }, [room]);

  const settingsDirty =
    !!room &&
    (settings.audioOnly !== room.settings.audioOnly ||
      settings.recordingEnabled !== room.settings.recordingEnabled ||
      settings.softCap !== room.settings.softCap);

  const onSaveSettings = useCallback(async () => {
    if (!room) return;
    setSavingSettings(true);
    setSettingsError(null);
    try {
      await apiUpdateRoom(
        { baseUrl: PLATFORM_API_URL, getAuthToken: () => idToken ?? '' },
        room.slug,
        { settings },
      );
      await refetch();
    } catch (err) {
      setSettingsError(err instanceof Error ? err.message : String(err));
    } finally {
      setSavingSettings(false);
    }
  }, [room, settings, idToken, refetch]);

  // ---- Members (private rooms only) ----------------------------------------
  const [newMemberId, setNewMemberId] = useState('');
  const [addingMember, setAddingMember] = useState(false);
  const [memberOpError, setMemberOpError] = useState<string | null>(null);

  const onAddMember = useCallback(async () => {
    if (!room) return;
    const target = newMemberId.trim();
    if (!target) return;
    setAddingMember(true);
    setMemberOpError(null);
    try {
      await apiAddMember(
        { baseUrl: PLATFORM_API_URL, getAuthToken: () => idToken ?? '' },
        room.slug,
        target,
        'member',
        { displayName: nameOf(target), byName: myName },
      );
      setNewMemberId('');
      await refreshMembers();
    } catch (err) {
      setMemberOpError(err instanceof Error ? err.message : String(err));
    } finally {
      setAddingMember(false);
    }
  }, [room, newMemberId, idToken, refreshMembers, nameOf, myName]);

  const onRemoveMember = useCallback(
    async (targetUserId: string) => {
      if (!room) return;
      setMemberOpError(null);
      try {
        await apiRemoveMember(
          { baseUrl: PLATFORM_API_URL, getAuthToken: () => idToken ?? '' },
          room.slug,
          targetUserId,
          { displayName: nameOf(targetUserId), byName: myName },
        );
        await refreshMembers();
      } catch (err) {
        setMemberOpError(err instanceof Error ? err.message : String(err));
      }
    },
    [room, idToken, refreshMembers, nameOf, myName],
  );

  // ---- Archive --------------------------------------------------------------
  const [confirmArchiveOpen, setConfirmArchiveOpen] = useState(false);
  const [archiving, setArchiving] = useState(false);
  const [archiveError, setArchiveError] = useState<string | null>(null);

  const onArchive = useCallback(async () => {
    if (!room) return;
    setArchiving(true);
    setArchiveError(null);
    try {
      await apiArchiveRoom(
        { baseUrl: PLATFORM_API_URL, getAuthToken: () => idToken ?? '' },
        room.slug,
      );
      setConfirmArchiveOpen(false);
      navigate('/rooms');
    } catch (err) {
      setArchiveError(err instanceof Error ? err.message : String(err));
    } finally {
      setArchiving(false);
    }
  }, [room, idToken, navigate]);

  // ---- Render --------------------------------------------------------------

  if (isLoading && !room) {
    return (
      <div className="flex h-full items-center justify-center text-sm text-[var(--color-text-secondary)]">
        Loading room…
      </div>
    );
  }

  if (!room) {
    return (
      <div className="flex h-full flex-col items-center justify-center gap-3 text-center">
        <h2 className="text-lg font-semibold text-[var(--color-text-primary)]">
          Room not found
        </h2>
        <p className="text-sm text-[var(--color-text-secondary)]">
          No active room with slug <code className="font-mono">#{slug}</code>.
        </p>
        <Link
          to="/rooms"
          className="text-sm text-accent-fg hover:underline"
        >
          Back to all rooms
        </Link>
      </div>
    );
  }

  if (!canManage) {
    return (
      <div className="flex h-full flex-col items-center justify-center gap-3 text-center">
        <h2 className="text-lg font-semibold text-[var(--color-text-primary)]">
          Access denied
        </h2>
        <p className="max-w-md text-sm text-[var(--color-text-secondary)]">
          Only the owner or an explicit admin of <strong>#{slug}</strong> can
          edit this room. Ask the owner to add you as an admin if you need
          access.
        </p>
        <Link
          to="/rooms"
          className="text-sm text-accent-fg hover:underline"
        >
          Back to all rooms
        </Link>
      </div>
    );
  }

  return (
    <div className="flex h-full flex-col overflow-y-auto bg-[var(--color-surface)] text-[var(--color-text-primary)]">
      <div className="px-6 py-5 border-b border-[var(--color-border)]">
        <PageHeader
          title={`Manage #${room.slug}`}
          description={room.description || 'No description.'}
          back={{ label: 'All rooms', to: '/rooms' }}
          actions={
            <Link
              // Canonical path, NOT the legacy `/recordings?room=…`.
              // App.tsx answers `/recordings` with
              // `<Navigate to="/social/recordings" replace />`, and a
              // string `to` carries no search — so this link, the only one
              // in the app that offers the room filter, arrived at the
              // account-wide "Past Calls" list with `?room=` silently
              // dropped. The filter was unreachable from the UI.
              to={`/social/recordings?room=${encodeURIComponent(room.slug)}`}
              className="text-sm text-accent-fg hover:underline"
            >
              View recordings
            </Link>
          }
        />
      </div>

      <div className="flex flex-col gap-6 px-6 py-6 max-w-3xl">
        {/* ---- GENERAL ---- */}
        <PageSection title="General" description="Display name + description for this room.">
          <Card padding="md">
            <div className="flex flex-col gap-4">
              <FormField label="Name" required>
                {(p) => (
                  <input
                    {...p}
                    type="text"
                    value={generalName}
                    onChange={(e) => setGeneralName(e.target.value)}
                    maxLength={100}
                    className="w-full rounded-md border border-[var(--color-border)] bg-[var(--color-surface)] px-3 py-2 text-sm text-[var(--color-text-primary)] focus:outline-none focus:ring-2 focus:ring-primary"
                  />
                )}
              </FormField>
              <FormField label="Slug" hint="Cannot be changed.">
                {(p) => (
                  <input
                    {...p}
                    type="text"
                    value={room.slug}
                    readOnly
                    disabled
                    className="w-full rounded-md border border-[var(--color-border)] bg-surface-inset px-3 py-2 text-sm font-mono text-[var(--color-text-secondary)]"
                  />
                )}
              </FormField>
              <FormField label="Description">
                {(p) => (
                  <textarea
                    {...p}
                    value={generalDesc}
                    onChange={(e) => setGeneralDesc(e.target.value)}
                    rows={3}
                    maxLength={500}
                    className="w-full resize-y rounded-md border border-[var(--color-border)] bg-[var(--color-surface)] px-3 py-2 text-sm text-[var(--color-text-primary)] focus:outline-none focus:ring-2 focus:ring-primary"
                  />
                )}
              </FormField>
              {generalError && (
                <p className="text-sm text-danger-fg" role="alert">
                  {generalError}
                </p>
              )}
              <div className="flex items-center justify-end">
                <Button
                  variant="primary"
                  size="sm"
                  onClick={onSaveGeneral}
                  disabled={!generalDirty || savingGeneral || !generalName.trim()}
                >
                  {savingGeneral ? 'Saving…' : 'Save'}
                </Button>
              </div>
            </div>
          </Card>
        </PageSection>

        {/* ---- SETTINGS ---- */}
        <PageSection title="Settings" description="Behavior flags applied to every call in this room.">
          <Card padding="md">
            <div className="flex flex-col gap-4">
              <FormField
                label="Audio only by default"
                hint="Disables video on join. Participants can still turn cameras on manually."
                layout="inline"
              >
                {(p) => (
                  <Switch
                    checked={settings.audioOnly}
                    onChange={(v) =>
                      setSettings((s) => ({ ...s, audioOnly: v }))
                    }
                    aria-labelledby={p.labelId}
                  />
                )}
              </FormField>
              <FormField
                label="Record sessions"
                hint="When on, every call started in this room is recorded server-side."
                layout="inline"
              >
                {(p) => (
                  <Switch
                    checked={settings.recordingEnabled}
                    onChange={(v) =>
                      setSettings((s) => ({ ...s, recordingEnabled: v }))
                    }
                    aria-labelledby={p.labelId}
                  />
                )}
              </FormField>
              <FormField
                label={`Soft cap (${settings.softCap})`}
                hint={`Advisory limit on concurrent participants (${SOFT_CAP_MIN}–${SOFT_CAP_MAX}). UI warns at this threshold; the SFU enforces a separate hard cap.`}
              >
                {(p) => (
                  <input
                    {...p}
                    type="range"
                    min={SOFT_CAP_MIN}
                    max={SOFT_CAP_MAX}
                    step={1}
                    value={settings.softCap}
                    onChange={(e) =>
                      setSettings((s) => ({
                        ...s,
                        softCap: Number(e.target.value),
                      }))
                    }
                    className="w-full accent-primary"
                  />
                )}
              </FormField>
              {settingsError && (
                <p className="text-sm text-danger-fg" role="alert">
                  {settingsError}
                </p>
              )}
              <div className="flex items-center justify-end">
                <Button
                  variant="primary"
                  size="sm"
                  onClick={onSaveSettings}
                  disabled={!settingsDirty || savingSettings}
                >
                  {savingSettings ? 'Saving…' : 'Save'}
                </Button>
              </div>
            </div>
          </Card>
        </PageSection>

        {/* ---- MEMBERS (private rooms only) ---- */}
        {room.visibility === 'private' && (
          <PageSection
            title="Members"
            description="Users explicitly granted access to this private room. The owner is always included."
          >
            <Card padding="md">
              <div className="flex flex-col gap-4">
                {membersError && (
                  <p className="text-sm text-danger-fg" role="alert">
                    {membersError}
                  </p>
                )}
                {membersLoading ? (
                  <p className="text-sm text-[var(--color-text-secondary)]">
                    Loading members…
                  </p>
                ) : members.length === 0 ? (
                  <p className="text-sm text-[var(--color-text-secondary)]">
                    No members yet.
                  </p>
                ) : (
                  <ul className="flex flex-col gap-2">
                    {members.map((m) => (
                      <li
                        key={m.userId}
                        className="flex items-center justify-between gap-2 rounded-md border border-[var(--color-border)] px-3 py-2 text-sm"
                      >
                        <div className="flex flex-col">
                          <span className="font-mono text-[var(--color-text-primary)]">
                            {m.userId}
                          </span>
                          <span className="text-xs uppercase text-[var(--color-text-secondary)]">
                            {m.role}
                          </span>
                        </div>
                        <Button
                          variant="ghost"
                          size="sm"
                          onClick={() => onRemoveMember(m.userId)}
                          disabled={m.userId === room.createdBy}
                          aria-label={`Remove ${m.userId}`}
                        >
                          Remove
                        </Button>
                      </li>
                    ))}
                  </ul>
                )}

                <div className="flex items-end gap-2">
                  <div className="flex-1">
                    <FormField label="Add member" hint="Paste a userId (Cognito sub).">
                      {(p) => (
                        <input
                          {...p}
                          type="text"
                          value={newMemberId}
                          onChange={(e) => setNewMemberId(e.target.value)}
                          placeholder="user-id"
                          className="w-full rounded-md border border-[var(--color-border)] bg-[var(--color-surface)] px-3 py-2 text-sm font-mono text-[var(--color-text-primary)] focus:outline-none focus:ring-2 focus:ring-primary"
                        />
                      )}
                    </FormField>
                  </div>
                  <Button
                    variant="secondary"
                    size="sm"
                    onClick={onAddMember}
                    disabled={addingMember || !newMemberId.trim()}
                  >
                    {addingMember ? 'Adding…' : 'Add'}
                  </Button>
                </div>
                {memberOpError && (
                  <p className="text-sm text-danger-fg" role="alert">
                    {memberOpError}
                  </p>
                )}
              </div>
            </Card>
          </PageSection>
        )}

        {/* ---- DANGER ZONE ---- */}
        <PageSection
          title="Danger zone"
          description="Archive removes the room from the active list. Recordings + history are preserved."
        >
          <Card padding="md">
            <div className="flex flex-col gap-3">
              <p
                id="archive-room-warning"
                className="text-sm text-[var(--color-text-secondary)]"
              >
                Archiving <strong>#{room.slug}</strong> hides it from the
                rooms list and prevents new calls. The room can be restored
                later by an admin; existing recordings remain accessible from
                the Recordings page.
              </p>
              {archiveError && (
                <p className="text-sm text-danger-fg" role="alert">
                  {archiveError}
                </p>
              )}
              <div className="flex items-center justify-end">
                <Button
                  variant="danger"
                  size="sm"
                  onClick={() => setConfirmArchiveOpen(true)}
                  aria-describedby="archive-room-warning"
                  disabled={archiving}
                >
                  Archive room
                </Button>
              </div>
            </div>
          </Card>
        </PageSection>
      </div>

      <ConfirmDialog
        open={confirmArchiveOpen}
        title={`Archive #${room.slug}?`}
        body={`The room will be removed from the active list. Existing recordings will still be reachable from the Recordings page.`}
        confirmLabel={archiving ? 'Archiving…' : 'Archive'}
        cancelLabel="Cancel"
        confirmDisabled={archiving}
        tone="destructive"
        onConfirm={onArchive}
        onCancel={() => setConfirmArchiveOpen(false)}
      />
    </div>
  );
}

export default RoomAdminPage;
