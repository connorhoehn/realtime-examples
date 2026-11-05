// The activity pane's "Open presentation" links to `?revision=v2&anchor=<slide>`;
// the reading view must open on that revision and slide, not the newest.
import { describe, expect, it, vi } from 'vitest';
import { render } from '@testing-library/react';
import { MemoryRouter } from 'react-router';

const seen: Array<{ revisionId: string; slideIndex: number }> = [];
vi.mock('@connorhoehn/ui-components/doc-editor', () => ({
  EditorShell: ({ children }: any) => children,
  FollowModeBar: () => null,
  PresentationView: (props: any) => { seen.push({ revisionId: props.revisionId, slideIndex: props.slideIndex }); return null; },
}));
vi.mock('@connorhoehn/ui-components/shared', () => ({ Button: () => null, ImageLightbox: () => null }));
vi.mock('@connorhoehn/realtime-modules/client', () => ({ useGatewayOptional: () => null }));
vi.mock('./editorShellBinding', () => ({ useEditorShellBinding: () => null }));
vi.mock('./useDeckPresence', () => ({ DeckPresenceSource: () => null, EMPTY_DECK_PRESENCE: { viewers: [] } }));
vi.mock('./PresentationEditorPage', () => ({ PresentationEditorPage: () => null }));
const slides = (rev: string) => [
  { id: 'title-slide', index: 1, title: `${rev} title` },
  { id: 'risks', index: 2, title: 'Risks' },
  { id: 'next', index: 3, title: 'Next' },
];
vi.mock('./presentationDocument', () => ({
  deckSourceOptions: () => [],
  useSlidePreviews: () => ({}),
  usePresentationDocument: () => ({
    title: 'Sprint review', state: 'ready', reload: () => {},
    revisions: ['v1', 'v2', 'v3', 'v4'].map((id) => ({ id, label: id, slides: slides(id) })),
  }),
}));

import { PresentationDocumentPage } from './PresentationDocumentPage';

const open = (query: string) => {
  seen.length = 0;
  render(<MemoryRouter initialEntries={[`/documents/d${query}`]}><PresentationDocumentPage documentId="d" idToken="t" /></MemoryRouter>);
  return seen[seen.length - 1];
};

describe('PresentationDocumentPage deep link', () => {
  it('opens the linked revision on the anchored slide', () => {
    expect(open('?revision=v2&anchor=risks')).toEqual({ revisionId: 'v2', slideIndex: 2 });
  });
  it('without a link: the newest revision, slide 1', () => {
    expect(open('')).toEqual({ revisionId: 'v4', slideIndex: 1 });
  });
  it('an unknown revision or anchor falls back instead of an empty stage', () => {
    expect(open('?revision=v9&anchor=gone')).toEqual({ revisionId: 'v4', slideIndex: 1 });
  });
});
