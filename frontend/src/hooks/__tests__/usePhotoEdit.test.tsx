// The editor's shared edit state: a proposal is only a preview until Keep,
// undo walks back to the kept list, and Keep writes one version with the
// proposal's suggestion id and the parent it was made on.

import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { act, renderHook, waitFor, cleanup } from '@testing-library/react';

vi.mock('../../contexts/IdentityContext', () => ({ useIdentityContext: () => ({ idToken: 'tok' }) }));

import { usePhotoEdit } from '../usePhotoEdit';
import { parseSuggest } from '../../pages/MediaPhotoEditorPage';

const FILE = { fileId: 'f1', relPath: 'audit-new-york-walk/L1040606.DNG', imageId: 'thumb', previewImageId: 'full', width: 6000, height: 4000 };
let posted: Array<Record<string, unknown>> = [];

beforeEach(() => {
  posted = [];
  vi.stubGlobal('fetch', vi.fn(async (url: string, init?: RequestInit) => {
    const json = (body: unknown, status = 200) => ({ ok: status < 400, status, json: async () => body });
    if (url.includes('/catalog/files/')) return json(FILE);
    if (url.endsWith('/edits/f1') && !init?.method) {
      return json({ head: { currentVersion: 1, editCount: 1, pick: null }, versions: [{ version: 1, parentVersion: null, ops: [{ kind: 'exposure', stops: 0.1 }], summary: '', source: 'user', createdBy: 'u', createdAt: '' }] });
    }
    if (url.endsWith('/versions')) {
      const body = JSON.parse(String(init?.body));
      posted.push(body);
      return json({ head: { currentVersion: 2, editCount: body.ops.length, pick: null }, version: { version: 2, parentVersion: 1, ops: body.ops, summary: body.summary, source: body.source, createdBy: 'u', createdAt: '' } });
    }
    return json({}, 404);
  }));
});
afterEach(() => { cleanup(); vi.unstubAllGlobals(); });

describe('usePhotoEdit', () => {
  it('loads the kept ops and the full-size image', async () => {
    const { result } = renderHook(() => usePhotoEdit('f1'));
    await waitFor(() => expect(result.current.status).toBe('clean'));
    expect(result.current.ops).toEqual([{ kind: 'exposure', stops: 0.1 }]);
    expect(result.current.original).toMatchObject({ name: 'L1040606.DNG', imageId: 'full' });
  });

  it('previews a change, undoes back to the kept list, and keeps one version', async () => {
    const { result } = renderHook(() => usePhotoEdit('f1'));
    await waitFor(() => expect(result.current.status).toBe('clean'));
    act(() => result.current.setOp({ kind: 'shadows', amount: 18 }));
    expect(result.current.status).toBe('previewing');
    expect(result.current.effective).toHaveLength(2);
    expect(result.current.proposal?.changedKinds).toEqual(['shadows:']);
    act(() => result.current.undo());
    expect(result.current.proposed).toBeNull();
    act(() => result.current.redo());
    const suggestionId = result.current.proposal?.suggestionId;
    await act(async () => { await result.current.keep(); });
    expect(posted).toHaveLength(1);
    expect(posted[0]).toMatchObject({ parentVersion: 1, suggestionId, source: 'user' });
    expect(result.current.currentVersion).toBe(2);
    expect(result.current.proposed).toBeNull();
  });
});

describe('parseSuggest', () => {
  it('reads kind:value pairs into ops and drops unknown ones', () => {
    expect(parseSuggest('exposure:0.15,highlights:-12,nope:3,shadows:18')).toEqual([
      { kind: 'exposure', stops: 0.15 }, { kind: 'highlights', amount: -12 }, { kind: 'shadows', amount: 18 },
    ]);
  });
});
