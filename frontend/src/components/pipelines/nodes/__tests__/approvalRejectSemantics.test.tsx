// "How many approvers must say yes" was true, and left the reader to assume
// the mirror image. The executor decides the gate on the FIRST reject without
// waiting for the rest, routes down `rejected`, and records a run-level
// rejection so the run settles rejected rather than completed — whatever
// requiredCount says.

import { describe, it, expect, vi } from 'vitest';
import type { ReactNode } from 'react';

vi.mock('../../../../contexts/IdentityContext', () => ({
  useIdentityContext: () => ({
    userId: 'test-user', displayName: 'Test User',
    userEmail: 'test@example.com', idToken: 'test-token', onSignOut: () => {},
  }),
  IdentityProvider: ({ children }: { children: ReactNode }) => <>{children}</>,
}));

vi.mock('../../../../contexts/PresenceContext', () => ({
  usePresenceContext: () => ({ presenceUsers: [], currentClientId: 'test-user', setTyping: () => {} }),
  PresenceProvider: ({ children }: { children: ReactNode }) => <>{children}</>,
}));
import { render, screen } from '@testing-library/react';
import ApprovalConfig from '../approval/ApprovalConfig';
import type { ApprovalNodeData } from '../../../../types/pipeline';

function show(data: Partial<ApprovalNodeData> = {}) {
  render(
    <ApprovalConfig
      data={{ type: 'approval', approvers: ['alice'], requiredCount: 2, ...data } as ApprovalNodeData}
      onChange={() => {}}
    />,
  );
}

describe('ApprovalConfig — reject semantics', () => {
  it('says one rejection decides the gate without waiting', () => {
    show();
    expect(screen.getByText(/One rejection decides it either way/i)).toBeTruthy();
  });

  it('says the run finishes rejected, not completed', () => {
    show();
    expect(screen.getByText(/finishes as rejected rather than completed/i)).toBeTruthy();
  });

  it('still says what the count itself governs', () => {
    show();
    expect(screen.getByText(/How many approvers must say yes/i)).toBeTruthy();
  });
});
