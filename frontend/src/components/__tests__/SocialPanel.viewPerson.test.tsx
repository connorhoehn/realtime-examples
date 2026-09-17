// Opening somebody else's profile from their row.
//
// `ProfileCard` has always taken `isOwnProfile` and rendered correctly for
// another person; `useSocialProfile` has always had `viewProfile`. Neither was
// reachable — `isOwnProfile={false}` appeared only in tests and `viewProfile`
// had no callers at all — so the lists on this page named people whose
// profiles could not be opened.
import { render, screen, fireEvent, cleanup, waitFor } from '@testing-library/react';
import { MemoryRouter } from 'react-router';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { SocialGraphPanel, publicProfileToUserProfile } from '../SocialPanel';

afterEach(cleanup);

const bob = publicProfileToUserProfile(
  { userId: 'dev-bob', displayName: 'Bob Martinez', avatarUrl: '', visibility: 'public', hasProfile: true },
  'following',
  () => 'Bob Martinez',
);

const carol = publicProfileToUserProfile(
  { userId: 'dev-carol', displayName: 'Carol Johnson', avatarUrl: '', visibility: 'public', hasProfile: true },
  'following',
  () => 'Carol Johnson',
);

const panel = (onViewProfile?: ReturnType<typeof vi.fn>, people = [bob]) => render(
  <MemoryRouter>
    <SocialGraphPanel
      followers={people} following={[]} friends={[]}
      followStates={{}} onFollowChange={vi.fn()}
      {...(onViewProfile ? { onViewProfile } : {})}
    />
  </MemoryRouter>,
);

const openBob = () => fireEvent.click(screen.getByTestId('social-graph-person-dev-bob'));

describe('SocialGraphPanel — opening a person', () => {
  it('leaves the names as plain text when nothing can open them', () => {
    panel();
    expect(screen.queryByTestId('social-graph-person-dev-bob')).toBeNull();
    expect(screen.getByText('Bob Martinez')).toBeInTheDocument();
  });

  it('shows their bio, which the list itself does not carry', async () => {
    const onView = vi.fn().mockResolvedValue({
      status: 'ok',
      profile: { userId: 'dev-bob', displayName: 'Bob Martinez', bio: 'Ships the ingest side.', avatarUrl: '', visibility: 'public' },
    });
    panel(onView);
    openBob();
    await waitFor(() => expect(screen.getByText('Ships the ingest side.')).toBeInTheDocument());
    expect(onView).toHaveBeenCalledWith('dev-bob');
  });

  it('offers no Edit button on somebody else’s profile', async () => {
    const onView = vi.fn().mockResolvedValue({
      status: 'ok',
      profile: { userId: 'dev-bob', displayName: 'Bob Martinez', bio: 'hi', avatarUrl: '', visibility: 'public' },
    });
    panel(onView);
    openBob();
    await screen.findByText('hi');
    expect(screen.queryByRole('button', { name: /edit profile/i })).toBeNull();
  });

  // Three different facts, three different sentences. "Hasn't set one up" is
  // not "hid it from you", and neither is "the server is down".
  it('says they have never made one', async () => {
    panel(vi.fn().mockResolvedValue({ status: 'none' }));
    openBob();
    await waitFor(() => expect(screen.getByTestId('person-profile-unavailable'))
      .toHaveTextContent(/hasn’t set up a profile yet/i));
  });

  it('says they chose to keep it private', async () => {
    panel(vi.fn().mockResolvedValue({ status: 'private' }));
    openBob();
    await waitFor(() => expect(screen.getByTestId('person-profile-unavailable'))
      .toHaveTextContent(/keeps their profile private/i));
  });

  it('says a failure is a failure, not a fact about them', async () => {
    panel(vi.fn().mockResolvedValue({ status: 'error' }));
    openBob();
    await waitFor(() => expect(screen.getByTestId('person-profile-unavailable'))
      .toHaveTextContent(/could not be loaded/i));
  });

  it('names the popover, so it is not announced as a bare dialog', async () => {
    panel(vi.fn().mockResolvedValue({ status: 'none' }));
    openBob();
    await waitFor(() =>
      expect(screen.getByRole('dialog', { name: 'Profile for Bob Martinez' })).toBeInTheDocument());
  });

  it('reports its open state on the control that opens it', async () => {
    panel(vi.fn().mockResolvedValue({ status: 'none' }));
    const trigger = screen.getByTestId('social-graph-person-dev-bob');
    expect(trigger).toHaveAttribute('aria-expanded', 'false');
    expect(trigger).toHaveAttribute('aria-haspopup', 'dialog');
    fireEvent.click(trigger);
    await waitFor(() => expect(trigger).toHaveAttribute('aria-expanded', 'true'));
  });

  it('closes when the same name is pressed again', async () => {
    panel(vi.fn().mockResolvedValue({ status: 'none' }));
    openBob();
    await screen.findByTestId('person-profile-unavailable');
    openBob();
    await waitFor(() => expect(screen.queryByTestId('person-profile-unavailable')).toBeNull());
  });

  // One popover for the panel, anchored wherever it was opened from — the
  // same call ChatPanel makes for its reaction picker. A popover per row is
  // an instance per person, and it forced the anchor to be rebuilt inline on
  // every render, which is not what a ref is.
  it('keeps ONE popover however many people are listed', async () => {
    panel(vi.fn().mockResolvedValue({ status: 'none' }), [bob, carol]);
    fireEvent.click(screen.getByTestId('social-graph-person-dev-bob'));
    await screen.findByTestId('person-profile-unavailable');
    expect(screen.getAllByTestId('person-profile-popover')).toHaveLength(1);
  });

  it('moves to the next person rather than opening a second', async () => {
    const onView = vi.fn().mockResolvedValue({ status: 'none' });
    panel(onView, [bob, carol]);
    fireEvent.click(screen.getByTestId('social-graph-person-dev-bob'));
    await screen.findByTestId('person-profile-unavailable');
    fireEvent.click(screen.getByTestId('social-graph-person-dev-carol'));
    await waitFor(() =>
      expect(screen.getByRole('dialog')).toHaveAccessibleName('Profile for Carol Johnson'));
    expect(screen.getAllByTestId('person-profile-popover')).toHaveLength(1);
    expect(screen.getByTestId('social-graph-person-dev-bob')).toHaveAttribute('aria-expanded', 'false');
  });

  it('asks the server again for the person it moved to', async () => {
    const onView = vi.fn().mockResolvedValue({ status: 'none' });
    panel(onView, [bob, carol]);
    fireEvent.click(screen.getByTestId('social-graph-person-dev-bob'));
    await screen.findByTestId('person-profile-unavailable');
    fireEvent.click(screen.getByTestId('social-graph-person-dev-carol'));
    await waitFor(() => expect(onView).toHaveBeenCalledWith('dev-carol'));
  });
});
