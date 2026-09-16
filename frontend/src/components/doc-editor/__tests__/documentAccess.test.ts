import { describe, expect, it } from 'vitest';
import { accessRoleOf, modeForAccess, modeFromSearch } from '../documentAccess';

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
  it('knows the owner, and calls everyone else an editor for now', () => {
    expect(accessRoleOf('u1', { createdBy: 'u1' })).toBe('owner');
    expect(accessRoleOf('u2', { createdBy: 'u1' })).toBe('editor');
    expect(accessRoleOf('u2', null)).toBe('editor');
  });
});

describe('modeFromSearch', () => {
  it('honours a review deep link and ignores junk', () => {
    expect(modeFromSearch('?mode=ack')).toBe('ack');
    expect(modeFromSearch('?mode=banana')).toBeNull();
    expect(modeFromSearch('')).toBeNull();
  });
});
