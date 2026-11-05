// frontend/src/components/pipelines/stepOutputs/DeckRevisionOutputCard.tsx
//
// The run detail card for the `write` step of a `deck-revise` run — the
// pipeline a composer edit runs as (REVIEW.md "Composer edits run as
// pipelines"). It answers the three questions a person opening that run has:
// which slides changed, which revision was written (on top of which), and where
// the deck is now.
//
// ## Where the slides come from
//
// The write step's output carries ids only (`revisionId`, `changedSlideIds`),
// no `slides[]` — unlike a `deck` step. So the card reads the presentation's
// revision list once (`usePresentationDocument`, the hook `/documents/<id>`
// uses), picks the ONE revision this step wrote — never the head, which a
// later edit may have moved — and shows only the slides it changed, through
// the same `PresentationView` + `useSlidePreviews` pair the deck card uses.
//
// ## Honest states
//
// pending/running   → skeleton ("Saving the revision…").
// failed            → the step's error, verbatim.
// written: false    → "Nothing changed", the model's summary, no slides.
//
// The summary is the check step's: the model's own claim with any sentence
// the measurements contradict dropped, then "Measured: Title: 3 → 2 words".
// The same facts are chips under it (`facts[]`), with "Asked the model again"
// when the first proposal missed what the instruction counted.
// revision missing  → the ids from the output, and a line saying the revision
//                     list does not have it (never a guessed slide).

import { useCallback, useMemo, useState } from 'react';
import {
  Button,
  Card,
  Chip,
  Inline,
  NoAccessState,
  SkeletonCard,
  Stack,
  Text,
} from '@connorhoehn/ui-components/shared';
import { PresentationView, type PresentationRevision } from '@connorhoehn/ui-components/doc-editor';
import type { DeckRevisionStepOutput } from '../../../types/pipeline';
import {
  deckHeadingSubtitle,
  usePresentationDocument,
  useSlidePreviews,
  type PresentationRevisionView,
} from '../../doc-editor/presentationDocument';
import { downloadRevisionFile } from './downloadRevisionFile';

export interface DeckRevisionOutputCardProps {
  output: DeckRevisionStepOutput | null;
  state: 'pending' | 'running' | 'completed' | 'failed';
  error?: string | undefined;
  idToken: string | null;
  /** Opens `/documents/<documentId>`; omitted, no button is drawn. */
  onOpen?: (documentId: string) => void;
  'data-testid'?: string;
}

export function DeckRevisionOutputCard({
  output,
  state,
  error,
  idToken,
  onOpen,
  'data-testid': testId = 'deck-revision-output-card',
}: DeckRevisionOutputCardProps) {
  const [slideIndex, setSlideIndex] = useState(1);
  const written = !!output?.written && !!output.revisionId;

  // Only fetched when there is a revision to show. An empty documentId with a
  // null token is the hook's "do nothing" input.
  const doc = usePresentationDocument({
    documentId: output?.documentId ?? '',
    idToken: written ? idToken : null,
    // The revision this run wrote may be older than the list's newest page.
    focusRevisionId: written ? output?.revisionId ?? null : null,
  });

  const title = output?.artifacts?.[0]?.title ?? doc.title;
  // The deck's own heading, under the name, where it says something the name does not.
  const subtitle = deckHeadingSubtitle(title, doc.revisions.find((rev) => rev.id === output?.revisionId)?.heading);

  // The revision this step wrote, narrowed to the slides it changed.
  const changed: PresentationRevisionView | undefined = useMemo(() => {
    if (!written || !output) return undefined;
    const full = doc.revisions.find((rev) => rev.id === output.revisionId);
    if (!full) return undefined;
    const ids = new Set(output.changedSlideIds);
    return { ...full, slides: full.slides.filter((slide) => ids.has(slide.id)) };
  }, [written, output, doc.revisions]);

  const totalSlides = useMemo(() => {
    if (!output?.revisionId) return undefined;
    return doc.revisions.find((rev) => rev.id === output.revisionId)?.slideCount;
  }, [output, doc.revisions]);

  const previews = useSlidePreviews(output?.documentId ?? '', changed, idToken);

  const viewRevisions = useMemo<PresentationRevision[]>(() => {
    if (!changed) return [];
    return [{
      id: changed.id,
      label: changed.label,
      createdAt: changed.createdAt,
      // PresentationView pages by `index` against the slide COUNT, so the
      // changed subset is renumbered 1..n (the deck's own index read "Slide 5
      // of 1" live); the slide's place in the deck moves into its title.
      slides: changed.slides.map((slide, position) => {
        const src = previews[slide.id];
        return {
          id: slide.id,
          index: position + 1,
          title: `${slide.title} (slide ${slide.index})`,
          ...(src ? { preview: <img src={src} alt={slide.title} className="max-h-[52vh] w-full object-contain" /> } : {}),
        };
      }),
    }];
  }, [changed, previews]);

  const download = useCallback(() => {
    if (!output?.revisionId || !idToken) return;
    void downloadRevisionFile(output.documentId, output.revisionId, title, idToken);
  }, [output, idToken, title]);

  if (state === 'failed') {
    return (
      <Card padding="md" data-testid={`${testId}-failed`}>
        <Stack gap="sm">
          <Inline align="center" gap="sm">
            <Chip tone="danger" size="sm">Revision not saved</Chip>
          </Inline>
          <Text className="whitespace-pre-wrap break-words font-mono text-[12px] text-danger-fg">
            {error || 'The step failed and recorded no reason.'}
          </Text>
        </Stack>
      </Card>
    );
  }

  if (!output) {
    return (
      <Card padding="md" data-testid={`${testId}-pending`}>
        <Stack gap="sm">
          <Chip tone="neutral" size="sm">{state === 'running' ? 'Saving the revision…' : 'Not started'}</Chip>
          <SkeletonCard width="100%" height="160px" rounded="lg" />
        </Stack>
      </Card>
    );
  }

  const changedCount = output.changedSlideIds.length;
  const unreadable = changed ? changed.slides.filter((slide) => !previews[slide.id]).length : 0;
  const notice = changed && unreadable > 0
    ? `${unreadable} of ${changed.slides.length} changed slide previews could not be read. The .pptx download is unaffected.`
    : null;

  return (
    <Card padding="md" data-testid={testId}>
      <Stack gap="sm">
        <Inline align="center" gap="sm" wrap>
          {written ? (
            <Chip tone="success" size="sm" data-testid={`${testId}-revision`}>{`${output.revisionId} written`}</Chip>
          ) : (
            <Chip tone="neutral" size="sm" data-testid={`${testId}-unchanged`}>Nothing changed</Chip>
          )}
          {output.baseRevisionId && (
            <Chip tone="neutral" size="sm" data-testid={`${testId}-base`}>{`from ${output.baseRevisionId}`}</Chip>
          )}
          {output.rebasedOnto && (
            <Chip tone="warning" size="sm" data-testid={`${testId}-rebased`}>{`rebased onto ${output.rebasedOnto}`}</Chip>
          )}
          {written && (
            <Chip tone="neutral" size="sm" data-testid={`${testId}-changed`}>
              {`${changedCount} slide${changedCount === 1 ? '' : 's'} changed${totalSlides ? ` of ${totalSlides}` : ''}`}
            </Chip>
          )}
          {onOpen && (
            <Button
              size="sm"
              variant="ghost"
              className="ml-auto"
              onClick={() => onOpen(output.documentId)}
              data-testid={`${testId}-open`}
            >
              Open presentation
            </Button>
          )}
        </Inline>

        {output.summary && (
          <Text className="text-[13px] leading-[1.5] text-text-primary" data-testid={`${testId}-summary`}>
            {output.summary}
          </Text>
        )}
        {((output.facts?.length ?? 0) > 0 || output.retried) && (
          <Inline align="center" gap="xs" wrap data-testid={`${testId}-facts`}>
            {(output.facts ?? []).map((fact) => (
              <Chip key={fact} tone="neutral" size="sm" data-testid={`${testId}-fact`}>{fact}</Chip>
            ))}
            {output.retried && (
              <Chip tone="warning" size="sm" data-testid={`${testId}-retried`}>Asked the model again</Chip>
            )}
          </Inline>
        )}

        {written && changed && changed.slides.length > 0 && (
          <PresentationView
            title={title}
            {...(subtitle ? { subtitle } : {})}
            revisions={viewRevisions}
            revisionId={changed.id}
            onRevisionChange={() => {}}
            slideIndex={Math.min(slideIndex, changed.slides.length)}
            onSlideChange={setSlideIndex}
            onDownload={idToken ? download : undefined}
            downloadLabel="Download .pptx"
            state="ready"
            maxSlideWidth={720}
            {...(notice ? { notice } : {})}
            data-testid={`${testId}-view`}
          />
        )}
        {written && doc.state === 'no-access' && (
          <NoAccessState resource="this presentation" size="sm" testId={`${testId}-no-access`} />
        )}
        {written && !changed && doc.state !== 'loading' && doc.state !== 'no-access' && (
          <Text className="text-[11px] leading-[1.5] text-text-secondary" data-testid={`${testId}-missing`}>
            {doc.state === 'error'
              ? `The revision list could not be read (${doc.error ?? 'unknown error'}).`
              : `${output.revisionId} is not in this presentation's revision list.`}
          </Text>
        )}

        {(output.warnings ?? []).map((line) => (
          <Text key={line} className="text-[11px] leading-[1.5] text-text-secondary" data-testid={`${testId}-warning`}>
            {line}
          </Text>
        ))}
      </Stack>
    </Card>
  );
}

export default DeckRevisionOutputCard;
