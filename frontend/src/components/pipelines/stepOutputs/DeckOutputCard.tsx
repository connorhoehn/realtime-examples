// frontend/src/components/pipelines/stepOutputs/DeckOutputCard.tsx
//
// The run detail card for a `deck` step's output — the one that shows the
// slides the step actually rendered, instead of the JSON it recorded.
//
// ## Nothing here draws a slide
//
// The 16:9 frame, the `‹ n of N ›` pager, the revision switch and the download
// button are all `PresentationView` (ui-components/doc-editor), the same
// component `/documents/<id>` opens a read-only deck with. The bytes are
// fetched by `useSlidePreviews` (components/doc-editor/presentationDocument),
// the same hook that page uses. This card is composition: it turns one step
// output into the props those two already take, and adds the two links out.
//
// ## Why it does not list the document's revisions
//
// `usePresentationDocument` would fetch every revision of the presentation,
// and a deck a later run revised would then show v3 on v1's step card. A run
// card is a record of what THIS step produced, so the revision is built from
// the step's own `slides[]` — which carries exactly the `{ id, index, title,
// previewHandle }` projection the revisions route returns — and the card shows
// that one revision and says so.
//
// ## Honest states
//
// pending/running → a skeleton, because bytes ARE coming.
// failed          → the step's own error, verbatim.
// completed, but a slide's SVG will not load → that slide is reported absent
// in the notice line and the `.pptx` download is explicitly still offered,
// since an unreadable preview says nothing about the file.

import { useCallback, useMemo, useState } from 'react';
import { Button, Card, Chip, Inline, SkeletonCard, Stack, Text } from '@connorhoehn/ui-components';
import { PresentationView, type PresentationRevision } from '@connorhoehn/ui-components/doc-editor';
import type { DeckStepOutput } from '../../../types/pipeline';
import type { PresentationRevisionView } from '../../doc-editor/presentationDocument';
import { useSlidePreviews } from '../../doc-editor/presentationDocument';
import { PLATFORM_API_URL } from '../../../utils/platformApi';

export interface DeckOutputCardProps {
  /** The step's persisted output. Null while the step has not produced one. */
  output: DeckStepOutput | null;
  /** The step's run state, so the card can be pending rather than empty. */
  state: 'pending' | 'running' | 'completed' | 'failed';
  /** The step's error, shown verbatim when `state` is 'failed'. */
  error?: string | undefined;
  idToken: string | null;
  /**
   * Opens the presentation at `/documents/<documentId>`. A callback rather than
   * an href because `Button` is a real button — and because the caller is the
   * only thing that knows to carry the `?as=` dev identity onto the link.
   * Omitted, no button is drawn: an offer that goes nowhere is worse than none.
   */
  onOpen?: (documentId: string) => void;
  'data-testid'?: string;
}

/** `71924 → '70 KB'`. The .pptx size, in the units a person reads. */
function formatBytes(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) return '';
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${Math.round(bytes / 1024)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

export function DeckOutputCard({
  output,
  state,
  error,
  idToken,
  onOpen,
  'data-testid': testId = 'deck-output-card',
}: DeckOutputCardProps) {
  const [slideIndex, setSlideIndex] = useState(1);

  // The one revision this step wrote, in the shape `useSlidePreviews` takes.
  // `createdAt`/`createdBy` are not on the step output and are not invented:
  // the empty strings are never rendered — PresentationView labels the
  // revision from `label`.
  const revision: PresentationRevisionView | undefined = useMemo(() => {
    if (!output) return undefined;
    return {
      id: output.revisionId,
      label: output.revisionId,
      createdAt: '',
      createdBy: '',
      slideCount: output.slideCount,
      slides: output.slides,
    };
  }, [output]);

  const previews = useSlidePreviews(output?.documentId ?? '', revision, idToken);

  const viewRevisions = useMemo<PresentationRevision[]>(() => {
    if (!output || !revision) return [];
    return [{
      id: revision.id,
      label: revision.label,
      createdAt: revision.createdAt,
      slides: output.slides.map((slide) => {
        const src = previews[slide.id];
        return {
          id: slide.id,
          index: slide.index,
          title: slide.title,
          // Absent stays absent: no placeholder stands in for a slide, because
          // a placeholder is indistinguishable from a slide rendered empty.
          ...(src ? { preview: <img src={src} alt={slide.title} className="max-h-[52vh] w-full object-contain" /> } : {}),
        };
      }),
    }];
  }, [output, revision, previews]);

  const download = useCallback(() => {
    if (!output || !idToken) return;
    void (async () => {
      try {
        const res = await fetch(
          `${PLATFORM_API_URL}/api/documents/${encodeURIComponent(output.documentId)}/revisions/${encodeURIComponent(output.revisionId)}/file`,
          { headers: { authorization: `Bearer ${idToken}` } },
        );
        if (!res.ok) throw new Error(`the file answered ${res.status}`);
        const blob = await res.blob();
        const url = URL.createObjectURL(blob);
        const link = document.createElement('a');
        link.href = url;
        link.download = `${output.title.replace(/[^\w.-]+/g, '-')}-${output.revisionId}.pptx`;
        link.rel = 'noopener';
        document.body.appendChild(link);
        link.click();
        link.remove();
        window.setTimeout(() => URL.revokeObjectURL(url), 0);
      } catch {
        // The button stays. Nothing is claimed to have downloaded.
      }
    })();
  }, [output, idToken]);

  if (state === 'failed') {
    return (
      <Card padding="md" data-testid={`${testId}-failed`}>
        <Stack gap="sm">
          <Inline align="center" gap="sm">
            <Chip tone="danger" size="sm">Deck failed</Chip>
          </Inline>
          <Text className="whitespace-pre-wrap break-words font-mono text-[12px] text-danger-fg">
            {error || 'The step failed and recorded no reason.'}
          </Text>
        </Stack>
      </Card>
    );
  }

  if (!output) {
    // Pending or running: the step has not answered yet. A skeleton says "not
    // yet"; an empty state would claim it produced nothing.
    return (
      <Card padding="md" data-testid={`${testId}-pending`}>
        <Stack gap="sm">
          <Chip tone="neutral" size="sm">{state === 'running' ? 'Rendering deck…' : 'Deck not started'}</Chip>
          <SkeletonCard width="100%" height="220px" rounded="lg" />
        </Stack>
      </Card>
    );
  }

  // The handler writes the displacement into `notices` too, so the card said
  // the same thing twice (seen live on run 4ff03bd4). The line above already
  // says it — and adds whether the deck still cites the page — so a notice
  // naming the displaced document is dropped here.
  const displacedTitle = output.displacedDocument?.title;
  const notices = (output.notices ?? []).filter((line) => !(displacedTitle && line.includes(displacedTitle)));

  const unreadable = output.slides.filter((slide) => !previews[slide.id]).length;
  const notice = unreadable > 0
    ? `${unreadable} of ${output.slides.length} slide previews could not be read. The .pptx download is unaffected.`
    : null;

  return (
    <Card padding="md" data-testid={testId}>
      <Stack gap="sm">
        <Inline align="center" gap="sm" wrap>
          <Chip tone="success" size="sm" data-testid={`${testId}-revision`}>{output.revisionId}</Chip>
          <Chip tone="neutral" size="sm">{output.slideCount} slide{output.slideCount === 1 ? '' : 's'}</Chip>
          {output.pptxSizeBytes > 0 && (
            <Chip tone="neutral" size="sm">{formatBytes(output.pptxSizeBytes)}</Chip>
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

        <PresentationView
          title={output.title}
          revisions={viewRevisions}
          revisionId={output.revisionId}
          // One revision: the switch has nothing to switch to, and this card is
          // about the one this step wrote.
          onRevisionChange={() => {}}
          slideIndex={slideIndex}
          onSlideChange={setSlideIndex}
          onDownload={idToken ? download : undefined}
          downloadLabel="Download .pptx"
          state="ready"
          // The card is a row in a step tree, so its height is whatever the
          // content makes it — not a definite box the 16:9 cap can measure
          // against. Without a width cap the frame grew to the full card
          // width (~1,100px was measured here) while the slide inside kept
          // its natural size, and the deck read as a small picture marooned
          // in grey. 720px is a 16:9 slide at a comfortable reading size.
          maxSlideWidth={720}
          {...(notice ? { notice } : {})}
          data-testid={`${testId}-view`}
        />

        {/* The deck says what it could not do, in its own words.
            One interpolated string, not a sentence assembled from elements:
            `Text` renders a flex row, and a whitespace-only child between two
            flex items is an anonymous flex item the spec drops — which is how
            this line first shipped reading "a revision ofFixture agenda". */}
        {output.displacedDocument && (
          <Text className="text-[11px] leading-[1.5] text-text-secondary" data-testid={`${testId}-displaced`}>
            {`Filed as a new presentation rather than a revision of ${output.displacedDocument.title}, which is a ${output.displacedDocument.type}.${output.citesDisplacedDocument ? ' The deck still cites it.' : ''}`}
          </Text>
        )}
        {notices.map((line) => (
          <Text key={line} className="text-[11px] leading-[1.5] text-text-secondary" data-testid={`${testId}-notice`}>
            {line}
          </Text>
        ))}
      </Stack>
    </Card>
  );
}

export default DeckOutputCard;
