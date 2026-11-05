// Phase 51 / hub#71 — Link Block editor renderer.
//
// Stores an array of { label, url } pairs in section.metadata.links.
// The editor lets the user add/remove rows, edit label and url inline.
//
// Styling: `FormField` + `Input` for the label/url fields, `Button
// variant="link"` for remove/add, `InlineAlert` for invalid-URL feedback,
// `Inline` for row layout — ui-components + Tailwind v4 token classes
// only, no inline `style={{...}}`.
//
// Two things considered and NOT used:
//  - `Card`: this renderer already renders inside SectionBlock's own
//    `Card` (SectionBlock.tsx) — wrapping again here would double the
//    card chrome, same reasoning as DecisionsReaderRenderer vs.
//    ReaderSectionCard.
//  - `Skeleton`/`SkeletonCard`: there is no async link-preview fetch here
//    to show a loading state for — this editor only edits label/url text
//    the caller already has. Adding a loading preview would be new
//    functionality, not a style migration, so it's left out; the piece
//    to reach for if a preview feature lands is `SkeletonCard` (the only
//    skeleton this library ships).
//
// FormField labels are visually hidden (`labelClassName="sr-only"`) so
// each row keeps its original compact look — label/url intent is still
// conveyed by placeholder text — while giving every input a real
// accessible label instead of relying on the placeholder alone.

import { Button, FormField, Inline, InlineAlert, Input } from '@connorhoehn/ui-components/shared';
import type { SectionRendererProps } from '../types';

interface LinkRow { label: string; url: string }
interface LinksMeta { links?: LinkRow[] }

function readLinks(section: SectionRendererProps['section']): LinkRow[] {
  const m = (section.metadata ?? {}) as LinksMeta;
  return Array.isArray(m.links) ? m.links : [];
}

function isValidUrl(value: string): boolean {
  if (!value) return true;
  try {
    new URL(value);
    return true;
  } catch {
    return false;
  }
}

export default function LinkBlockEditorRenderer({
  section, editable, onUpdateSection,
}: SectionRendererProps) {
  const links = readLinks(section);

  const setLinks = (next: LinkRow[]): void => {
    onUpdateSection?.({
      metadata: { ...(section.metadata ?? {}), links: next },
    });
  };

  const addLink = (): void => setLinks([...links, { label: '', url: '' }]);
  const updateLink = (idx: number, patch: Partial<LinkRow>): void => {
    setLinks(links.map((l, i) => i === idx ? { ...l, ...patch } : l));
  };
  const removeLink = (idx: number): void => {
    setLinks(links.filter((_, i) => i !== idx));
  };

  return (
    <div data-testid={`link-block-editor-${section.id}`} className="flex flex-col gap-1.5">
      {links.length === 0 && (
        <div
          data-testid={`link-block-empty-${section.id}`}
          className="py-1 text-xs italic text-text-tertiary"
        >
          No links yet.
        </div>
      )}
      {links.map((l, idx) => {
        const urlInvalid = !isValidUrl(l.url);
        return (
          <div key={idx} className="flex flex-col gap-1">
            <Inline gap="xs" align="center">
              <FormField label="Label" labelClassName="sr-only" className="flex-1">
                {(wiring) => (
                  <Input
                    {...wiring}
                    type="text"
                    size="sm"
                    data-testid={`link-block-label-${section.id}-${idx}`}
                    value={l.label}
                    placeholder="Label"
                    onChange={(e) => updateLink(idx, { label: e.target.value })}
                    disabled={!editable}
                  />
                )}
              </FormField>
              <FormField label="URL" labelClassName="sr-only" className="flex-[2]">
                {(wiring) => (
                  <Input
                    {...wiring}
                    type="url"
                    size="sm"
                    invalid={urlInvalid}
                    data-testid={`link-block-url-${section.id}-${idx}`}
                    value={l.url}
                    placeholder="https://example.com"
                    onChange={(e) => updateLink(idx, { url: e.target.value })}
                    disabled={!editable}
                  />
                )}
              </FormField>
              {editable && (
                <Button
                  type="button"
                  variant="link"
                  size="sm"
                  data-testid={`link-block-remove-${section.id}-${idx}`}
                  onClick={() => removeLink(idx)}
                  className="shrink-0 px-1.5 text-danger-fg hover:text-danger-fg"
                >
                  ×
                </Button>
              )}
            </Inline>
            {urlInvalid && (
              <InlineAlert tone="warning" data-testid={`link-block-url-invalid-${section.id}-${idx}`}>
                Enter a valid URL, e.g. https://example.com
              </InlineAlert>
            )}
          </div>
        );
      })}
      {editable && (
        <Button
          type="button"
          variant="link"
          size="sm"
          data-testid={`link-block-add-${section.id}`}
          onClick={addLink}
          className="self-start"
        >
          + Add link
        </Button>
      )}
    </div>
  );
}
