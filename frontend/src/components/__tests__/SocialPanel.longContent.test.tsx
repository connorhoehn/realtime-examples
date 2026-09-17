// The page at the limits its own form allows.
//
// Display name caps at 50 characters and bio at 160, so those lengths are not
// hypothetical — they are reachable by typing. A card that only looks right
// with "Eve Thompson" in it is a card that has not been finished.
import { render, screen, cleanup } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { ProfileCard } from '../SocialPanel';

afterEach(cleanup);

// Exactly the caps the form enforces.
const NAME_50 = 'Bartholomew Fitzwilliam-Harrington III, PhD, MBA!!';
const BIO_160 = 'Staff platform engineer across the realtime gateway, the document pipeline and the ingest side of the house. Ask me about backpressure, or about the audit.';

const big = {
  id: 'dev-bart',
  displayName: NAME_50,
  bio: BIO_160,
  avatarUrl: null,
  visibility: 'public' as const,
  email: 'bartholomew.fitzwilliam-harrington@a-rather-long-domain.example',
};

describe('ProfileCard — content at the caps the form allows', () => {
  it('shows the whole name and the whole bio, rather than cutting them', () => {
    render(<ProfileCard user={big} isOwnProfile onSave={vi.fn()} />);
    expect(screen.getByText(NAME_50)).toBeInTheDocument();
    expect(screen.getByText(BIO_160)).toBeInTheDocument();
  });

  it('lets the long name WRAP instead of holding one line open', () => {
    // A nowrap name would push the chips and the Edit button off the card.
    render(<ProfileCard user={big} isOwnProfile onSave={vi.fn()} />);
    expect(screen.getByText(NAME_50).className).not.toMatch(/whitespace-nowrap|truncate/);
  });

  it('keeps the bio to three lines, so the card cannot grow without bound', () => {
    render(<ProfileCard user={big} isOwnProfile onSave={vi.fn()} />);
    expect(screen.getByText(BIO_160).className).toMatch(/line-clamp-3/);
  });

  it('still shows the chips and the action beside a name that long', () => {
    render(<ProfileCard user={big} isOwnProfile onSave={vi.fn()} />);
    expect(screen.getByText('Public')).toBeInTheDocument();
    expect(screen.getByTestId('profile-record-calls-state')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /edit profile/i })).toBeInTheDocument();
  });

  it('does not let a long email stretch the card', () => {
    render(<ProfileCard user={big} isOwnProfile onSave={vi.fn()} />);
    const line = screen.getByTestId('profile-account-email');
    expect(line).toHaveTextContent(big.email);
    // Either it wraps or it truncates — what it must not do is force a width.
    expect(line.className).not.toMatch(/whitespace-nowrap/);
  });

  it('opens the editor with the long values intact, not clipped to fit', () => {
    render(<ProfileCard user={big} isOwnProfile onSave={vi.fn()} startEditing />);
    expect(screen.getByLabelText(/display name/i)).toHaveValue(NAME_50);
    expect(screen.getByLabelText(/^bio$/i)).toHaveValue(BIO_160);
  });

  it('warns that the bio is at its limit', () => {
    // The counter only appears near the end; at exactly the cap it must.
    render(<ProfileCard user={big} isOwnProfile onSave={vi.fn()} startEditing />);
    expect(screen.getByText(/characters left/i)).toBeInTheDocument();
  });
});
