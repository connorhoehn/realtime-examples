// frontend/src/components/ingest/__tests__/DocTypeProposalsPage.test.tsx
//
// Coverage for the DocType promotion-queue page (hub#2184). Verifies
// empty state, row rendering with field chips, Promote / Reject wiring,
// error banner.

import type { ReactNode } from 'react';
import { describe, test, expect, beforeEach, afterEach, vi } from 'vitest';
import { act, fireEvent, render, screen } from '@testing-library/react';
import { MemoryRouter } from 'react-router';
import type { DocTypeProposalRow } from '../../../hooks/useDocTypeProposals';

vi.mock('../../../contexts/IdentityContext', () => ({
  useIdentityContext: () => ({
    userId: 'op',
    displayName: 'Op',
    userEmail: 'op@example.com',
    idToken: 'tok',
    onSignOut: () => {},
  }),
  IdentityProvider: ({ children }: { children: ReactNode }) => <>{children}</>,
}));

let state: { proposals: DocTypeProposalRow[]; loading: boolean; error: string | null };
const promoteSpy = vi.fn(async () => {});
const rejectSpy = vi.fn(async () => {});

vi.mock('../../../hooks/useDocTypeProposals', () => ({
  useDocTypeProposals: () => ({
    proposals: state.proposals,
    loading: state.loading,
    error: state.error,
    refresh: vi.fn(async () => {}),
    promote: promoteSpy,
    reject: rejectSpy,
  }),
}));

import DocTypeProposalsPage from '../DocTypeProposalsPage';

function makeProposal(over: Partial<DocTypeProposalRow> = {}): DocTypeProposalRow {
  return {
    proposalId: 'p-1',
    sourceId: 'src-jira',
    signature: 'application/json|json',
    sampleIngestIds: ['it-1', 'it-2', 'it-3'],
    proposedName: 'JiraIssue',
    proposedDescription: 'A typed shape for Jira issue export JSON.',
    proposedFields: [
      { name: 'key', sectionType: 'text', required: true },
      { name: 'summary', sectionType: 'text', required: true },
      { name: 'priority', sectionType: 'enum', required: false },
    ],
    reasoning: 'Cluster of 3 unmapped JSON files all share keys: key, summary, priority.',
    status: 'pending',
    createdAt: '2026-04-23T01:00:00.000Z',
    ...over,
  };
}

beforeEach(() => {
  state = { proposals: [], loading: false, error: null };
  promoteSpy.mockClear();
  rejectSpy.mockClear();
});

afterEach(() => {
  vi.restoreAllMocks();
});

function renderPage() {
  return render(
    <MemoryRouter>
      <DocTypeProposalsPage />
    </MemoryRouter>,
  );
}

describe('DocTypeProposalsPage', () => {
  test('shows empty state when no proposals are pending', () => {
    renderPage();
    expect(screen.getByTestId('proposals-empty')).toBeTruthy();
  });

  test('renders proposal rows with proposed name + field chips + sample count', () => {
    state.proposals = [makeProposal()];
    renderPage();
    expect(screen.getByTestId('proposal-row-p-1')).toBeTruthy();
    expect(screen.getByText('JiraIssue')).toBeTruthy();
    expect(screen.getByText('3 samples')).toBeTruthy();
    // required field has trailing asterisk; optional doesn't.
    expect(screen.getByText('key*')).toBeTruthy();
    expect(screen.getByText('priority')).toBeTruthy();
  });

  test('Promote calls hook.promote with proposalId', async () => {
    state.proposals = [makeProposal({ proposalId: 'promote-me' })];
    renderPage();
    await act(async () => {
      fireEvent.click(screen.getByTestId('proposal-promote-promote-me'));
    });
    expect(promoteSpy).toHaveBeenCalledWith('promote-me');
  });

  test('Reject calls hook.reject with proposalId', async () => {
    state.proposals = [makeProposal({ proposalId: 'reject-me' })];
    renderPage();
    await act(async () => {
      fireEvent.click(screen.getByTestId('proposal-reject-reject-me'));
    });
    expect(rejectSpy).toHaveBeenCalledWith('reject-me');
  });

  test('error banner displays when hook surfaces an error', () => {
    state.error = 'HTTP 500';
    renderPage();
    expect(screen.getByTestId('proposals-error')).toBeTruthy();
  });
});
