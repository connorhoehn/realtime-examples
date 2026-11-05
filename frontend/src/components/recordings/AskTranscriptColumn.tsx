// frontend/src/components/recordings/AskTranscriptColumn.tsx
//
// "Ask this transcript", on the recording it came from.
//
// ## Why this column exists here and not beside the graph
//
// The transcript pane already has an in-place Ask tab. This is the other
// journey: from a transcript node in someone's activity graph, "Ask" takes the
// reader to the RECORDING — where the meeting actually is, with the player and
// the full transcript beside them — and brings the conversation's composer
// along so the answer lands back where the question came from.
//
// ## Nothing here is hidden on the wire
//
// There is no hidden-message concept in this product and this does not invent
// one. "Hidden" is the app's existing private-run card: a message held in the
// reader's own browser, labelled "Only you can see this", posted only if they
// choose to. The composer's privacy toggle picks between holding the answer
// that way and holding it ready to post. Either way the send button asks the
// transcript — it never puts anything in the conversation by itself.
//
// ## What is authorized where
//
// The URL carries the transcript node, the scope it lives in and a drafted
// question. None of that is a grant: `askTranscript` re-authorizes the
// transcript for this viewer on every call, and answers only from what they
// may read.

import { useCallback, useMemo, useState } from 'react';
import { useNavigate } from 'react-router';
import { Banner, Button, PageSection, useToastOptional } from '@connorhoehn/ui-components/shared';
import { ContextComposer, type RichChatDraft } from '@connorhoehn/ui-components/social/rich-composer';
import { useIdentityContext } from '../../contexts/IdentityContext';
import { PLATFORM_API_URL } from '../../utils/platformApi';
import { createWorkGraphApiClient } from '../../work-graph/api';
import { useWorkGraphWorkspace } from '../../work-graph/workspace';
import { channelFromConversationPath } from '../../chat/conversationPath';
import type { WorkGraphAskInRecordings } from '../../chat/workGraphPanel';
import { WORK_GRAPH_DEFAULT_RETURN } from '../../chat/workGraphPanel';
import { useDocumentsDomainOptional } from '../../providers/DocumentsDomainProvider';
import { documentArgumentItem, searchDocuments } from '../../chat/commands/deps';

export interface AskTranscriptColumnProps {
  ask: WorkGraphAskInRecordings & { from: string | null };
  /** The recording the reader is looking at, named in the answer's note. */
  recordingLabel?: string;
}

/** A question is a draft, not a message: the composer starts with words in it. */
function draftHtml(question: string): string {
  const escaped = question
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;');
  return `<p>${escaped}</p>`;
}

function plainText(html: string): string {
  return html
    .replace(/<br\s*\/?>/gi, ' ')
    .replace(/<\/p>/gi, ' ')
    .replace(/<[^>]*>/g, '')
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&nbsp;/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

export function AskTranscriptColumn({ ask, recordingLabel }: AskTranscriptColumnProps) {
  const identity = useIdentityContext();
  const navigate = useNavigate();
  const toastApi = useToastOptional();
  const workspace = useWorkGraphWorkspace();
  const [privacy, setPrivacy] = useState<'visible' | 'hidden'>('hidden');
  const [asking, setAsking] = useState(false);

  const api = useMemo(() => createWorkGraphApiClient({
    baseUrl: PLATFORM_API_URL,
    getAccessToken: () => identity.idToken,
  }), [identity.idToken]);

  // The conversation the answer belongs to — derived from the path the reader
  // came in on, not carried as a channel id, so a tampered link cannot address
  // a conversation they were never in.
  const channel = ask.from ? channelFromConversationPath(ask.from, identity.userId) : null;
  const destination = ask.from ?? WORK_GRAPH_DEFAULT_RETURN;

  // `#` names a document in the question, with the same search the
  // conversation composer and `/open` use. Without a documents domain `#` is
  // off. A picked document reaches the question as its title, in the text.
  const documents = useDocumentsDomainOptional()?.documents;
  const searchDocs = useCallback(
    (query: string) => searchDocuments(documents ?? [], query).map(documentArgumentItem),
    [documents],
  );

  const [draft, setDraft] = useState<RichChatDraft | undefined>(
    ask.question ? { html: draftHtml(ask.question), files: [] } : undefined,
  );

  const submit = useCallback(async (text: string) => {
    const question = plainText(text || draft?.html || '');
    if (!question) return false;
    if (!channel) {
      toastApi?.toast('This link does not say which conversation the answer belongs to.', { type: 'error' });
      return false;
    }
    setAsking(true);
    try {
      const result = await api.askTranscript(ask.transcriptNodeId, {
        personId: ask.personId,
        day: ask.day,
        timezone: ask.timezone,
        question,
      });
      const id = `ask:${ask.transcriptNodeId}:${Date.now()}`;
      workspace.holdPrivateCard({
        id,
        channel,
        // The answer, and the question it answers — a card that shows only the
        // answer is unreadable a conversation later.
        text: result.answer ?? 'This transcript does not say.',
        metadata: {
          kind: 'transcript-answer',
          question,
          privacy,
          grounding: result.grounding,
          ...(recordingLabel ? { recording: recordingLabel } : {}),
          // Citations ride as ordinary work references, so the card gets the
          // same authorized chips every other referencing message gets — each
          // resolved by whoever reads it, never by what was sent.
          ...(result.citations.length > 0
            ? {
              workReferences: result.citations.map((citation) => ({
                version: 1 as const,
                personId: ask.personId,
                day: ask.day,
                timezone: ask.timezone,
                target: { kind: 'node' as const, id: ask.transcriptNodeId, anchorId: citation.segmentId },
              })),
            }
            : {}),
        },
        note: privacy === 'hidden'
          ? 'Only you can see this — post it when it is ready.'
          : 'Waiting in this conversation — post it when it is ready.',
        createdAt: new Date().toISOString(),
      });
      setDraft(undefined);
      navigate(destination);
      return true;
    } catch (error) {
      toastApi?.toast(
        error instanceof Error && error.message ? error.message : 'That question could not be asked.',
        { type: 'error' },
      );
      return false;
    } finally {
      setAsking(false);
    }
  }, [api, ask, channel, destination, draft, navigate, privacy, recordingLabel, toastApi, workspace]);

  return (
    <aside
      className="w-[360px] shrink-0 overflow-y-auto border-l border-border px-4 py-4"
      data-testid="ask-transcript-column"
    >
      <PageSection
        title="Ask this transcript"
        description="Answered only from what you are authorized to read."
      >
        <div className="flex flex-col gap-3">
          <Banner variant="info" layout="stacked" data-testid="ask-transcript-privacy-note">
            {privacy === 'hidden'
              ? 'The answer is held for you alone in that conversation. Nothing is sent until you post it.'
              : 'The answer waits in that conversation for you to post it. Nothing is sent automatically.'}
          </Banner>
          {/* The conversation's composer, in Chat only (a static label, no
              mode menu). The send button asks the transcript — nothing is
              posted — so no files and no mentions; the privacy toggle picks
              how the answer is held. */}
          <ContextComposer
            context={{ kind: 'conversation', id: channel ?? 'ask-transcript', title: 'Ask this transcript' }}
            modes={['chat']}
            modePlaceholders={{ chat: 'Anything for me?' }}
            draft={draft}
            onDraftChange={(next) => setDraft(next)}
            onSend={(message) => submit(message.text)}
            disabled={asking || !channel}
            allowAttachments={false}
            privacy={privacy}
            onPrivacyChange={setPrivacy}
            {...(documents ? { onSearchDocuments: searchDocs } : {})}
            data-testid="ask-transcript-composer-dock"
            composerTestId="ask-transcript-composer"
          />
          <Button
            variant="ghost"
            size="sm"
            onClick={() => navigate(destination)}
            data-testid="ask-transcript-back"
          >
            Back to the conversation
          </Button>
        </div>
      </PageSection>
    </aside>
  );
}

export default AskTranscriptColumn;
