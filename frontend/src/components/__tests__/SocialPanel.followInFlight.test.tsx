// What the Follow button does between the press and the answer.
//
// `FollowButton` has always had a `pending` branch — a disabled "Following…" —
// and nothing ever produced that state: `followStates` was derived purely from
// the server lists, so it only ever said following or not-following. The
// button stayed enabled and unchanged from the press until the round-trip
// finished and the lists refetched. Press twice on a slow connection and the
// second request comes back 409 "Already following": an error message for
// doing nothing wrong.
import { render, screen, fireEvent, cleanup, waitFor } from '@testing-library/react';
import { MemoryRouter } from 'react-router';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const friends = {
  followers: [] as unknown[],
  following: [] as unknown[],
  friends: [] as unknown[],
  follow: vi.fn(),
  unfollow: vi.fn(),
};

vi.mock('../../hooks/useSocialProfile', () => ({
  useSocialProfile: () => ({
    profile: { userId: 'dev-eve', displayName: 'Eve', bio: '', avatarUrl: '', visibility: 'public' },
    loading: false, loadError: null, reload: vi.fn(), updateProfile: vi.fn(),
    viewProfile: vi.fn().mockResolvedValue({ status: 'none' }),
  }),
}));
vi.mock('../../hooks/useFriends', () => ({ useFriends: () => friends }));
vi.mock('../../hooks/usePeopleDirectory', () => ({ usePeopleDirectory: () => [] }));

import { SocialPanel } from '../SocialPanel';

const alice = { userId: 'dev-alice', displayName: 'Alice Chen', avatarUrl: '', visibility: 'public' as const, hasProfile: true };

const renderPanel = () => render(
  <MemoryRouter><SocialPanel idToken="t" onMessage={vi.fn()} /></MemoryRouter>,
);

beforeEach(() => {
  friends.followers = [alice];
  friends.following = [];
  friends.friends = [];
  friends.follow = vi.fn();
  friends.unfollow = vi.fn();
});
/** Released in afterEach: a promise left pending makes the whole run noisy. */
let releaseInFlight: () => void = () => {};
afterEach(() => { releaseInFlight(); releaseInFlight = () => {}; cleanup(); });

const followBtn = () => screen.getByRole('button', { name: /^Follow Alice Chen$/ });

describe('Follow — between the press and the answer', () => {
  it('says it is working, instead of looking untouched', async () => {
    friends.follow = vi.fn(() => new Promise<void>((r) => { releaseInFlight = r; }));
    renderPanel();
    fireEvent.click(followBtn());
    await waitFor(() => expect(screen.getByTestId('follow-button-pending')).toBeInTheDocument());
    expect(screen.getByTestId('follow-button-pending')).toBeDisabled();
  });

  it('names the state rather than the action, so it does not read as merely unavailable', async () => {
    friends.follow = vi.fn(() => new Promise<void>((r) => { releaseInFlight = r; }));
    renderPanel();
    fireEvent.click(followBtn());
    await waitFor(() =>
      expect(screen.getByLabelText('Following Alice Chen, in progress')).toBeInTheDocument());
  });

  it('sends ONE request however many times it is pressed', async () => {
    friends.follow = vi.fn(() => new Promise<void>((r) => { releaseInFlight = r; }));
    renderPanel();
    const btn = followBtn();
    fireEvent.click(btn);
    fireEvent.click(btn);
    fireEvent.click(btn);
    await waitFor(() => expect(friends.follow).toHaveBeenCalledTimes(1));
  });

  it('lets go once the server answers', async () => {
    friends.follow = vi.fn(() => new Promise<void>((r) => { releaseInFlight = r; }));
    renderPanel();
    fireEvent.click(followBtn());
    await screen.findByTestId('follow-button-pending');
    releaseInFlight();
    // The lists have not changed in this mock, so it falls back to Follow —
    // the point is that it stops being stuck.
    await waitFor(() => expect(screen.queryByTestId('follow-button-pending')).toBeNull());
  });

  it('lets go after a failure too, rather than sticking on "Following…"', async () => {
    friends.follow = vi.fn().mockRejectedValue(new Error('nope'));
    renderPanel();
    fireEvent.click(followBtn());
    await waitFor(() => expect(screen.queryByTestId('follow-button-pending')).toBeNull());
    expect(screen.getByTestId('social-graph-error')).toHaveTextContent('nope');
  });
});
