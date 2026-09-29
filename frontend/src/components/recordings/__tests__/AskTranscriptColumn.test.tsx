import { act, render, screen, waitFor } from '@testing-library/react';
import { MemoryRouter, Route, Routes, useLocation } from 'react-router';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { ReactNode } from 'react';
import { AskTranscriptColumn } from '../AskTranscriptColumn';
import { WorkGraphWorkspaceProvider, useWorkGraphWorkspace } from '../../../work-graph/workspace';

const h = vi.hoisted(() => ({
  askTranscript: vi.fn(),
  onSend: null as null | ((text: string) => unknown),
  privacy: null as null | string,
  onPrivacyChange: null as null | ((next: 'visible' | 'hidden') => void),
  draftHtml: null as null | string,
  real: false,
  props: null as null | Record<string, unknown>,
  documents: [] as Array<Record<string, unknown>>,
}));

vi.mock('../../../contexts/IdentityContext', () => ({
  useIdentityContext: () => ({ userId: 'frank', displayName: 'Frank', idToken: 'tok' }),
}));
vi.mock('../../../work-graph/api', () => ({
  createWorkGraphApiClient: () => ({ askTranscript: h.askTranscript }),
}));
vi.mock('../../../providers/DocumentsDomainProvider', () => ({
  useDocumentsDomainOptional: () => ({ documents: h.documents }),
}));
vi.mock('@connorhoehn/ui-components/social/rich-composer', async (importOriginal) => {
  const actual = await importOriginal<Record<string, unknown>>();
  const Real = actual.ContextComposer as (props: Record<string, unknown>) => JSX.Element;
  return {
    ...actual,
    ContextComposer: (props: {
      context: { kind: string; id: string };
      modes?: readonly string[];
      draft?: { html?: string };
      privacy?: 'visible' | 'hidden';
      onPrivacyChange?: (next: 'visible' | 'hidden') => void;
      onSearchDocuments?: (query: string) => unknown;
      onSend: (message: { text: string; html: string; mentions: never[]; files: File[] }) => unknown;
      disabled?: boolean;
      composerTestId?: string;
    }) => {
      h.props = props;
      if (h.real) return <Real {...props} />;
      h.onSend = (text: string) => props.onSend({ text, html: '', mentions: [], files: [] });
      h.privacy = props.privacy ?? null;
      h.onPrivacyChange = props.onPrivacyChange ?? null;
      h.draftHtml = props.draft?.html ?? null;
      return <div data-testid={props.composerTestId} data-privacy={props.privacy} data-disabled={String(!!props.disabled)} />;
    },
  };
});

const ask = {
  from: '/social/chat/dm/dev-connor',
  transcriptNodeId: 'wg_node_transcript',
  personId: 'dev-connor',
  day: '2026-09-21',
  timezone: 'America/New_York',
  question: 'What did Connor and Frank decide about release risks before noon?',
};

let heldFor: (channel: string) => ReturnType<ReturnType<typeof useWorkGraphWorkspace>['privateCards']>;
let where = '';

function Probe() {
  const workspace = useWorkGraphWorkspace();
  heldFor = workspace.privateCards;
  where = useLocation().pathname;
  return null;
}

function renderColumn(children: ReactNode) {
  return render(
    <MemoryRouter initialEntries={['/social/recordings/rec-1']}>
      <WorkGraphWorkspaceProvider>
        <Probe />
        <Routes>
          <Route path="/social/recordings/rec-1" element={children} />
          <Route path="/social/chat/dm/dev-connor" element={<p>conversation</p>} />
        </Routes>
      </WorkGraphWorkspaceProvider>
    </MemoryRouter>,
  );
}

beforeEach(() => {
  h.askTranscript.mockReset();
  h.onSend = null;
  h.privacy = null;
  h.draftHtml = null;
  h.real = false;
  h.props = null;
  h.documents = [];
});
afterEach(() => vi.restoreAllMocks());

describe('asking a transcript from the recording it came from', () => {
  it('opens hidden, with the drafted question already in the composer', () => {
    renderColumn(<AskTranscriptColumn ask={ask} />);
    expect(screen.getByTestId('ask-transcript-composer')).toHaveAttribute('data-privacy', 'hidden');
    expect(h.draftHtml).toContain('release risks before noon');
    expect(screen.getByTestId('ask-transcript-privacy-note')).toHaveTextContent('Nothing is sent until you post it');
  });

  it('holds the answer as a private card in the originating conversation and goes back to it', async () => {
    h.askTranscript.mockResolvedValue({
      answer: 'Connor and Frank agreed Frank owns the gateway rollback.',
      citations: [{ segmentId: 'seg-2', at: '2026-09-21T12:47:00.000Z', speaker: 'Frank' }],
      grounding: 'meeting-transcript',
    });
    renderColumn(<AskTranscriptColumn ask={ask} />);

    await act(async () => { await h.onSend!(ask.question); });

    expect(h.askTranscript).toHaveBeenCalledWith('wg_node_transcript', {
      personId: 'dev-connor',
      day: '2026-09-21',
      timezone: 'America/New_York',
      question: ask.question,
    });
    // The DM channel is derived from the path it came in on, not carried.
    const held = heldFor('chat:dm:dev-connor:frank');
    expect(held).toHaveLength(1);
    expect(held[0].text).toContain('Frank owns the gateway rollback');
    expect(held[0].note).toBe('Only you can see this — post it when it is ready.');
    // Citations become ordinary opaque work references, resolved by each reader.
    expect(held[0].metadata.workReferences).toEqual([{
      version: 1,
      personId: 'dev-connor',
      day: '2026-09-21',
      timezone: 'America/New_York',
      target: { kind: 'node', id: 'wg_node_transcript', anchorId: 'seg-2' },
    }]);
    await waitFor(() => expect(where).toBe('/social/chat/dm/dev-connor'));
  });

  it('carries the chosen privacy into what the card says about itself', async () => {
    h.askTranscript.mockResolvedValue({ answer: 'Yes.', citations: [], grounding: 'meeting-transcript' });
    renderColumn(<AskTranscriptColumn ask={ask} />);

    act(() => { h.onPrivacyChange!('visible'); });
    await waitFor(() => expect(screen.getByTestId('ask-transcript-composer')).toHaveAttribute('data-privacy', 'visible'));
    await act(async () => { await h.onSend!('Did we agree?'); });

    const [card] = heldFor('chat:dm:dev-connor:frank');
    expect(card.metadata.privacy).toBe('visible');
    expect(card.note).toBe('Waiting in this conversation — post it when it is ready.');
  });

  it('asks nothing when the link does not say which conversation it belongs to', async () => {
    renderColumn(<AskTranscriptColumn ask={{ ...ask, from: null }} />);
    expect(screen.getByTestId('ask-transcript-composer')).toHaveAttribute('data-disabled', 'true');
    await act(async () => { await h.onSend!('anything?'); });
    expect(h.askTranscript).not.toHaveBeenCalled();
  });

  it('is the conversation composer in Chat only, with `#` searching documents', () => {
    h.documents = [{ id: 'doc-1', title: 'Release risks', updatedAt: '2026-09-20T00:00:00.000Z' }];
    renderColumn(<AskTranscriptColumn ask={ask} />);
    expect(h.props).toMatchObject({
      context: { kind: 'conversation', id: 'chat:dm:dev-connor:frank' },
      modes: ['chat'],
      allowAttachments: false,
    });
    expect(h.props?.onSearchPeople).toBeUndefined();
    const search = h.props?.onSearchDocuments as (q: string) => Array<{ label?: string }>;
    expect(search('release').map((item) => item.label)).toContain('Release risks');
  });

  it('reads its one mode as a label, not a menu', () => {
    h.real = true;
    renderColumn(<AskTranscriptColumn ask={ask} />);
    const pill = screen.getByTestId('ask-transcript-composer-mode-pill');
    expect(pill).toHaveAttribute('data-single-mode', 'true');
    expect(screen.queryByTestId('ask-transcript-composer-mode-menu')).toBeNull();
  });
});
