// The DM recording consent lives on the profile form. Locks: the switch
// reflects the saved flag, flipping it reaches onSave as `recordCalls`, and
// the read view states the decision in words.
import { render, screen, fireEvent, cleanup, waitFor, within } from '@testing-library/react';
import { MemoryRouter } from 'react-router';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { ProfileCard, SocialGraphPanel, publicProfileToUserProfile } from '../SocialPanel';

afterEach(cleanup);

const grace = { id: 'dev-grace', displayName: 'Grace', bio: '', avatarUrl: null, visibility: 'public' as const };

describe('ProfileCard — Record my DM calls', () => {
  it('saves the consent flag with the rest of the profile', async () => {
    const onSave = vi.fn().mockResolvedValue(undefined);
    render(<ProfileCard user={grace} isOwnProfile onSave={onSave} startEditing />);
    const toggle = screen.getByTestId('profile-record-calls');
    expect(toggle).toHaveAttribute('aria-checked', 'false');
    fireEvent.click(toggle);
    expect(toggle).toHaveAttribute('aria-checked', 'true');
    fireEvent.click(screen.getByRole('button', { name: /save changes/i }));
    await waitFor(() => expect(onSave).toHaveBeenCalledTimes(1));
    expect(onSave.mock.calls[0][0]).toMatchObject({ displayName: 'Grace', recordCalls: true });
  });

  it('starts from the saved flag and can turn it off', async () => {
    const onSave = vi.fn().mockResolvedValue(undefined);
    render(<ProfileCard user={{ ...grace, recordCalls: true }} isOwnProfile onSave={onSave} startEditing />);
    const toggle = screen.getByTestId('profile-record-calls');
    expect(toggle).toHaveAttribute('aria-checked', 'true');
    fireEvent.click(toggle);
    fireEvent.click(screen.getByRole('button', { name: /save changes/i }));
    await waitFor(() => expect(onSave).toHaveBeenCalled());
    expect(onSave.mock.calls[0][0]).toMatchObject({ recordCalls: false });
  });

  it('tells the person which way the decision currently is', () => {
    const { unmount } = render(<ProfileCard user={{ ...grace, recordCalls: true }} isOwnProfile onSave={vi.fn()} />);
    expect(screen.getByTestId('profile-record-calls-state')).toHaveTextContent('Records DM calls');
    unmount();
    render(<ProfileCard user={grace} isOwnProfile onSave={vi.fn()} />);
    expect(screen.getByTestId('profile-record-calls-state')).toHaveTextContent('DM calls not recorded');
  });

  // Consent is the owner's; another person's card must not claim it either way.
  it('says nothing about recording on someone else\'s profile', () => {
    render(<ProfileCard user={grace} isOwnProfile={false} onSave={vi.fn()} />);
    expect(screen.queryByTestId('profile-record-calls-state')).not.toBeInTheDocument();
  });
});

describe('ProfileCard — which account this is', () => {
  it('states the address on your own profile', () => {
    // The page's whole subject is "how you appear", and it never said which
    // identity it was describing. With dev sign-in and several seeded people
    // about, that is a real question.
    render(<ProfileCard user={{ ...grace, email: 'grace@local.dev' }} isOwnProfile onSave={vi.fn()} />);
    expect(screen.getByTestId('profile-account-email')).toHaveTextContent('grace@local.dev');
  });

  it('never prints somebody else\'s address', () => {
    render(<ProfileCard user={{ ...grace, email: 'grace@local.dev' }} isOwnProfile={false} onSave={vi.fn()} />);
    expect(screen.queryByTestId('profile-account-email')).not.toBeInTheDocument();
  });

  it('says nothing rather than an empty line when there is no address', () => {
    render(<ProfileCard user={grace} isOwnProfile onSave={vi.fn()} />);
    expect(screen.queryByTestId('profile-account-email')).not.toBeInTheDocument();
  });
});

describe('the social graph\'s empty states offer a way through', () => {
  // The ONLY Follow button in the app is the one on a row inside these lists,
  // so somebody with three empty tabs could not follow anybody from anywhere —
  // and "Find people to follow from the profile list above" pointed at a list
  // that does not exist.
  const panel = () => render(
    <MemoryRouter>
      <SocialGraphPanel followers={[]} following={[]} friends={[]} followStates={{}} onFollowChange={vi.fn()} />
    </MemoryRouter>,
  );

  it('sends you to Contacts from Following, which is where the people are', () => {
    panel();
    fireEvent.click(screen.getByText('Following (0)'));
    const empty = screen.getByTestId('social-graph-empty-following');
    expect(empty).toHaveTextContent('Contacts');
    expect(within(empty).getByRole('button', { name: /browse contacts/i })).toBeInTheDocument();
  });

  it('offers nothing to press on Followers, which is not something you can go and do', () => {
    // A button there would be a lie about the model: you cannot make somebody
    // follow you.
    panel();
    const empty = screen.getByTestId('social-graph-empty-followers');
    expect(within(empty).queryByRole('button')).toBeNull();
  });

  it('never tells you to use a list that is not on the page', () => {
    panel();
    fireEvent.click(screen.getByText('Following (0)'));
    expect(screen.getByTestId('social-graph-empty-following')).not.toHaveTextContent(/list above/i);
  });
});

describe('a person in the graph is called by their name', () => {
  // The social API answers with the ID AS THE DISPLAY NAME for anybody who has
  // never written a social profile — truthfully, since it does not know what
  // they are called. Presence does. So a list of people you follow read
  // "dev-alice" while the same person was "Alice Chen" everywhere else.
  const nameOf = (id: string) => (id === 'dev-alice' ? 'Alice Chen' : id);

  it('resolves an id standing in for a name', () => {
    const p = { userId: 'dev-alice', displayName: 'dev-alice', avatarUrl: '', visibility: 'private' as const };
    expect(publicProfileToUserProfile(p, 'following', nameOf).displayName).toBe('Alice Chen');
  });

  it('keeps a real name the server did know', () => {
    // A profile that HAS a name is the authority on it; the directory does not
    // get to overrule what somebody typed about themselves.
    const p = { userId: 'dev-alice', displayName: 'Alice C.', avatarUrl: '', visibility: 'public' as const };
    expect(publicProfileToUserProfile(p, 'following', nameOf).displayName).toBe('Alice C.');
  });

  it('falls back to the id when nobody knows the name', () => {
    const p = { userId: 'dev-ghost', displayName: 'dev-ghost', avatarUrl: '', visibility: 'private' as const };
    expect(publicProfileToUserProfile(p, 'following', nameOf).displayName).toBe('dev-ghost');
  });
});
