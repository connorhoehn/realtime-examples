// "No followers yet" is a claim about the answer. It must not be made before
// the question is answered, or after it failed.
//
// `useFriends` exposed `loading` and `error` and SocialPanel read neither, so
// a failed or in-flight load of your people rendered as an empty state saying
// "When someone follows you, they'll appear here." — a confident statement of
// fact about a request that had not succeeded.
import { render, screen, cleanup } from '@testing-library/react';
import { MemoryRouter } from 'react-router';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { SocialGraphPanel, profilePageDescription, publicProfileToUserProfile } from '../SocialPanel';

afterEach(cleanup);

const bob = publicProfileToUserProfile(
  { userId: 'dev-bob', displayName: 'Bob Martinez', avatarUrl: '', visibility: 'public', hasProfile: true },
  'following',
  () => 'Bob Martinez',
);

const panel = (props: Record<string, unknown> = {}) => render(
  <MemoryRouter>
    <SocialGraphPanel
      followers={[]} following={[]} friends={[]}
      followStates={{}} onFollowChange={vi.fn()}
      {...props}
    />
  </MemoryRouter>,
);

describe('SocialGraphPanel — before and instead of an answer', () => {
  it('says nothing about your followers while it is still asking', () => {
    panel({ loading: true });
    expect(screen.getByTestId('social-graph-list-skeleton')).toBeInTheDocument();
    expect(screen.queryByTestId('social-graph-empty-followers')).toBeNull();
  });

  it('says the load failed, rather than that nobody follows you', () => {
    panel({ loadError: 'Your people could not be loaded. (500)' });
    expect(screen.getByTestId('social-graph-load-error')).toHaveTextContent('could not be loaded');
    expect(screen.queryByTestId('social-graph-empty-followers')).toBeNull();
  });

  it('still says the honest empty state when the answer really is nobody', () => {
    panel({ loading: false, loadError: null });
    expect(screen.getByTestId('social-graph-empty-followers')).toBeInTheDocument();
    expect(screen.queryByTestId('social-graph-load-error')).toBeNull();
  });

  it('shows the people it already has rather than a skeleton over them', () => {
    // A refresh sets `loading` again; replacing a list you can already read
    // with shimmer would be a backwards step.
    panel({ followers: [bob], loading: true });
    expect(screen.getByText('Bob Martinez')).toBeInTheDocument();
    expect(screen.queryByTestId('social-graph-list-skeleton')).toBeNull();
  });

  it('keeps showing people even if a later refresh fails', () => {
    panel({ followers: [bob], loadError: 'Your people could not be loaded. (500)' });
    expect(screen.getByText('Bob Martinez')).toBeInTheDocument();
  });

  it('hides the placeholder from a screen reader — it is shapes, not content', () => {
    panel({ loading: true });
    expect(screen.getByTestId('social-graph-list-skeleton')).toHaveAttribute('aria-hidden');
  });

  // A count is an answer too. "Followers (0)" beside a panel saying the load
  // failed is the same false claim in a smaller font.
  it('shows no count while it is still asking', () => {
    panel({ loading: true });
    expect(screen.getByRole('tab', { name: 'Followers' })).toBeInTheDocument();
    expect(screen.queryByRole('tab', { name: 'Followers (0)' })).toBeNull();
  });

  it('shows no count when the load failed', () => {
    panel({ loadError: 'Your people could not be loaded. (500)' });
    expect(screen.getByRole('tab', { name: 'Friends' })).toBeInTheDocument();
  });

  it('counts what it does have, even mid-refresh', () => {
    panel({ followers: [bob], loading: true });
    expect(screen.getByRole('tab', { name: 'Followers (1)' })).toBeInTheDocument();
    // The lists it has no answer for still say nothing.
    expect(screen.getByRole('tab', { name: 'Friends' })).toBeInTheDocument();
  });

  it('counts zero once zero is the answer', () => {
    panel({ loading: false, loadError: null });
    expect(screen.getByRole('tab', { name: 'Followers (0)' })).toBeInTheDocument();
  });
});

// ---------------------------------------------------------------------------

// What the page says about itself has to match what it lets you choose.
describe('profilePageDescription', () => {
  it('claims nothing about reach before the profile is known', () => {
    expect(profilePageDescription(undefined)).toBe('How you appear to other people here.');
  });

  it('says the workspace when you are public', () => {
    expect(profilePageDescription('public')).toMatch(/everyone else in the workspace/);
  });

  it('does not claim the whole workspace when you are private', () => {
    // The page offered a Private setting and then described itself as though
    // it were always Public, while its own hint said the opposite.
    expect(profilePageDescription('private')).toMatch(/people you share a conversation with/);
    expect(profilePageDescription('private')).not.toMatch(/everyone/);
  });
});
