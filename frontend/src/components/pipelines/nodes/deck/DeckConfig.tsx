// frontend/src/components/pipelines/nodes/deck/DeckConfig.tsx
//
// Config panel for `deck` nodes — the step that renders a validated DeckSpec
// into a real .pptx plus one SVG per slide and files it as a revision of a
// presentation document. Authored against platform-api's
// `src/deck/DeckStepHandler.ts`; see `DeckNodeData` in types/pipeline.ts.
//
// Shaped like AgentConfig (same FormField wiring, same hint placement, the
// same clickable `{{ context.* }}` pills on the one templated field) so the
// step kinds the agent loop generates read as one family with the `agent`
// steps they sit between.
//
// ## Why nothing here is marked required
//
// The handler resolves its spec from `specFrom`, then inline `spec`, then four
// fallback context paths (`$.steps.draft.text`, `$.steps.plan.text`, `$.spec`,
// `$.deckSpec`). A node that configures none of the three still runs and
// usually succeeds, because the step before it left a draft in context. So a
// required-dot on `specFrom` would be a false claim, and refusing to save
// without one would refuse a node the server accepts. The panel states where
// the spec will be looked for instead — which is the thing an author actually
// cannot see from the field.
//
// The inline `spec` is deliberately NOT an editable JSON blob here. It is
// written by the `[deck-fixture]` path as a pinned spec, and hand-editing a
// DeckSpec in a 350px rail — with no validation until the run fails — is worse
// than not offering it. It is shown, read-only, as a slide-count summary, and
// the place to edit a deck is the presentation editor at `/documents/<id>`.

import { FormField, Input, Chip, Stack } from '@connorhoehn/ui-components';
import type { DeckNodeData } from '../../../../types/pipeline';
import CodeEditor from '../../../shared/CodeEditor';

export interface DeckConfigProps {
  data: DeckNodeData;
  onChange: (patch: Partial<DeckNodeData>) => void;
}

/**
 * Where a deck spec actually comes from in a generated loop.
 *
 * `$.steps.<agentNodeId>.text` is what the planner writes — the agent step
 * that drafts the deck, named by its node id — so the pill is shown in the
 * shape the planner uses rather than as an invented example. The rest are the
 * handler's own fallback paths, in the order it tries them, so an author can
 * see what will be read when this field is left empty.
 */
const SPEC_VARIABLES = [
  'context.steps',
  '$.steps.draft.text',
  '$.steps.plan.text',
  '$.spec',
  '$.deckSpec',
];

/** The slides of a pinned inline spec, when there is one. Never edits it. */
function inlineSlideCount(spec: unknown): number | null {
  if (!spec || typeof spec !== 'object') return null;
  const slides = (spec as { slides?: unknown }).slides;
  return Array.isArray(slides) ? slides.length : null;
}

function inlineTitle(spec: unknown): string | null {
  if (!spec || typeof spec !== 'object') return null;
  const title = (spec as { title?: unknown }).title;
  return typeof title === 'string' && title ? title : null;
}

export function DeckConfig({ data, onChange }: DeckConfigProps) {
  const slideCount = inlineSlideCount(data.spec);
  const pinnedTitle = inlineTitle(data.spec);
  const hasInlineSpec = data.spec != null;

  return (
    <Stack gap="md">
      <FormField
        label="Deck title"
        hint="Overrides the presentation's title. Left empty, the deck's own spec.title is used."
      >
        {(wiring) => (
          <Input
            {...wiring}
            value={data.title ?? ''}
            placeholder="From the spec"
            onChange={(e) => onChange({ title: e.target.value })}
            data-testid="deck-title"
          />
        )}
      </FormField>

      <div>
        <FormField
          label="Spec from"
          hint="A context path or {{ context.x }} template. Resolves to the DeckSpec object, or to the JSON text a model answered with — the handler parses either."
        >
          {() => (
            <CodeEditor
              language="template"
              value={data.specFrom ?? ''}
              onChange={(next) => onChange({ specFrom: next })}
              variables={SPEC_VARIABLES}
              minLines={2}
              placeholder="$.steps.agent:s4.text"
              aria-label="Spec from"
            />
          )}
        </FormField>
        <div className="mt-1 text-[11px] text-neutral" data-testid="deck-spec-fallback-hint">
          {hasInlineSpec
            ? 'This node carries a pinned spec, which is used before this path is read.'
            : 'Left empty, the step looks in $.steps.draft.text, then $.steps.plan.text, then $.spec, then $.deckSpec.'}
        </div>
      </div>

      {hasInlineSpec && (
        <FormField
          label="Pinned spec"
          hint="Written by the deck-fixture path. Read-only here — edit the deck in the presentation editor."
        >
          {() => (
            <div className="flex flex-wrap items-center gap-1.5" data-testid="deck-inline-spec">
              <Chip tone="info" size="sm">
                {slideCount == null ? 'Spec present' : `${slideCount} slide${slideCount === 1 ? '' : 's'}`}
              </Chip>
              {pinnedTitle && (
                <span className="text-[11px] text-text-secondary">{pinnedTitle}</span>
              )}
            </div>
          )}
        </FormField>
      )}

      <div>
        <FormField
          label="Document ID"
          hint="The presentation to add a revision to."
        >
          {(wiring) => (
            <Input
              {...wiring}
              value={data.documentId ?? ''}
              placeholder="A new presentation"
              onChange={(e) => onChange({ documentId: e.target.value })}
              data-testid="deck-document-id"
            />
          )}
        </FormField>
        <div className="mt-1 text-[11px] text-neutral">
          Left empty, the step creates a new presentation for whoever asked — which is what
          a generated loop does. It never revises a document that is not a presentation:
          it files a new one and says which document it displaced.
        </div>
      </div>
    </Stack>
  );
}

export default DeckConfig;
