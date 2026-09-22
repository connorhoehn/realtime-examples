import { describe, expect, it } from 'vitest';
import {
  MAX_FOLDER_DEPTH,
  documentFolderPath,
  documentIdFromPath,
  documentTypeLabel,
  sourceRowMeta,
  sourceRowTitle,
} from '../sourceDocuments';
import type { DocumentInfo } from '../../hooks/useDocuments';

function doc(partial: Partial<DocumentInfo> & Pick<DocumentInfo, 'id' | 'title'>): DocumentInfo {
  return {
    type: 'document',
    status: 'active',
    createdBy: 'frank',
    createdAt: '2026-09-21T09:00:00.000Z',
    updatedAt: '2026-09-21T09:00:00.000Z',
    icon: '📄',
    ...partial,
  } as DocumentInfo;
}

const tree = new Map<string, DocumentInfo>([
  ['notes', doc({ id: 'notes', title: 'Notes' })],
  ['releases', doc({ id: 'releases', title: 'Releases', parentId: 'notes' })],
  ['plan', doc({ id: 'plan', title: 'Release plan', parentId: 'releases', type: 'document' })],
  ['deck', doc({ id: 'deck', title: 'Sprint review', type: 'presentation' })],
]);

describe('documentIdFromPath', () => {
  it('reads the id out of the authorized document route', () => {
    expect(documentIdFromPath('/documents/deck-1')).toBe('deck-1');
    expect(documentIdFromPath('/documents/a%2Fb')).toBe('a/b');
  });

  it('refuses anything else rather than guessing a segment', () => {
    expect(documentIdFromPath('/pipelines/p/runs/r')).toBeNull();
    expect(documentIdFromPath('/documents/deck-1/revisions/2')).toBeNull();
    expect(documentIdFromPath('/documents/')).toBeNull();
  });
});

describe('documentFolderPath', () => {
  it('names the folders above the document, outermost first', () => {
    expect(documentFolderPath(tree.get('plan')!, tree)).toBe('Notes / Releases');
  });

  it('gives a root document no path rather than an invented one', () => {
    expect(documentFolderPath(tree.get('notes')!, tree)).toBeUndefined();
  });

  it('stops rather than hanging on a parent cycle', () => {
    const cyclic = new Map<string, DocumentInfo>([
      ['a', doc({ id: 'a', title: 'A', parentId: 'b' })],
      ['b', doc({ id: 'b', title: 'B', parentId: 'a' })],
    ]);
    const path = documentFolderPath(cyclic.get('a')!, cyclic)!.split(' / ');
    expect(path.length).toBeLessThanOrEqual(MAX_FOLDER_DEPTH);
  });

  it('stops at a parent the viewer does not have', () => {
    expect(documentFolderPath(doc({ id: 'x', title: 'X', parentId: 'missing' }), tree)).toBeUndefined();
  });
});

describe('documentTypeLabel', () => {
  it('uses the explorer’s own word', () => {
    expect(documentTypeLabel('presentation')).toBe('Presentation');
    expect(documentTypeLabel('data-type')).toBe('Data type');
    expect(documentTypeLabel('')).toBe('Document');
  });
});

describe('sourceRowMeta', () => {
  it('reads as the design asks', () => {
    expect(sourceRowMeta(tree.get('plan')!, tree, 6)).toBe('Document · Revision 6 · Notes / Releases');
  });

  it('drops the clauses it has no fact for', () => {
    expect(sourceRowMeta(tree.get('deck')!, tree)).toBe('Presentation');
    expect(sourceRowMeta(tree.get('deck')!, tree, 0)).toBe('Presentation');
  });
});

describe('sourceRowTitle', () => {
  it('prefers the document\'s own title over the graph\'s label', () => {
    expect(sourceRowTitle(tree.get('plan')!, 'Project documents')).toBe('Release plan');
  });

  it('falls back to the graph\'s label when the row never resolved to a document', () => {
    expect(sourceRowTitle(undefined, 'Project documents')).toBe('Project documents');
  });

  it('falls back when the resolved document has no title of its own', () => {
    expect(sourceRowTitle(doc({ id: 'untitled', title: '   ' }), 'Project documents')).toBe('Project documents');
  });
});
