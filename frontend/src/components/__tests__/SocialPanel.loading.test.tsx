// What the page looks like before the data arrives.
//
// It used to be a centred "Loading profile…" in a card sized to that line,
// with the network card not rendered at all — so the page was one small box
// and then, a moment later, two full ones. Everything moved. A skeleton that
// matches the layout it stands in for is the point: nothing jumps.
import { render, screen, cleanup } from '@testing-library/react';
import { MemoryRouter } from 'react-router';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const profileState = { profile: null as unknown, loading: true, updateProfile: vi.fn() };

vi.mock('../../hooks/useSocialProfile', () => ({
  useSocialProfile: () => profileState,
}));
vi.mock('../../hooks/useFriends', () => ({
  useFriends: () => ({ followers: [], following: [], friends: [], follow: vi.fn(), unfollow: vi.fn() }),
}));
vi.mock('../../hooks/usePeopleDirectory', () => ({ usePeopleDirectory: () => [] }));

import { SocialPanel } from '../SocialPanel';

const renderPanel = () => render(
  <MemoryRouter><SocialPanel idToken="t" onMessage={vi.fn()} /></MemoryRouter>,
);

beforeEach(() => { profileState.profile = null; profileState.loading = true; });
afterEach(cleanup);

describe('SocialPanel — while the profile is loading', () => {
  it('stands in for both cards, not just one', () => {
    renderPanel();
    expect(screen.getByTestId('profile-card-skeleton')).toBeInTheDocument();
    // The network card used to be absent entirely, so the page grew by a
    // whole card when the data landed.
    expect(screen.getByTestId('social-graph-skeleton')).toBeInTheDocument();
  });

  it('does not say the word "Loading"', () => {
    renderPanel();
    expect(screen.queryByText(/loading/i)).toBeNull();
  });

  it('is hidden from a screen reader, which should hear nothing, not shapes', () => {
    renderPanel();
    expect(screen.getByTestId('profile-card-skeleton')).toHaveAttribute('aria-hidden');
    expect(screen.getByTestId('social-graph-skeleton')).toHaveAttribute('aria-hidden');
  });

  it('gives way to the real cards once the profile is there', () => {
    profileState.loading = false;
    profileState.profile = {
      userId: 'dev-eve', displayName: 'Eve Thompson', bio: 'hi',
      avatarUrl: '', visibility: 'public',
    };
    renderPanel();
    expect(screen.queryByTestId('profile-card-skeleton')).toBeNull();
    expect(screen.queryByTestId('social-graph-skeleton')).toBeNull();
    expect(screen.getByText('Eve Thompson')).toBeInTheDocument();
  });

  it('shows the real card, not a skeleton, when a reload is refreshing known data', () => {
    // `loading` goes true again on a refetch. With a profile already on
    // screen, replacing it with shimmer would be a backwards step.
    profileState.loading = true;
    profileState.profile = {
      userId: 'dev-eve', displayName: 'Eve Thompson', bio: 'hi',
      avatarUrl: '', visibility: 'public',
    };
    renderPanel();
    expect(screen.queryByTestId('profile-card-skeleton')).toBeNull();
    expect(screen.getByText('Eve Thompson')).toBeInTheDocument();
  });
});
