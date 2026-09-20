import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { WorkSharingFormValue } from '@connorhoehn/ui-components/graph';
import type { CollaborationRequest } from '../contracts';
import type { WorkGraphApiClient, WorkSharingGrant } from '../api';
import { OwnerWorkGraphControls } from '../OwnerWorkGraphControls';

interface SharingControlProps {
  state: string;
  value: WorkSharingFormValue;
  saving?: boolean;
  error?: string;
  onPause(): void;
}

const sharing = vi.hoisted(() => ({ props: null as SharingControlProps | null }));

vi.mock('@connorhoehn/ui-components/graph', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@connorhoehn/ui-components/graph')>();
  return {
    ...actual,
    WorkSharingControls: (props: SharingControlProps) => {
      sharing.props = props;
      return <div data-testid="sharing-controls-mock" data-state={props.state} />;
    },
  };
});

const grant: WorkSharingGrant = {
  schemaVersion: 1,
  id: 'grant-1',
  organizationId: 'org-1',
  ownerId: 'owner',
  audience: { kind: 'people', personIds: ['reader'] },
  selection: { nodeIds: ['node-1'], edgeIds: ['edge-1'], disclosure: 'details' },
  state: 'paused',
  createdAt: '2026-09-19T10:00:00.000Z',
  updatedAt: '2026-09-19T11:00:00.000Z',
  expiresAt: '2026-09-19T18:00:00.000Z',
  revision: 4,
};

const requested: CollaborationRequest = {
  schemaVersion: 1,
  id: 'request-1',
  organizationId: 'org-1',
  requesterId: 'reader-a',
  ownerId: 'owner',
  target: { kind: 'node', id: 'node-1' },
  capability: 'edit-document',
  state: 'requested',
  createdAt: '2026-09-19T11:00:00.000Z',
  updatedAt: '2026-09-19T11:00:00.000Z',
  expiresAt: '2026-09-19T17:00:00.000Z',
  revision: 2,
};

const accepted: CollaborationRequest = {
  ...requested,
  id: 'request-2',
  requesterId: 'reader-b',
  capability: 'observe-terminal',
  state: 'accepted',
  expiresAt: '2026-09-19T16:30:00.000Z',
  revision: 5,
};

function api(overrides: Partial<WorkGraphApiClient> = {}): WorkGraphApiClient {
  return {
    listSharingGrants: vi.fn().mockResolvedValue([grant]),
    listCollaborationRequests: vi.fn().mockResolvedValue([requested, accepted]),
    createSharingGrant: vi.fn(),
    updateSharingGrant: vi.fn().mockResolvedValue(grant),
    updateCollaborationRequest: vi.fn().mockResolvedValue(requested),
    ...overrides,
  } as unknown as WorkGraphApiClient;
}

beforeEach(() => { sharing.props = null; });

describe('owner work graph persistence controls', () => {
  it('hydrates the current grant and renders exact incoming capability/expiry with lifecycle actions', async () => {
    const client = api();
    render(<OwnerWorkGraphControls api={client} nodes={[]} edges={[]} />);

    await waitFor(() => expect(sharing.props?.state).toBe('paused'));
    expect(sharing.props?.value).toMatchObject({
      audience: { kind: 'people', personIds: ['reader'] },
      selectedNodeIds: ['node-1'],
      selectedEdgeIds: ['edge-1'],
      disclosure: 'details',
      expiresAt: '2026-09-19T18:00:00.000Z',
    });
    expect(screen.getByText('edit-document · requested')).toBeInTheDocument();
    expect(screen.getByText('Expires 2026-09-19T17:00:00.000Z')).toBeInTheDocument();
    expect(screen.getByText('observe-terminal · accepted')).toBeInTheDocument();
    expect(screen.getByText('Expires 2026-09-19T16:30:00.000Z')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Accept' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Decline' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Revoke' })).toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: 'Accept' }));
    await waitFor(() => expect(client.updateCollaborationRequest).toHaveBeenCalledWith(
      'request-1', { expectedRevision: 2, action: 'accept' },
    ));
    await waitFor(() => expect(client.listCollaborationRequests).toHaveBeenCalledTimes(2));

    fireEvent.click(screen.getByRole('button', { name: 'Revoke' }));
    await waitFor(() => expect(client.updateCollaborationRequest).toHaveBeenCalledWith(
      'request-2', { expectedRevision: 5, action: 'revoke' },
    ));

    act(() => sharing.props?.onPause());
    await waitFor(() => expect(client.updateSharingGrant).toHaveBeenCalledWith(
      'grant-1', { expectedRevision: 4, action: 'pause' },
    ));
    await waitFor(() => expect(client.listSharingGrants).toHaveBeenCalledTimes(2));
  });

  it('shows generic load errors without surfacing private server details', async () => {
    const client = api({
      listSharingGrants: vi.fn().mockRejectedValue(new Error('private grant detail')),
      listCollaborationRequests: vi.fn().mockRejectedValue(new Error('private request detail')),
    });
    render(<OwnerWorkGraphControls api={client} nodes={[]} edges={[]} />);

    await waitFor(() => expect(sharing.props?.error).toBe('Sharing settings could not be loaded.'));
    expect(await screen.findByText('Collaboration requests could not be loaded.')).toBeInTheDocument();
    expect(screen.queryByText(/private .* detail/)).not.toBeInTheDocument();
  });
});
