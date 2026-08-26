import { describe, it, expect, beforeEach } from 'vitest';
import {
  buildCaptureSample,
  reportFocusedSection,
  routeEntityFor,
  __resetCaptureContext,
} from '../captureContext';

beforeEach(() => __resetCaptureContext());

describe('routeEntityFor', () => {
  it('claims the document route', () => {
    expect(routeEntityFor('/documents/doc-1')).toEqual({
      entityType: 'document',
      entityId: 'doc-1',
    });
  });

  it('claims it with a trailing sub-path too', () => {
    expect(routeEntityFor('/documents/doc-1/anything')).toEqual({
      entityType: 'document',
      entityId: 'doc-1',
    });
  });

  it('decodes an escaped id', () => {
    expect(routeEntityFor('/documents/a%2Fb')?.entityId).toBe('a/b');
  });

  it('claims nothing on routes with no entity', () => {
    for (const p of ['/documents', '/pipelines', '/recordings/xyz', '/']) {
      expect(routeEntityFor(p)).toBeUndefined();
    }
  });
});

describe('buildCaptureSample', () => {
  it('returns an empty sample off-entity, so the ladder resolves to none', () => {
    // Capture still works on these pages — the transcript simply has nowhere
    // to attach and says so, rather than being filed against something nearby.
    reportFocusedSection('sec-A');
    expect(buildCaptureSample('/pipelines')).toEqual({});
  });

  it('reports route grain when no page has claimed focus', () => {
    expect(buildCaptureSample('/documents/doc-1')).toEqual({
      route: { entityType: 'document', entityId: 'doc-1' },
    });
  });

  it('adds section grain once a page reports focus', () => {
    reportFocusedSection('sec-A');
    expect(buildCaptureSample('/documents/doc-1')).toEqual({
      route: { entityType: 'document', entityId: 'doc-1' },
      focusedSection: { sectionId: 'sec-A' },
    });
  });

  it('drops the focus report when the page clears it', () => {
    reportFocusedSection('sec-A');
    reportFocusedSection(null);
    expect(buildCaptureSample('/documents/doc-1').focusedSection).toBeUndefined();
  });

  it('never carries a focus report onto a route that has no entity', () => {
    // A section id outliving the page that owned it would attach a remark to
    // a document the speaker is no longer looking at.
    reportFocusedSection('sec-A');
    expect(buildCaptureSample('/recordings/abc')).toEqual({});
  });
});
