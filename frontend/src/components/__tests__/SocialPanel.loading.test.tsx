// What the page looks like before the data arrives.
//
// It used to be a centred "Loading profile…" in a card sized to that line,
// with the network card not rendered at all — so the page was one small box
// and then, a moment later, two full ones. Everything moved. A skeleton that
// matches the layout it stands in for is the point: nothing jumps.
import { render, screen, cleanup, fireEvent } from '@testing-library/react';
import { MemoryRouter } from 'react-router';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const profileState = { profile: null as unknown, loading: true, loadError: null as string | null, reload: vi.fn(), updateProfile: vi.fn() };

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

beforeEach(() => {
  profileState.profile = null;
  profileState.loading = true;
  profileState.loadError = null;
  profileState.reload = vi.fn();
});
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

// ---------------------------------------------------------------------------

// A load that FAILED is not a new account.
//
// `profile === null` meant both "you have not made one yet" (a 404, where a
// blank form is exactly right) and "we could not find out". They rendered
// identically, so a transient 500 opened a blank editor over a profile that
// already existed — and saving from there PUTs, overwriting a real bio and
// avatar with the empty fields you were just shown.
describe('SocialPanel — when the profile could not be loaded', () => {
  const withLoadError = () => {
    profileState.loading = false;
    profileState.profile = null;
    (profileState as Record<string, unknown>).loadError = 'Your profile could not be loaded. It has not been changed.';
  };

  it('says so, and says the profile is untouched', () => {
    withLoadError();
    renderPanel();
    const box = screen.getByTestId('profile-load-error');
    expect(box).toHaveTextContent(/could not be loaded/i);
    expect(box).toHaveTextContent(/has not been changed/i);
  });

  it('offers no blank form to overwrite yourself with', () => {
    withLoadError();
    renderPanel();
    expect(screen.queryByLabelText(/display name/i)).toBeNull();
    expect(screen.queryByRole('button', { name: /save changes/i })).toBeNull();
  });

  it('offers a retry, because a failed read is worth another go', () => {
    withLoadError();
    renderPanel();
    fireEvent.click(screen.getByRole('button', { name: /try again/i }));
    expect(profileState.reload).toHaveBeenCalled();
  });

  it('still opens the form for a genuine new account', () => {
    // The 404 path: no profile and NO error. This is the case the blank form
    // exists for and it must keep working.
    profileState.loading = false;
    profileState.profile = null;
    (profileState as Record<string, unknown>).loadError = null;
    renderPanel();
    expect(screen.getByLabelText(/display name/i)).toBeInTheDocument();
    expect(screen.queryByTestId('profile-load-error')).toBeNull();
  });
});

// ---------------------------------------------------------------------------

// The very first committed render must not claim the account has no profile.
//
// `loading` started false while the mount effect was about to fetch, so render
// one said "not loading, no profile" — which this page answers with a blank
// edit form. It was replaced by the skeleton a frame later: a mount and
// unmount nobody asked for, and a flash of the wrong view on every visit.
describe('useSocialProfile — the first render', () => {
  it('reports loading straight away when there is a token to fetch with', async () => {
    const actual = await vi.importActual<typeof import('../../hooks/useSocialProfile')>(
      '../../hooks/useSocialProfile',
    );
    const seen: boolean[] = [];
    const Probe = () => {
      const { loading } = actual.useSocialProfile({ idToken: 'header.eyJzdWIiOiJkZXYtZXZlIn0.sig' });
      seen.push(loading);
      return null;
    };
    render(<Probe />);
    expect(seen[0]).toBe(true);
  });

  it('reports nothing pending when there is no token, because nothing will be fetched', async () => {
    const actual = await vi.importActual<typeof import('../../hooks/useSocialProfile')>(
      '../../hooks/useSocialProfile',
    );
    const seen: boolean[] = [];
    const Probe = () => {
      const { loading } = actual.useSocialProfile({ idToken: null });
      seen.push(loading);
      return null;
    };
    render(<Probe />);
    expect(seen[0]).toBe(false);
  });
});
