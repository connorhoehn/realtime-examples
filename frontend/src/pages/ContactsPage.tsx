// frontend/src/pages/ContactsPage.tsx
//
// The people you can reach: everyone the directory knows, with presence, their
// call-forwarding status, and the two things you do with a contact — message
// them, call them. The people picker inside a call already knew all of this;
// it had no page of its own.

import { useEffect, useMemo, useState } from 'react';
import { useNavigateWithIdentity } from '../utils/devIdentityLink';
import { Button, Chip, EmptyState, InlineAlert, PageHeader, SearchInput, Table, TableBody, TableHead, TableRow, TableTd, TableTh, UserChip } from '@connorhoehn/ui-components/shared';
import { useIdentityContext } from '../contexts/IdentityContext';
import { useHangoutDomain } from '../providers/HangoutDomainProvider';
import { usePeopleDirectory } from '../hooks/usePeopleDirectory';
import { useFriends } from '../hooks/useFriends';
import { forwardingLabel, type CallForwarding } from '../hooks/useCallForwarding';
import { PLATFORM_API_URL } from '../utils/platformApi';

/** Everyone's forwarding status, read once from the profiles list. */
function useForwardingDirectory(idToken: string | null, userIds: string[]): Map<string, CallForwarding> {
  const [map, setMap] = useState<Map<string, CallForwarding>>(new Map());
  // Presence re-emits the same people constantly; refetch only when the SET changes.
  const idsKey = [...userIds].sort().join(',');
  useEffect(() => {
    if (!idToken || userIds.length === 0) return;
    let cancelled = false;
    void (async () => {
      try {
        const res = await fetch(`${PLATFORM_API_URL}/api/profiles/batch?ids=${encodeURIComponent(userIds.join(','))}`, { headers: { Authorization: `Bearer ${idToken}` } });
        if (!res.ok) return;
        const body = (await res.json()) as { profiles?: Array<{ userId: string; callForwarding?: CallForwarding }> };
        const list = body.profiles ?? [];
        if (!cancelled) setMap(new Map(list.filter((p) => p.callForwarding).map((p) => [p.userId, p.callForwarding!])));
      } catch { /* status is decoration */ }
    })();
    return () => { cancelled = true; };
  }, [idToken, idsKey]); // eslint-disable-line react-hooks/exhaustive-deps
  return map;
}

export function ContactsPage() {
  const navigate = useNavigateWithIdentity();
  const { idToken } = useIdentityContext();
  // Same source the profile page's Following tab reads, so pressing Follow here
  // fills that list rather than a second idea of it.
  const { following, follow, unfollow } = useFriends({ idToken });
  const followingIds = useMemo(() => new Set(following.map((f) => f.userId)), [following]);
  const { openHangout } = useHangoutDomain();
  const people = usePeopleDirectory({ includeSelf: false });
  const forwarding = useForwardingDirectory(idToken, people.map((p) => p.userId));
  const [query, setQuery] = useState('');
  // Following someone was `void (follow(id))`: the promise was dropped on the
  // floor, so a refusal — the server's 409, an expired session, a network
  // failure — changed nothing on screen and said nothing. The row simply did
  // not move, which is indistinguishable from not having pressed it.
  const [followError, setFollowError] = useState<string | null>(null);
  // And nothing stopped a second press while the first was in flight, which
  // is what the 409 "Already following" is answering. Same defect the profile
  // page's Follow button had (aa99c140).
  const [inFlight, setInFlight] = useState<ReadonlySet<string>>(() => new Set());

  const toggleFollow = async (userId: string, isFollowing: boolean) => {
    if (inFlight.has(userId)) return;
    setFollowError(null);
    setInFlight((prev) => new Set(prev).add(userId));
    try {
      await (isFollowing ? unfollow(userId) : follow(userId));
    } catch (err) {
      setFollowError(err instanceof Error ? err.message : 'That did not work. Try again.');
    } finally {
      setInFlight((prev) => { const next = new Set(prev); next.delete(userId); return next; });
    }
  };

  const nameOf = useMemo(() => {
    const m = new Map(people.map((p) => [p.userId, p.displayName]));
    return (id: string) => m.get(id) ?? id;
  }, [people]);

  const shown = useMemo(() => {
    const q = query.trim().toLowerCase();
    const list = q ? people.filter((p) => p.displayName.toLowerCase().includes(q) || p.userId.toLowerCase().includes(q)) : people;
    // Online first, then by name — the people you can reach right now on top.
    return [...list].sort((a, b) => Number(b.online) - Number(a.online) || a.displayName.localeCompare(b.displayName));
  }, [people, query]);

  return (
    <div data-testid="contacts-page" className="flex h-full flex-col gap-4 p-6">
      <PageHeader title="Contacts" description="Everyone you can message or call. Online people first." />
      {followError && (
        <InlineAlert tone="error" data-testid="contacts-follow-error">{followError}</InlineAlert>
      )}
      <SearchInput value={query} onChange={setQuery} onClear={() => setQuery('')} placeholder="Search people" data-testid="contacts-search" />
      {shown.length === 0 ? (
        <EmptyState title={query ? 'Nobody matches' : 'Nobody here yet'} description={query ? `No one matches “${query.trim()}”.` : 'People appear here once they have connected.'} />
      ) : (
        <Table data-testid="contacts-table">
          <TableHead>
            <TableRow>
              <TableTh>Person</TableTh>
              <TableTh>Status</TableTh>
              <TableTh>Calls</TableTh>
              <TableTh aria-label="Actions" />
            </TableRow>
          </TableHead>
          <TableBody>
            {shown.map((p) => {
              const fwd = forwardingLabel(forwarding.get(p.userId), nameOf);
              return (
                <TableRow key={p.userId} data-testid={`contact-${p.userId}`}>
                  <TableTd><UserChip name={p.displayName} {...(p.avatarUrl ? { avatarUrl: p.avatarUrl } : {})} {...(p.color ? { color: p.color } : {})} /></TableTd>
                  <TableTd>
                    {p.online ? <Chip size="xs" tone="success">Online</Chip> : <Chip size="xs" tone="neutral">{p.lastSeenLabel ?? 'Offline'}</Chip>}
                  </TableTd>
                  <TableTd>
                    {fwd ? <Chip size="xs" tone="warning" data-testid={`contact-forwarding-${p.userId}`}>{fwd}</Chip> : <span className="text-text-tertiary">Rings</span>}
                  </TableTd>
                  <TableTd>
                    <span className="flex justify-end gap-1">
                      {/* The only way into the follow feature. Its lists live
                          on the profile page, but the Follow control used to
                          exist ONLY on a row inside those lists — so an empty
                          Following tab could never fill, from anywhere. This is
                          where the people are, so this is where it belongs. */}
                      <Button
                        variant="ghost"
                        size="sm"
                        disabled={inFlight.has(p.userId)}
                        onClick={() => { void toggleFollow(p.userId, followingIds.has(p.userId)); }}
                        // Named for the state while it is working, not for the
                        // action it has not finished.
                        aria-label={inFlight.has(p.userId)
                          ? `${followingIds.has(p.userId) ? 'Unfollowing' : 'Following'} ${p.displayName}, in progress`
                          : `${followingIds.has(p.userId) ? 'Unfollow' : 'Follow'} ${p.displayName}`}
                        data-testid={`contact-follow-${p.userId}`}
                      >
                        {inFlight.has(p.userId) ? '…' : followingIds.has(p.userId) ? 'Following' : 'Follow'}
                      </Button>
                      <Button variant="ghost" size="sm" onClick={() => navigate(`/social/chat?dm=${encodeURIComponent(p.userId)}`)} data-testid={`contact-message-${p.userId}`}>Message</Button>
                      <Button variant="ghost" size="sm" onClick={() => openHangout(undefined, [p.userId], [p.displayName], true)} data-testid={`contact-call-${p.userId}`}>Call</Button>
                      <Button variant="ghost" size="sm" onClick={() => openHangout(undefined, [p.userId], [p.displayName], false)} data-testid={`contact-video-${p.userId}`}>Video</Button>
                    </span>
                  </TableTd>
                </TableRow>
              );
            })}
          </TableBody>
        </Table>
      )}
    </div>
  );
}

export default ContactsPage;
