// frontend/src/components/SocialPanel.tsx
//
// Social Profile section card — all sub-components co-located as unexported internals.
// Only SocialPanel is exported. Connected to live social API hooks.
//
// Migrated to @connorhoehn/ui-components composites (Card / Button / Avatar /
// Chip / FormField / Input / Textarea / SegmentedControl / Tabs / TabPanel /
// EmptyState) + bundled Tailwind tokens. Zero inline styles (load-bearing rule).

import { useCallback, useState, useEffect, useRef } from 'react';
import { useNavigate } from 'react-router';
import {
  Avatar,
  Button,
  Card,
  Chip,
  ConfirmDialog,
  EmptyState,
  FormField,
  PageHeader,
  Switch,
  InlineAlert,
  InlinePopover,
  Input,
  SegmentedControl,
  SkeletonCard,
  TabPanel,
  Tabs,
  Textarea,
  type TabItem,
} from '@connorhoehn/ui-components';
import { useOptionalIdentity } from '../contexts/IdentityContext';
import { usePeopleDirectory } from '../hooks/usePeopleDirectory';
import { useSocialProfile, type ViewProfileResult } from '../hooks/useSocialProfile';
import { useFriends } from '../hooks/useFriends';
import type { ProfileItem, OnMessageFn } from '../hooks/useSocialProfile';
import type { PublicProfile } from '../hooks/useFriends';

// ---------------------------------------------------------------------------
// Types
// ---------------------------------------------------------------------------

/** What the server stores. Announced to the writer only as they approach it. */
const BIO_MAX = 160;

type Visibility = 'public' | 'private';
type FollowState = 'not-following' | 'following' | 'pending';

// Internal display shape (derived from live hook data for sub-components)
interface UserProfile {
  id: string;
  displayName: string;
  bio: string;
  avatarUrl: string | null;
  visibility: Visibility;
  /** Consent to record DM calls — own profile only; never shown for others. */
  recordCalls?: boolean;
  /** The account this profile belongs to. Own profile only — see the read view. */
  email?: string;
  /** False when the person has no profile row — see PublicProfile.hasProfile. */
  hasProfile?: boolean;
  followersCount?: number;
  followingCount?: number;
  friendsCount?: number;
  followState?: FollowState;
}

/** What the create form starts from. `public` matches platform-api's default. */
const BLANK_PROFILE: UserProfile = {
  id: '',
  displayName: '',
  bio: '',
  avatarUrl: null,
  visibility: 'public',
};

/**
 * `nameOf` resolves a userId through the people directory.
 *
 * The social API answers with the ID AS THE DISPLAY NAME for anybody who has
 * never written a social profile — truthfully, since it genuinely does not know
 * what they are called. Presence does: it carries a name for everyone who has
 * ever connected. So a list of people you follow read "dev-alice" while the
 * same person was "Alice Chen" in every other surface in the app.
 *
 * Same rule the recordings and pinned-by mappings already follow: a
 * displayName that IS the userId is not a name, so resolve it, and fall back to
 * the id only when the directory has nothing either.
 */
export function publicProfileToUserProfile(
  p: PublicProfile,
  followState: FollowState,
  nameOf: (userId: string) => string,
): UserProfile {
  const stamped = p.displayName && p.displayName !== p.userId ? p.displayName : undefined;
  return {
    id: p.userId,
    displayName: stamped ?? nameOf(p.userId),
    bio: '',
    avatarUrl: p.avatarUrl ?? null,
    visibility: p.visibility,
    // Absent flag (older API) reads as "has one" so the copy stays with the
    // wording that was already there rather than accusing everybody of being
    // blank.
    hasProfile: p.hasProfile !== false,
    followState,
  };
}

function profileItemToUserProfile(p: ProfileItem): UserProfile {
  return {
    id: p.userId,
    displayName: p.displayName,
    bio: p.bio ?? '',
    avatarUrl: p.avatarUrl ?? null,
    visibility: p.visibility,
    recordCalls: p.recordCalls === true,
  };
}

// ---------------------------------------------------------------------------
// FollowButton (internal)
// ---------------------------------------------------------------------------

interface FollowButtonProps {
  targetUser: UserProfile;
  followState: FollowState;
  compact?: boolean;
  onFollowChange: (userId: string, newState: FollowState) => void | Promise<void>;
}

function FollowButton({ targetUser, followState, compact = false, onFollowChange }: FollowButtonProps) {
  const [showConfirm, setShowConfirm] = useState(false);
  const size = compact ? 'sm' : 'md';

  const handleFollow = () => {
    void onFollowChange(targetUser.id, 'pending');
  };

  const handleUnfollowClick = () => setShowConfirm(true);
  const handleKeepFollowing = () => setShowConfirm(false);
  const handleConfirmUnfollow = () => {
    setShowConfirm(false);
    void onFollowChange(targetUser.id, 'not-following');
  };

  if (followState === 'not-following') {
    return (
      <Button
        size={size}
        className="min-w-[88px]"
        onClick={handleFollow}
        aria-label={`Follow ${targetUser.displayName}`}
      >
        Follow
      </Button>
    );
  }

  if (followState === 'pending') {
    return (
      <Button
        size={size}
        variant="secondary"
        className="min-w-[88px]"
        disabled
        // Named for the STATE, not the action. "Follow Alice Chen, dimmed" is
        // what a disabled control that is merely unavailable sounds like; this
        // one is working.
        aria-label={`Following ${targetUser.displayName}, in progress`}
        data-testid="follow-button-pending"
      >
        Following…
      </Button>
    );
  }

  // following state
  return (
    <div className="flex flex-col gap-1">
      <Button
        size={size}
        variant="secondary"
        className="min-w-[88px]"
        onClick={handleUnfollowClick}
        aria-label={`Unfollow ${targetUser.displayName}`}
      >
        Following
      </Button>
      {showConfirm && (
        <div role="group" aria-label="Confirm unfollow" className="flex items-center gap-2">
          <span className="mr-1 text-sm text-text-secondary">
            Unfollow {targetUser.displayName}?
          </span>
          <Button size="sm" variant="secondary" onClick={handleKeepFollowing}>
            Keep Following
          </Button>
          <Button size="sm" variant="danger-solid" onClick={handleConfirmUnfollow}>
            Unfollow
          </Button>
        </div>
      )}
    </div>
  );
}

// ---------------------------------------------------------------------------
// ProfileCard (internal)
// ---------------------------------------------------------------------------

interface ProfileCardProps {
  user: UserProfile;
  isOwnProfile: boolean;
  onSave: (updates: Partial<ProfileItem>) => Promise<void>;
  /**
   * Open straight into the form rather than the read view.
   *
   * Used for the CREATE case: an account with no profile row has nothing to
   * display, and a read view of an empty profile is a card that shows a blank
   * name over three zeroes with an "Edit profile" link — which reads as a
   * broken page rather than as one waiting for input.
   */
  startEditing?: boolean;
}

export function ProfileCard({ user, isOwnProfile, onSave, startEditing = false }: ProfileCardProps) {
  const [editing, setEditing] = useState(startEditing);
  const [displayName, setDisplayName] = useState(user.displayName);
  const [bio, setBio] = useState(user.bio);
  const [avatarUrl, setAvatarUrl] = useState(user.avatarUrl ?? '');
  const [visibility, setVisibility] = useState<Visibility>(user.visibility);
  const [recordCalls, setRecordCalls] = useState(user.recordCalls === true);
  const [saving, setSaving] = useState(false);
  const [confirmDiscard, setConfirmDiscard] = useState(false);
  const [saveError, setSaveError] = useState<string | null>(null);

  // Focus follows the form, in both directions.
  //
  // Pressing "Edit profile" unmounts the button you just pressed, so focus
  // fell to <body>: a whole form appeared, nothing announced it, and the next
  // Tab restarted from the top of the page rather than from the form. Closing
  // the form had the mirror problem — the fields vanish and you are dropped at
  // the top again, instead of back on the control you came in through.
  const nameInputRef = useRef<HTMLInputElement>(null);
  const editButtonRef = useRef<HTMLButtonElement>(null);
  // `startEditing` means the form IS the page (a brand-new account with no
  // profile); nothing was pressed to get here and there is no button to go
  // back to, so neither move applies.
  const wasEditing = useRef(editing);
  useEffect(() => {
    if (!startEditing) {
      if (editing && !wasEditing.current) nameInputRef.current?.focus();
      else if (!editing && wasEditing.current) editButtonRef.current?.focus();
    }
    wasEditing.current = editing;
  }, [editing, startEditing]);

  // Reset form fields when user prop changes
  useEffect(() => {
    setDisplayName(user.displayName);
    setBio(user.bio);
    setAvatarUrl(user.avatarUrl ?? '');
    setVisibility(user.visibility);
    setRecordCalls(user.recordCalls === true);
  }, [user]);

  // Whether there is anything to lose. Discard threw typing away silently —
  // press it after rewriting your bio and the words were simply gone. Asking
  // every time would be a prompt on a button that usually does nothing, which
  // is how people learn to dismiss prompts without reading them.
  const dirty =
    displayName !== user.displayName
    || bio !== user.bio
    || avatarUrl !== (user.avatarUrl ?? '')
    || visibility !== user.visibility
    || recordCalls !== (user.recordCalls === true);

  // The form closes ONLY on a save the server accepted. With no catch and a
  // hook that swallowed its own rejection, a 500 read exactly like a success:
  // the editor dismissed, the card repainted from the unchanged profile, and
  // the edit was gone with nothing on screen to say so.
  const handleSave = async () => {
    setSaving(true);
    setSaveError(null);
    try {
      await onSave({ displayName, bio, avatarUrl: avatarUrl || undefined, visibility, recordCalls });
      setEditing(false);
    } catch (err) {
      setSaveError(err instanceof Error ? err.message : 'Could not save your profile.');
    } finally {
      setSaving(false);
    }
  };

  if (editing) {
    return (
      <div>
        {/* What the form is about, shown as it will look. The avatar was a URL
            field and nothing else, so the only way to find out whether you had
            pasted a working image was to save and see — and a name typed here
            changed nothing on screen until then either. Both are live now, and
            Avatar falls back to initials on a URL that does not resolve, which
            is the same thing everyone else will see. */}
        <div className="mb-5 flex items-center gap-3 border-b border-border pb-5">
          <Avatar name={displayName || 'You'} src={avatarUrl || undefined} size={56} />
          <span className="flex min-w-0 flex-col">
            <span className="truncate text-[15px] font-semibold text-text-primary">
              {displayName || 'Your name'}
            </span>
            <span className="truncate text-[13px] text-text-tertiary">
              {bio || 'No bio yet'}
            </span>
          </span>
        </div>
        <FormField label="Display name" className="mb-3">
          {(wiring) => (
            <Input
              {...wiring}
              ref={nameInputRef}
              value={displayName}
              onChange={e => setDisplayName(e.target.value.slice(0, 50))}
              placeholder="Your name"
              maxLength={50}
            />
          )}
        </FormField>
        {/* The limit was announced in the placeholder and then invisible: the
            box simply stopped accepting characters at 160 with nothing to say
            why, and the placeholder is gone by the time you are near it. The
            hint counts instead — and only starts warning near the end, because
            a number that is always there is another thing to read on a field
            most people fill once. */}
        <FormField
          label="Bio"
          hint={bio.length >= BIO_MAX - 20 ? `${BIO_MAX - bio.length} characters left` : undefined}
          className="mb-3"
        >
          {(wiring) => (
            <Textarea
              {...wiring}
              value={bio}
              onChange={e => setBio(e.target.value.slice(0, BIO_MAX))}
              placeholder="Tell people a bit about yourself"
              maxLength={BIO_MAX}
              rows={3}
            />
          )}
        </FormField>
        <FormField label="Avatar URL" className="mb-4">
          {(wiring) => (
            <Input
              {...wiring}
              type="url"
              value={avatarUrl}
              onChange={e => setAvatarUrl(e.target.value)}
              placeholder="https://example.com/avatar.png"
            />
          )}
        </FormField>
        {/* It sat unlabelled: two buttons reading "Public" and "Private" with
            nothing saying what they governed. The hint is the half that
            matters — "private" is worth knowing the consequence of before you
            pick it, not after. */}
        <FormField
          label="Who can find you"
          hint={visibility === 'public'
            ? 'Anyone in the workspace can see your profile and follow you.'
            : 'Only people you already share a conversation with can see your profile.'}
          className="mb-4"
        >
          {(p) => (
            <SegmentedControl
              // Named by the label above it rather than a second copy of the
              // wording: `role="group"` with no name announces as a bare
              // "group", so this read as two unrelated toggles instead of one
              // question with two answers. Same wiring as the switch below.
              aria-labelledby={p.labelId}
              value={visibility}
              onChange={v => setVisibility(v as Visibility)}
              options={[
                { value: 'public', label: 'Public' },
                { value: 'private', label: 'Private' },
              ]}
            />
          )}
        </FormField>
        {/* Consent, not a preference: a DM records only when BOTH people have
            this on, so one person's switch never records the other. Rooms are
            governed by their own setting (Manage #room). */}
        <FormField
          label="Record my DM calls"
          hint="Both people must turn this on for a DM call to be recorded."
          layout="inline"
          className="mb-4"
        >
          {(p) => (
            <Switch
              checked={recordCalls}
              onChange={setRecordCalls}
              aria-labelledby={p.labelId}
              data-testid="profile-record-calls"
            />
          )}
        </FormField>
        {/* Right-aligned and sized to their labels. `fullWidth` made Save a bar
            across the whole page — the visual weight of a primary action
            should say how big the act is, and saving a display name is not a
            big act. Discard sits to its left, the way a dialog's Cancel does,
            so the destructive one is never under the cursor that was reaching
            for the other. */}
        {saveError && (
          <InlineAlert tone="error" data-testid="profile-save-error" className="mt-4">
            {saveError}
          </InlineAlert>
        )}
        <div className="mt-6 flex items-center justify-end gap-2 border-t border-border pt-4">
          {/* No Discard when there is no saved profile to fall back to —
              it would close the only form on the page and leave the card
              empty with nothing to click. */}
          {!startEditing && (
            <Button variant="ghost" onClick={() => { if (dirty) setConfirmDiscard(true); else { setSaveError(null); setEditing(false); } }}>
              Discard
            </Button>
          )}
          <Button onClick={() => { void handleSave(); }} disabled={saving}>
            {saving ? 'Saving…' : 'Save changes'}
          </Button>
        </div>
        <ConfirmDialog
          open={confirmDiscard}
          tone="destructive"
          title="Discard your changes?"
          body="What you have typed here will be lost. Your saved profile stays as it was."
          confirmLabel="Discard"
          onCancel={() => setConfirmDiscard(false)}
          onConfirm={() => {
            // Put the form back to what is saved, so reopening it does not show
            // the edits that were just thrown away — the reset effect keys on
            // `user.id`, which has not changed.
            setDisplayName(user.displayName);
            setBio(user.bio);
            setAvatarUrl(user.avatarUrl ?? '');
            setVisibility(user.visibility);
            setRecordCalls(user.recordCalls === true);
            setConfirmDiscard(false);
            setSaveError(null);
            setEditing(false);
          }}
        />
      </div>
    );
  }

  return (
    <div>
      {/* Wraps, and the identity block keeps a floor (basis-56) before it does.
          Unwrapped, "Edit profile" held a column beside the text at EVERY
          width: at 520px it left the bio about 130px to live in, so a one-line
          sentence became three clipped ones while the card had room to spare.
          An action is worth less than the thing it acts on. */}
      <div className="mb-3 flex flex-wrap items-start gap-3">
        <Avatar name={user.displayName} src={user.avatarUrl ?? undefined} size={56} />
        <div className="min-w-48 flex-1">
          <div className="mb-1 flex flex-wrap items-center gap-2">
            <span className="text-xl font-semibold text-text-primary">{user.displayName}</span>
            <Chip tone={user.visibility === 'public' ? 'success' : 'neutral'} size="sm">
              {user.visibility === 'public' ? 'Public' : 'Private'}
            </Chip>
            {isOwnProfile && (
              <Chip tone={user.recordCalls ? 'danger' : 'neutral'} size="sm" data-testid="profile-record-calls-state">
                {/* Your HALF of the consent, not the outcome. "Records DM
                    calls" claimed the recording happens — but the field that
                    sets this says, correctly, that both people must turn it
                    on. Somebody reading the chip could believe their calls
                    are being recorded when the other person has not agreed,
                    or that they are safe when they have. */}
                {user.recordCalls ? 'Allows DM recording' : 'No DM recording'}
              </Chip>
            )}
          </div>
          {/* Which account this is. A page whose whole subject is "how you
              appear" never said which identity it was describing — and with
              dev sign-in and several seeded people about, that is a real
              question. Own profile only: somebody else's address is not ours
              to print, and we do not have it. */}
          {isOwnProfile && user.email && (
            <p className="m-0 mb-1 text-sm text-text-tertiary" data-testid="profile-account-email">
              {user.email}
            </p>
          )}
          {user.bio && (
            <p className="m-0 line-clamp-3 text-base text-text-secondary">
              {user.bio}
            </p>
          )}
        </div>
        {/* Beside the thing it edits, not buried under the counts as a
            borderless link. On your own profile this is the only action on the
            page, and it was the quietest thing on it. */}
        {isOwnProfile && (
          <Button
            ref={editButtonRef}
            variant="secondary"
            size="sm"
            // Right-aligned wherever it lands: beside the identity when there
            // is room, on its own line under it when there is not.
            className="ml-auto"
            onClick={() => { setSaveError(null); setEditing(true); }}
          >
            Edit profile
          </Button>
        )}
      </div>
    </div>
  );
}

// ---------------------------------------------------------------------------
// PersonProfilePopover (internal)
// ---------------------------------------------------------------------------

/**
 * Somebody else's profile, opened from their row.
 *
 * `ProfileCard` has always taken `isOwnProfile` and rendered correctly for
 * another person — no account line, no recording-consent chip, no Edit — and
 * `useSocialProfile` has always had `viewProfile`. Neither was reachable:
 * `isOwnProfile={false}` appeared only in tests and `viewProfile` had no
 * callers at all. Two finished halves with nothing joining them, so the lists
 * on this page named people whose profiles could not be opened.
 *
 * The bio is the reason this fetches rather than reusing the row's data: the
 * list endpoint carries names and avatars but not bios.
 */
function PersonProfilePopover({
  user,
  anchorRef,
  open,
  onClose,
  onView,
}: {
  user: UserProfile;
  anchorRef: React.RefObject<HTMLElement | null>;
  open: boolean;
  onClose: () => void;
  onView: (userId: string) => Promise<ViewProfileResult>;
}) {
  const [result, setResult] = useState<ViewProfileResult | null>(null);

  useEffect(() => {
    if (!open) { setResult(null); return; }
    let live = true;
    void onView(user.id).then((r) => { if (live) setResult(r); });
    return () => { live = false; };
  }, [open, user.id, onView]);

  // Each answer says a different thing, because they mean different things to
  // the person reading. "Hasn't set one up" is not "hid it from you", and
  // neither of those is "we could not reach the server".
  // No name in these: the heading two lines below already says whose profile
  // this is, and "Bob Martinez — Bob Martinez hasn't set up a profile yet" is
  // how a template reads when nobody looked at it rendered.
  const message: Record<Exclude<ViewProfileResult['status'], 'ok'>, string> = {
    none: 'Hasn’t set up a profile yet.',
    private: 'Keeps their profile private.',
    error: 'This profile could not be loaded just now.',
  };

  return (
    <InlinePopover
      trigger={anchorRef}
      open={open}
      onClose={onClose}
      aria-label={`Profile for ${user.displayName}`}
      className="w-[22rem] p-4"
      data-testid="person-profile-popover"
    >
      {result === null ? (
        <div className="flex items-start gap-3" aria-hidden data-testid="person-profile-skeleton">
          <SkeletonCard width={56} height={56} rounded="full" />
          <div className="flex flex-1 flex-col gap-2">
            <SkeletonCard width="55%" height={18} rounded="md" />
            <SkeletonCard width="80%" height={14} rounded="md" />
          </div>
        </div>
      ) : result.status === 'ok' ? (
        <ProfileCard
          user={profileItemToUserProfile(result.profile)}
          isOwnProfile={false}
          onSave={NOOP_SAVE}
        />
      ) : (
        <div className="flex items-start gap-3" data-testid="person-profile-unavailable">
          <Avatar name={user.displayName} src={user.avatarUrl ?? undefined} size={40} />
          <div className="min-w-0 flex-1">
            <div className="text-base font-semibold text-text-primary">{user.displayName}</div>
            <p className="m-0 mt-0.5 text-sm text-text-secondary">{message[result.status]}</p>
          </div>
        </div>
      )}
    </InlinePopover>
  );
}

/** A profile you are only looking at cannot be saved; ProfileCard renders no
 *  Edit button for it, so this is never reached. */
const NOOP_SAVE = async () => {};

// ---------------------------------------------------------------------------
// SocialGraphPanel (internal)
// ---------------------------------------------------------------------------

type TabKey = 'followers' | 'following' | 'friends';

interface SocialGraphPanelProps {
  followers: UserProfile[];
  following: UserProfile[];
  friends: UserProfile[];
  followStates: Record<string, FollowState>;
  onFollowChange: (userId: string, newState: FollowState) => void | Promise<void>;
  /**
   * A follow or unfollow the server refused. Rendered above the tabs, next to
   * the buttons that raise it — it used to print at the very bottom of the
   * page, below the whole list, in a div with no role, so the one person who
   * most needed telling was never told.
   */
  error?: string | null;
  /**
   * Open somebody's profile from their row. Omit and the names are plain
   * text — which is what they were before anything could open them.
   */
  onViewProfile?: (userId: string) => Promise<ViewProfileResult>;
  /** The lists are still being fetched: say nothing about them yet. */
  loading?: boolean;
  /** The fetch failed. NOT the same as having nobody. */
  loadError?: string | null;
}

// Exported for its own tests: the empty states are the whole of what a new
// account sees here, and they are where the only route to following anybody
// lives.
export function SocialGraphPanel({
  followers, following, friends, followStates, onFollowChange, error, onViewProfile,
  loading = false, loadError = null,
}: SocialGraphPanelProps) {
  const navigate = useNavigate();
  const [activeTab, setActiveTab] = useState<TabKey>('followers');
  // ONE popover for the whole panel, anchored at whichever name was pressed —
  // the same call `ChatPanel` makes for its reaction picker, and for the same
  // reason: a popover per row is an instance per person, and the anchor it is
  // handed must be a REAL ref. Rebuilding `{ current }` inline on every render
  // changed the object identity every time, which re-created InlinePopover's
  // `recompute` and made it re-measure on every parent render.
  const [openFor, setOpenFor] = useState<UserProfile | null>(null);
  const anchorRef = useRef<HTMLButtonElement | null>(null);

  const usersByTab: Record<TabKey, UserProfile[]> = { followers, following, friends };

  // A count is an answer. While the lists are still being fetched, or after
  // the fetch failed, there is no answer — and "Followers (0)" beside a panel
  // that says the load failed is the same false claim in a smaller font. The
  // number comes back the moment we know it, and any list we DO have is
  // counted regardless.
  const countable = (n: number) => n > 0 || !(loading || loadError);
  const label = (word: string, n: number) => (countable(n) ? `${word} (${n})` : word);
  const tabItems: TabItem[] = [
    { id: 'followers', label: label('Followers', followers.length) },
    { id: 'following', label: label('Following', following.length) },
    { id: 'friends', label: label('Friends', friends.length) },
  ];

  // "Find people to follow from the profile list above" pointed at a list that
  // does not exist — the thing above is your own profile card. Worse than no
  // direction, and it mattered: the ONLY Follow button in the app is the one on
  // a row inside these lists, so somebody with three empty tabs could not
  // follow anybody from anywhere. Contacts is the actual directory of people,
  // one tab away, so these say so and take you there.
  //
  // Followers stays without an action: being followed is not something you can
  // go and do, and a button implying otherwise would be a lie about the model.
  const emptyStates: Record<TabKey, { heading: string; body: string; action?: string }> = {
    followers: { heading: 'No followers yet', body: "When someone follows you, they'll appear here." },
    following: { heading: 'Not following anyone yet', body: 'Everyone you can reach is in Contacts.', action: 'Browse contacts' },
    friends: { heading: 'No mutual friends yet', body: 'A friend is someone you follow who follows you back.', action: 'Browse contacts' },
  };

  const renderUsers = (users: UserProfile[], tab: TabKey) => (
    // An empty list is a CLAIM — "nobody follows you" — and it must not be
    // made before the answer arrives or after the question failed.
    loading && users.length === 0 ? (
      <div className="flex h-14 items-center gap-2" aria-hidden data-testid="social-graph-list-skeleton">
        <SkeletonCard width={32} height={32} rounded="full" />
        <div className="flex flex-1 flex-col gap-1.5">
          <SkeletonCard width={140} height={14} rounded="md" />
          <SkeletonCard width={190} height={12} rounded="md" />
        </div>
      </div>
    ) : loadError && users.length === 0 ? (
      <InlineAlert tone="error" data-testid="social-graph-load-error">{loadError}</InlineAlert>
    ) : users.length === 0 ? (
      <EmptyState
        title={emptyStates[tab].heading}
        description={emptyStates[tab].body}
        {...(emptyStates[tab].action
          ? { actionLabel: emptyStates[tab].action, onAction: () => navigate('/social/contacts') }
          : {})}
        testId={`social-graph-empty-${tab}`}
      />
    ) : (
      <div>
        {users.map(user => (
          <div key={user.id} className="flex h-14 items-center gap-2 border-b border-border-subtle last:border-b-0">
            <Avatar name={user.displayName} src={user.avatarUrl ?? undefined} size={32} />
            <div className="flex-1 min-w-0">
              {onViewProfile ? (
                <button
                  type="button"
                  onClick={(e) => {
                    const same = openFor?.id === user.id;
                    anchorRef.current = e.currentTarget;
                    setOpenFor(same ? null : user);
                  }}
                  aria-haspopup="dialog"
                  aria-expanded={openFor?.id === user.id}
                  data-testid={`social-graph-person-${user.id}`}
                  className="block max-w-full truncate rounded text-left text-base text-text-primary hover:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary"
                >
                  {user.displayName}
                </button>
              ) : (
                <div className="truncate text-base text-text-primary">{user.displayName}</div>
              )}
              {/* The cap here was a fixed 240px, which truncated a bio that had
                  500px of row to sit in and truncated again, narrower, when the
                  row itself was smaller. The flex parent already bounds it. */}
              <div className="truncate text-sm text-text-secondary">
                {user.hasProfile === false ? (
                  <em className="text-text-tertiary">Hasn&rsquo;t set up a profile yet.</em>
                ) : user.visibility === 'private' ? (
                  <em className="text-text-tertiary">This profile is private.</em>
                ) : user.bio}
              </div>
            </div>
            <FollowButton
              targetUser={user}
              followState={followStates[user.id] ?? 'not-following'}
              compact
              onFollowChange={onFollowChange}
            />
          </div>
        ))}
      </div>
    )
  );

  return (
    <div>
      {error && (
        <InlineAlert tone="error" data-testid="social-graph-error" className="mb-3">
          {error}
        </InlineAlert>
      )}
      <Tabs
        items={tabItems}
        value={activeTab}
        onValueChange={id => setActiveTab(id as TabKey)}
        idPrefix="social-graph"
        className="mb-3"
      />
      <div className="min-h-[120px]">
        {(['followers', 'following', 'friends'] as TabKey[]).map(tab => (
          <TabPanel key={tab} id={tab} when={activeTab} idPrefix="social-graph">
            {renderUsers(usersByTab[tab], tab)}
          </TabPanel>
        ))}
      </div>
      {/* One instance, outside the rows, so switching tabs or re-rendering the
          list does not remount it mid-open. */}
      {onViewProfile && openFor && (
        <PersonProfilePopover
          user={openFor}
          anchorRef={anchorRef}
          open
          onClose={() => setOpenFor(null)}
          onView={onViewProfile}
        />
      )}
    </div>
  );
}

/**
 * What the page says it is, given the reach you chose.
 *
 * It offered a Private setting and then described itself as though it were
 * always Public — while its own hint, further down the same form, said only
 * people you share a conversation with can see you. The page contradicted
 * itself in two places a thumb apart.
 *
 * `undefined` is "we do not know yet", which gets the sentence that is true
 * either way rather than a guess.
 */
export function profilePageDescription(visibility: Visibility | undefined): string {
  if (visibility === 'private') return 'How you appear to people you share a conversation with.';
  if (visibility === 'public') return 'How you appear to everyone else in the workspace.';
  return 'How you appear to other people here.';
}

// ---------------------------------------------------------------------------
// Loading placeholders
// ---------------------------------------------------------------------------

/**
 * The shape of the card that is coming, not the words "Loading profile…".
 *
 * The old placeholder was a centred line of text in a card sized to the text,
 * and the network card was not rendered at all — so the page was one small box
 * and then, a moment later, two full ones. Everything moved. A placeholder that
 * matches the layout it is standing in for is the whole point of a skeleton:
 * nothing jumps when the real thing arrives.
 */
function ProfileCardSkeleton() {
  return (
    <div className="flex items-start gap-3" data-testid="profile-card-skeleton" aria-hidden>
      <SkeletonCard width={56} height={56} rounded="full" />
      <div className="flex min-w-48 flex-1 flex-col gap-2">
        <SkeletonCard width="45%" height={20} rounded="md" />
        <SkeletonCard width="60%" height={14} rounded="md" />
        <SkeletonCard width="85%" height={14} rounded="md" />
      </div>
    </div>
  );
}

function SocialGraphSkeleton() {
  return (
    <div data-testid="social-graph-skeleton" aria-hidden>
      <div className="mb-3 flex gap-4 border-b border-border-subtle pb-3">
        <SkeletonCard width={92} height={16} rounded="md" />
        <SkeletonCard width={92} height={16} rounded="md" />
        <SkeletonCard width={80} height={16} rounded="md" />
      </div>
      <div className="flex h-14 items-center gap-2">
        <SkeletonCard width={32} height={32} rounded="full" />
        <div className="flex flex-1 flex-col gap-1.5">
          <SkeletonCard width={140} height={14} rounded="md" />
          <SkeletonCard width={190} height={12} rounded="md" />
        </div>
      </div>
    </div>
  );
}

// ---------------------------------------------------------------------------
// SocialPanel (exported)
// ---------------------------------------------------------------------------

export function SocialPanel({ idToken, onMessage }: { idToken: string | null; onMessage: OnMessageFn }) {
  const { profile, loading: profileLoading, loadError, reload, updateProfile, viewProfile } = useSocialProfile({ idToken });
  // `loading` and `error` were both exposed here and both ignored, so a failed
  // or in-flight load of your people rendered as "No followers yet" — the
  // third time on this page that an error was recorded where nothing read it
  // (the save path, 15a12e2d; the profile load, 87c352fa).
  const {
    followers, following, friends, follow, unfollow,
    loading: friendsLoading, error: friendsError,
  } = useFriends({ idToken });

  // Derive follow states from live following array
  const followingIds = new Set(following.map(u => u.userId));
  // Who has a follow/unfollow in flight right now.
  //
  // `FollowButton` has always had a `pending` branch — a disabled "Following…"
  // — and nothing ever produced that state: `followStates` was derived purely
  // from the server lists, so it only ever said following or not-following.
  // The button therefore stayed enabled and unchanged from the press until the
  // round-trip finished and the lists refetched. Press it twice on a slow
  // connection and the second request is answered 409 "Already following",
  // which is an error message for doing nothing wrong.
  const [inFlight, setInFlight] = useState<ReadonlySet<string>>(() => new Set());

  const followStates: Record<string, FollowState> = {};
  [...followers, ...following, ...friends].forEach(u => {
    // In flight beats both: it is the only one of the three that is about
    // what is happening rather than what is stored.
    followStates[u.userId] = inFlight.has(u.userId)
      ? 'pending'
      : followingIds.has(u.userId) ? 'following' : 'not-following';
  });

  // Optional: this panel renders in tests without a provider.
  const identity = useOptionalIdentity();
  // Everyone presence has ever seen, which is the only place a name exists for
  // somebody who has not written a social profile.
  const directory = usePeopleDirectory({ includeSelf: true });
  const nameOf = useCallback(
    (userId: string) => directory.find((d) => d.userId === userId)?.displayName || userId,
    [directory],
  );

  const [formError, setFormError] = useState<string | null>(null);

  const handleFollowChange = async (userId: string, newState: FollowState) => {
    if (inFlight.has(userId)) return;
    setFormError(null);
    setInFlight((prev) => new Set(prev).add(userId));
    try {
      if (newState === 'following' || newState === 'pending') {
        await follow(userId);
      } else {
        await unfollow(userId);
      }
    } catch (err) {
      setFormError(err instanceof Error ? err.message : 'Follow action failed');
    } finally {
      setInFlight((prev) => {
        const next = new Set(prev);
        next.delete(userId);
        return next;
      });
    }
  };

  const followersProfiles = followers.map(u => publicProfileToUserProfile(u, followStates[u.userId] ?? 'not-following', nameOf));
  const followingProfiles = following.map(u => publicProfileToUserProfile(u, 'following', nameOf));
  const friendsProfiles = friends.map(u => publicProfileToUserProfile(u, 'following', nameOf));

  const currentUserProfile: UserProfile | null = profile ? {
    ...profileItemToUserProfile(profile),
    ...(identity?.userEmail ? { email: identity.userEmail } : {}),
    followersCount: followers.length,
    followingCount: following.length,
    friendsCount: friends.length,
  } : null;

  // Suppress unused warning for onMessage — it's accepted as a prop for symmetry
  // with GroupPanel / RoomList but SocialPanel itself does not subscribe to WS events.
  void onMessage;

  return (
    // The same shell Contacts, Calls and Recordings use — a PageHeader over the
    // content, left-aligned, with the page's own padding. This was the only
    // Social tab without one, which is a structural reason it read as a
    // different application rather than a tab of the same one.
    //
    // The CONTENT is capped, though, where theirs is not: they are tables and
    // lists that use the width, and this is a form that never will. Left at the
    // full width a 20-character "Display name" got a 1380px input and Save
    // became a 1380px bar — a control's size is a claim about how much it
    // matters. Capped and left-aligned rather than centred, so it sits under
    // the header instead of floating away from it.
    <div data-testid="social-profile-page" className="flex h-full flex-col gap-4 p-6">
      <PageHeader
        title="Profile"
        description={profilePageDescription(currentUserProfile?.visibility)}
      />
      {/* Two cards, not one. Your identity and a list of other people are
          different subjects, and holding them in a single container made the
          form's own footer ambiguous: Save and Discard sat directly above
          "Followers (1)" with nothing between them, so the buttons looked
          like they applied to the list too. */}
      <div className="flex w-full max-w-[44rem] flex-col gap-4">
        <Card padding="lg">
          {profileLoading && !currentUserProfile ? (
            <ProfileCardSkeleton />
          ) : loadError ? (
            /* NOT the blank form. `profile === null` means "you have not made
               one yet" on a 404 and "we could not find out" on anything else,
               and the two used to render identically — so a transient 500
               invited you to fill your profile in from scratch, and saving
               from there PUTs over the real one with blanks. */
            <div data-testid="profile-load-error">
              <InlineAlert tone="error">{loadError}</InlineAlert>
              <div className="mt-3 flex justify-end">
                <Button variant="secondary" size="sm" onClick={reload}>
                  Try again
                </Button>
              </div>
            </div>
          ) : (
            /* No profile row yet -> open the form. This used to render
               `null`, so a brand-new account got a card with a heading and
               nothing under it and no way forward; the create path only
               exists on POST /api/profiles, which nothing else calls. */
            <ProfileCard
              user={currentUserProfile ?? BLANK_PROFILE}
              isOwnProfile={true}
              onSave={updateProfile}
              startEditing={!currentUserProfile}
            />
          )}
        </Card>
        <Card padding="lg">
          {profileLoading && !currentUserProfile ? (
            <SocialGraphSkeleton />
          ) : (
            <SocialGraphPanel
              loading={friendsLoading}
              loadError={friendsError}
              followers={followersProfiles}
              following={followingProfiles}
              friends={friendsProfiles}
              followStates={followStates}
              onFollowChange={handleFollowChange}
              error={formError}
              onViewProfile={viewProfile}
            />
          )}
        </Card>
      </div>
    </div>
  );
}
