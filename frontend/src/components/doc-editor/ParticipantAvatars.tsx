// frontend/src/components/doc-editor/ParticipantAvatars.tsx
//
// Interactive presence strip: clickable avatars, online/idle dots, mode
// badges, section indicators and a follow action.
//
// This is a thin adapter over `PresenceAvatars` from ui-components — the
// library already renders the avatar circle, the status dot, the mode badge
// and the hover card with a Follow verb, all in theme tokens. This file's job
// is projecting the local `Participant` shape onto `PresenceAvatarUser` and
// mapping the library's id-based callbacks back to `Participant` objects.

import { PresenceAvatars } from '@connorhoehn/ui-components/shared';
import type { PresenceAvatarUser } from '@connorhoehn/ui-components/shared';
import type { Participant } from '../../types/document';

interface ParticipantAvatarsProps {
  participants: Participant[];
  sections?: { id: string; title: string }[];
  onJumpToUser?: (participant: Participant) => void;
  onFollowUser?: (participant: Participant) => void;
  followingUserId?: string | null;
}

/* ---- helpers ------------------------------------------------------------ */

function modeText(mode: Participant['mode']): string {
  switch (mode) {
    case 'editor':
      return 'editing';
    case 'reviewer':
      return 'reviewing';
    case 'reader':
      return 'reading';
    default:
      return '';
  }
}

function lastSeenText(lastSeen?: number): string {
  if (!lastSeen) return '';
  const diff = Math.floor((Date.now() - lastSeen) / 1000);
  if (diff < 5) return '';  // Active right now — don't show timer
  if (diff < 60) return `, ${diff}s`;
  if (diff < 3600) return `, ${Math.floor(diff / 60)}m`;
  return `, ${Math.floor(diff / 3600)}h`;
}

/** Stable identity for a presence entry — userId when known, else clientId. */
function identityOf(p: Participant): string {
  return p.userId || p.clientId;
}

/* ---- component ---------------------------------------------------------- */

export default function ParticipantAvatars({
  participants,
  sections,
  onJumpToUser,
  onFollowUser,
  followingUserId,
}: ParticipantAvatarsProps) {
  const sectionMap = new Map<string, string>();
  if (sections) {
    for (const s of sections) {
      sectionMap.set(s.id, s.title);
    }
  }

  // One row entry per human, not per socket.
  const unique = participants.filter(
    (p, i, arr) => arr.findIndex((x) => identityOf(x) === identityOf(p)) === i,
  );

  if (unique.length === 0) return null;

  const byId = new Map<string, Participant>();
  const users: PresenceAvatarUser[] = unique.map((p) => {
    const id = identityOf(p);
    byId.set(id, p);
    const sectionTitle = p.currentSectionId ? sectionMap.get(p.currentSectionId) : undefined;
    return {
      id,
      name: p.displayName,
      color: p.color || undefined,
      idle: p.idle,
      online: !p.idle,
      mode: p.mode,
      detail: `${p.idle ? 'away' : modeText(p.mode)}${lastSeenText(p.lastSeen)}`,
      location: sectionTitle ? `§ ${sectionTitle}` : undefined,
    };
  });

  const handleUserClick = onJumpToUser
    ? (id: string) => {
        const p = byId.get(id);
        if (p) onJumpToUser(p);
      }
    : undefined;

  const handleFollowUser = onFollowUser
    ? (id: string) => {
        const p = byId.get(id);
        if (p) onFollowUser(p);
      }
    : undefined;

  return (
    <div data-testid="participant-avatars" className="flex items-center">
      <PresenceAvatars
        users={users}
        // Show everyone: this strip lives in the document header where the
        // full roster is the point, so no "+N" rollup.
        maxVisible={users.length}
        size={32}
        onUserClick={handleUserClick}
        onFollowUser={handleFollowUser}
        followingUserId={followingUserId}
      />
      <div className="mx-1 h-9 w-px self-center bg-border" />
    </div>
  );
}
