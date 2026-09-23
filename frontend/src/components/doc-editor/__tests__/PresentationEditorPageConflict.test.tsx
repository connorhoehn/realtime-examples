// Two people saving the same deck. The page sends the newest revision it has
// seen; when someone saved since, the server answers 409 naming that revision,
// and the page says so in the editor's own save alert, keeps the person's
// edits on screen, and reloads the list so the new revision's tab appears.

import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { DeckSpec } from '@connorhoehn/ui-components/doc-editor';
import { PresentationEditorPage } from '../PresentationEditorPage';
import type { PresentationRevisionView } from '../presentationDocument';

const SOURCE = { documentId: 'plan', title: 'Plan' };
const SPEC: DeckSpec = {
  title: 'audit-deck',
  slides: [{ id: 'cover', layout: 'title', title: 'audit-deck', sources: [SOURCE] }],
};
const REVISION: PresentationRevisionView = {
  id: 'v2', label: 'v2', createdAt: '2026-09-22T23:53:50.582Z', createdBy: 'dev-connor', slideCount: 1, hasSpec: true,
  sources: [SOURCE], slides: [],
};

function json(body: unknown, status = 200) {
  return new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
}

let fetchMock: ReturnType<typeof vi.fn>;

beforeEach(() => {
  fetchMock = vi.fn(async (url: string, init?: RequestInit) => {
    if (url.endsWith('/revisions/v2/spec')) return json({ spec: SPEC });
    if (url.endsWith('/api/deck/preview')) return json({ title: 'x', slideCount: 1, slides: [{ id: 'cover', index: 1, title: 'c', svg: '<svg xmlns="http://www.w3.org/2000/svg"></svg>' }], warnings: [] });
    if (url.endsWith('/api/documents/doc-deck/revisions') && init?.method === 'POST') {
      return json({
        error: 'v3 was saved while this one was being written',
        code: 'revision-conflict',
        revisionCount: 3,
        head: { id: 'v3', label: 'v3', createdAt: '2026-09-23T01:00:00.000Z', createdBy: 'dev-frank' },
      }, 409);
    }
    return json({}, 404);
  });
  vi.stubGlobal('fetch', fetchMock);
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe('PresentationEditorPage — someone saved first', () => {
  it('sends its base, shows the conflict honestly, keeps the edits and reloads the list', async () => {
    const reload = vi.fn();
    render(
      <PresentationEditorPage documentId="doc-deck" idToken="token" title="audit-deck" revisions={[REVISION]} reload={reload} sources={[]} />,
    );
    const save = await screen.findByTestId('presentation-editor-save', {}, { timeout: 5000 });
    fireEvent.click(save);

    const alert = await screen.findByTestId('presentation-editor-save-error');
    expect(alert.textContent).toContain('v3 was saved while you were editing');
    expect(alert.textContent).toContain('Your edits are still here');
    expect(reload).toHaveBeenCalledTimes(1);

    const post = fetchMock.mock.calls.find(([url, init]) => String(url).endsWith('/api/documents/doc-deck/revisions')
      && (init as RequestInit | undefined)?.method === 'POST');
    expect(JSON.parse(String((post![1] as RequestInit).body)).baseRevisionId).toBe('v2');
    // Still the editor, on the spec that was open.
    await waitFor(() => expect(screen.getByTestId('presentation-editor')).toBeTruthy());
  });
});
