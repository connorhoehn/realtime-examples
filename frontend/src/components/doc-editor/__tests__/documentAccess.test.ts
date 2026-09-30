import { describe, expect, it } from 'vitest';
import { accessRoleOf, modeForAccess, modeFromSearch, roleCanEdit } from '../documentAccess';

describe('modeForAccess', () => {
  it('lets the owner and an editor edit a draft', () => {
    expect(modeForAccess({ role: 'owner', status: 'draft' }).pill).toBe('editing');
    expect(modeForAccess({ role: 'editor', status: 'changes_requested' }).pill).toBe('editing');
  });
  it('turns a commenter into a suggester', () => {
    const a = modeForAccess({ role: 'commenter', status: 'draft' });
    expect(a).toMatchObject({ mode: 'editor', suggesting: true, pill: 'suggesting' });
  });
  it('reviews a document under review, whoever you are', () => {
    expect(modeForAccess({ role: 'owner', status: 'in_review' })).toMatchObject({ mode: 'ack', pill: 'review' });
  });
  it('reads a finalized or approved document, whoever you are', () => {
    expect(modeForAccess({ role: 'owner', status: 'finalized' })).toMatchObject({ mode: 'reader', pill: 'read' });
    expect(modeForAccess({ role: 'editor', status: 'approved' })).toMatchObject({ mode: 'reader', pill: 'read' });
  });
  it('says why', () => {
    expect(modeForAccess({ role: 'viewer', status: 'draft' }).reason).toMatch(/read/i);
  });
});

describe('accessRoleOf', () => {
  it('knows the owner, by any id the reader goes by', () => {
    expect(accessRoleOf('u1', { createdBy: 'u1' })).toBe('owner');
    expect(accessRoleOf(['sock-1', 'u1'], { createdBy: 'u1' }, { editors: [], lifecycleUnavailable: true })).toBe('owner');
  });
  it('stays an editor while the page cannot tell', () => {
    expect(accessRoleOf('u2', { createdBy: 'u1' })).toBe('editor');
    expect(accessRoleOf('u2', null, { editors: [] })).toBe('editor');
  });
  it("follows document:edit: someone in the list's editors edits, anyone else reads", () => {
    expect(accessRoleOf('u2', { createdBy: 'u1' }, { editors: ['u2'] })).toBe('editor');
    expect(accessRoleOf('u2', { createdBy: 'u1' }, { editors: ['u3'] })).toBe('viewer');
    expect(accessRoleOf('u2', { createdBy: 'u1' }, { editors: [] })).toBe('viewer');
  });
  it('reads a document whose lifecycle the platform will not show them (404)', () => {
    expect(accessRoleOf('u2', { createdBy: 'u1' }, { lifecycleUnavailable: true })).toBe('viewer');
    expect(accessRoleOf('u2', null, { lifecycleUnavailable: true })).toBe('viewer');
  });
  it('only the owner and editors may edit', () => {
    expect(roleCanEdit('owner') && roleCanEdit('editor')).toBe(true);
    expect(roleCanEdit('viewer') || roleCanEdit('commenter')).toBe(false);
  });
});

describe('modeFromSearch', () => {
  it('honours a review deep link and ignores junk', () => {
    expect(modeFromSearch('?mode=ack')).toBe('ack');
    expect(modeFromSearch('?mode=banana')).toBeNull();
    expect(modeFromSearch('')).toBeNull();
  });
});
