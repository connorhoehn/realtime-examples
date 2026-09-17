// The only way into the follow feature, and what it did when it went wrong.
//
// `onClick={() => { void (following ? unfollow(id) : follow(id)) }}` dropped
// the promise on the floor. A refusal — the server's 409, an expired session,
// a network failure — changed nothing on screen and said nothing: the row did
// not move, which is indistinguishable from not having pressed it. Nothing
// stopped a second press either, which is what the 409 is answering.
import { render, screen, fireEvent, cleanup, waitFor } from '@testing-library/react';
import { MemoryRouter } from 'react-router';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const h = vi.hoisted(() => ({
  following: [] as Array<{ userId: string }>,
  follow: vi.fn(),
  unfollow: vi.fn(),
}));

vi.mock('../../contexts/IdentityContext', () => ({
  useIdentityContext: () => ({ idToken: 't', userId: 'dev-eve', displayName: 'Eve' }),
}));
vi.mock('../../providers/HangoutDomainProvider', () => ({
  useHangoutDomain: () => ({ openHangout: vi.fn() }),
}));
vi.mock('../../hooks/usePeopleDirectory', () => ({
  usePeopleDirectory: () => [{ userId: 'dev-alice', displayName: 'Alice Chen', online: true }],
}));
vi.mock('../../hooks/useFriends', () => ({
  useFriends: () => ({ following: h.following, follow: h.follow, unfollow: h.unfollow }),
}));

import { ContactsPage } from '../ContactsPage';

let release: () => void = () => {};
beforeEach(() => {
  h.following = [];
  h.follow = vi.fn();
  h.unfollow = vi.fn();
});
afterEach(() => { release(); release = () => {}; cleanup(); });

const renderPage = () => render(<MemoryRouter><ContactsPage /></MemoryRouter>);
const followBtn = () => screen.getByTestId('contact-follow-dev-alice');

describe('Contacts — following someone', () => {
  it('says so when the server refuses, instead of just not moving', async () => {
    h.follow = vi.fn().mockRejectedValue(new Error('Already following'));
    renderPage();
    fireEvent.click(followBtn());
    await waitFor(() =>
      expect(screen.getByTestId('contacts-follow-error')).toHaveTextContent('Already following'));
  });

  it('has a message even when the failure carries none', async () => {
    h.follow = vi.fn().mockRejectedValue('boom');
    renderPage();
    fireEvent.click(followBtn());
    await waitFor(() =>
      expect(screen.getByTestId('contacts-follow-error')).toHaveTextContent(/did not work/i));
  });

  it('sends one request however many times it is pressed', async () => {
    h.follow = vi.fn(() => new Promise<void>((r) => { release = r; }));
    renderPage();
    fireEvent.click(followBtn());
    fireEvent.click(followBtn());
    fireEvent.click(followBtn());
    await waitFor(() => expect(h.follow).toHaveBeenCalledTimes(1));
  });

  it('shows it is working, and names the state rather than the action', async () => {
    h.follow = vi.fn(() => new Promise<void>((r) => { release = r; }));
    renderPage();
    fireEvent.click(followBtn());
    await waitFor(() => expect(followBtn()).toBeDisabled());
    expect(followBtn()).toHaveAttribute('aria-label', 'Following Alice Chen, in progress');
  });

  it('lets go once the server answers', async () => {
    h.follow = vi.fn(() => new Promise<void>((r) => { release = r; }));
    renderPage();
    fireEvent.click(followBtn());
    await waitFor(() => expect(followBtn()).toBeDisabled());
    release();
    await waitFor(() => expect(followBtn()).not.toBeDisabled());
  });

  it('unfollows through the same guarded path', async () => {
    h.following = [{ userId: 'dev-alice' }];
    h.unfollow = vi.fn().mockResolvedValue(undefined);
    renderPage();
    expect(followBtn()).toHaveAttribute('aria-label', 'Unfollow Alice Chen');
    fireEvent.click(followBtn());
    await waitFor(() => expect(h.unfollow).toHaveBeenCalledWith('dev-alice'));
  });

  it('clears a previous failure when you try again', async () => {
    h.follow = vi.fn().mockRejectedValueOnce(new Error('nope')).mockResolvedValueOnce(undefined);
    renderPage();
    fireEvent.click(followBtn());
    await screen.findByTestId('contacts-follow-error');
    fireEvent.click(followBtn());
    await waitFor(() => expect(screen.queryByTestId('contacts-follow-error')).toBeNull());
  });
});
