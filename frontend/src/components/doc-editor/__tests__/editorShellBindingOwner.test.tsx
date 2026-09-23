import { renderHook } from '@testing-library/react';
import type { ReactNode } from 'react';
import { MemoryRouter } from 'react-router';
import { describe, expect, it, vi } from 'vitest';

const h = vi.hoisted(() => ({
  documents: [] as Array<Record<string, unknown>>,
  people: [] as Array<{ userId: string; displayName: string; online: boolean }>,
}));
vi.mock('../../../providers/DocumentsDomainProvider', () => ({
  useDocumentsDomainOptional: () => ({ documents: h.documents, presence: {}, updateDocumentMeta: vi.fn() }),
}));
vi.mock('../../../hooks/usePeopleDirectory', () => ({ usePeopleDirectory: () => h.people }));

import { useDocumentEditorShellBinding } from '../editorShellBinding';

const wrapper = ({ children }: { children: ReactNode }) => <MemoryRouter>{children}</MemoryRouter>;
const deck = { id: 'deck-1', title: 'audit-e2e', type: 'presentation', createdBy: 'dev-frank', status: 'draft' };

describe('the editor byline names the owner', () => {
  it('uses the gateway’s createdByName when the list carries it', () => {
    h.documents = [{ ...deck, createdByName: 'Frank D.' }];
    h.people = [{ userId: 'dev-frank', displayName: 'Frank Davis', online: true }];
    const { result } = renderHook(() => useDocumentEditorShellBinding('deck-1', 'presentation', 'dev-frank'), { wrapper });
    expect(JSON.stringify(result.current)).toContain('Owned by Frank D.');
  });

  it('falls back to the people directory after a gateway restart dropped createdByName', () => {
    h.documents = [{ ...deck, createdByName: null }];
    h.people = [{ userId: 'dev-frank', displayName: 'Frank Davis', online: true }];
    const { result } = renderHook(() => useDocumentEditorShellBinding('deck-1', 'presentation', 'dev-frank'), { wrapper });
    expect(JSON.stringify(result.current)).toContain('Owned by Frank Davis');
  });

  it('says nothing rather than a raw id when nobody knows the name', () => {
    h.documents = [{ ...deck, createdByName: null }];
    h.people = [];
    const { result } = renderHook(() => useDocumentEditorShellBinding('deck-1', 'presentation', 'dev-frank'), { wrapper });
    expect(JSON.stringify(result.current)).not.toContain('Owned by');
  });
});
