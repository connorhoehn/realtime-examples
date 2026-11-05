/**
 * The transcript's document cards and chips, once their document is gone.
 * The page asks once per referenced document (not per message) and the
 * library's ChatPanel renders the answer: muted, "No longer available", no Open.
 */
import { render, screen, cleanup, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ChatPanel } from '@connorhoehn/ui-components/social';

const documents = [
  { id: 'doc-live', title: 'RFC', type: 'custom', createdBy: 'dev-eve' },
  { id: 'doc-mine', title: 'Mine', type: 'custom', createdBy: 'dev-dave' },
];
vi.mock('../../providers/DocumentsDomainProvider', () => ({
  useDocumentsDomainOptional: () => ({ documents, trashedDocuments: [], presence: {} }),
}));

import { resetDocumentProbes, resolveDocumentAvailability, useDocumentsUnavailable } from '../useDocumentAvailability';

const statusFor: Record<string, number> = { 'doc-live': 200, 'doc-gone': 404 };
const fetchMock = vi.fn(async (url: string) => {
  const id = decodeURIComponent(String(url).split('/api/documents/')[1].split('/')[0]);
  return new Response('{}', { status: statusFor[id] ?? 500 });
});
beforeEach(() => { resetDocumentProbes(); fetchMock.mockClear(); vi.stubGlobal('fetch', fetchMock); });
afterEach(() => { cleanup(); vi.unstubAllGlobals(); });

const at = '2026-09-24T10:00:00Z';
const messages = [
  { id: 'm1', clientId: 'c1', displayName: 'Hank', content: 'Probe', timestamp: at, metadata: { share: { kind: 'document', id: 'doc-gone', title: 'Probe' } } },
  { id: 'm2', clientId: 'c1', displayName: 'Hank', content: 'again', timestamp: at, metadata: { share: { kind: 'document', id: 'doc-gone', title: 'Probe' } } },
  { id: 'm3', clientId: 'c1', displayName: 'Hank', content: 'RFC', timestamp: at, metadata: { share: { kind: 'document', id: 'doc-live', title: 'RFC' } } },
  { id: 'm4', clientId: 'c1', displayName: 'Hank', content: 'see #Probe #Mine', timestamp: at, metadata: { documents: [{ id: 'doc-gone', label: 'Probe' }, { id: 'doc-mine', label: 'Mine' }] } },
];

function Transcript() {
  const unavailable = useDocumentsUnavailable(['doc-gone', 'doc-live', 'doc-mine'], { userId: 'dev-dave', idToken: 'tok' });
  return <ChatPanel messages={messages} onSend={() => {}} onOpenDocument={() => {}} documentUnavailable={unavailable} />;
}

describe('document cards whose document is gone', () => {
  it('reads "No longer available", muted, with no Open; a live card is unchanged', async () => {
    render(<Transcript />);
    await waitFor(() => expect(document.querySelectorAll('[data-testid="document-activity-card"][data-unavailable="gone"]')).toHaveLength(2));
    const cards = screen.getAllByTestId('document-activity-card');
    const live = cards.find((c) => c.getAttribute('data-document-id') === 'doc-live')!;
    expect(live).not.toHaveAttribute('data-unavailable');
    // Exactly one Open: the live card's.
    expect(screen.getAllByTestId('document-activity-card-open')).toHaveLength(1);
    expect(screen.getAllByTestId('document-activity-card-unavailable')[0]).toHaveTextContent('No longer available');
    const goneChip = screen.getAllByTestId('chat-message-docref').find((c) => c.getAttribute('data-document-id') === 'doc-gone')!;
    expect(goneChip).toBeDisabled();
  });

  it('asks once per document id, not per message, and never about your own listed document', async () => {
    render(<Transcript />);
    await waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(2));
    const asked = fetchMock.mock.calls.map(([u]) => String(u));
    expect(asked.some((u) => u.includes('doc-mine'))).toBe(false);
  });
});

describe('resolveDocumentAvailability', () => {
  it('combines the server answer with the broadcast list', () => {
    expect(resolveDocumentAvailability(undefined, undefined, 'me')).toBe('checking');
    expect(resolveDocumentAvailability(undefined, {}, 'me')).toBe('available');
    expect(resolveDocumentAvailability('ok', undefined, 'me')).toBe('available');
    expect(resolveDocumentAvailability('unknown', undefined, 'me')).toBe('available');
    expect(resolveDocumentAvailability('forbidden', {}, 'me')).toBe('forbidden');
    expect(resolveDocumentAvailability('not-found', undefined, 'me')).toBe('gone');
    expect(resolveDocumentAvailability('not-found', { createdBy: 'eve' }, 'me')).toBe('forbidden');
    expect(resolveDocumentAvailability('not-found', { createdBy: 'me' }, 'me')).toBe('available');
  });
});
