// frontend/src/components/pipelines/utils/__tests__/fileUtils.test.ts
//
// Tests for downloadJSON: verifies that a <a> element is created with the
// correct download attribute and href, then removed from the DOM, and that
// URL.createObjectURL / URL.revokeObjectURL are called.

import { describe, it, expect, vi, afterEach } from 'vitest';
import { downloadJSON } from '../fileUtils';

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe('downloadJSON', () => {
  it('calls URL.createObjectURL to get the href', () => {
    const createObjectURL = vi.fn().mockReturnValue('blob:mock-url');
    const revokeObjectURL = vi.fn();
    vi.stubGlobal('URL', { createObjectURL, revokeObjectURL });

    const clickSpy = vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => {});

    downloadJSON('export.json', '{"x":1}');

    expect(createObjectURL).toHaveBeenCalledTimes(1);
    const [blob] = createObjectURL.mock.calls[0] as [Blob];
    expect(blob).toBeInstanceOf(Blob);
    expect(blob.type).toBe('application/json');
  });

  it('sets the download attribute to the provided filename', () => {
    const createObjectURL = vi.fn().mockReturnValue('blob:mock-url');
    const revokeObjectURL = vi.fn();
    vi.stubGlobal('URL', { createObjectURL, revokeObjectURL });

    const anchors: HTMLAnchorElement[] = [];
    const origCreate = document.createElement.bind(document);
    vi.spyOn(document, 'createElement').mockImplementation((tag: string) => {
      const el = origCreate(tag);
      if (tag === 'a') anchors.push(el as HTMLAnchorElement);
      return el;
    });
    vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => {});

    downloadJSON('my-file.json', '{}');

    expect(anchors[0].download).toBe('my-file.json');
  });

  it('sets href to the blob URL', () => {
    const createObjectURL = vi.fn().mockReturnValue('blob:test-url-42');
    const revokeObjectURL = vi.fn();
    vi.stubGlobal('URL', { createObjectURL, revokeObjectURL });

    const anchors: HTMLAnchorElement[] = [];
    const origCreate = document.createElement.bind(document);
    vi.spyOn(document, 'createElement').mockImplementation((tag: string) => {
      const el = origCreate(tag);
      if (tag === 'a') anchors.push(el as HTMLAnchorElement);
      return el;
    });
    vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => {});

    downloadJSON('file.json', '{}');

    expect(anchors[0].href).toContain('blob:test-url-42');
  });

  it('removes the anchor from the document after clicking', () => {
    const createObjectURL = vi.fn().mockReturnValue('blob:mock');
    const revokeObjectURL = vi.fn();
    vi.stubGlobal('URL', { createObjectURL, revokeObjectURL });

    vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => {});

    downloadJSON('file.json', '{}');

    // No anchor with the expected download attribute should remain in the DOM
    const remaining = document.querySelectorAll('a[download="file.json"]');
    expect(remaining.length).toBe(0);
  });

  it('revokes the object URL after the click', () => {
    const createObjectURL = vi.fn().mockReturnValue('blob:to-revoke');
    const revokeObjectURL = vi.fn();
    vi.stubGlobal('URL', { createObjectURL, revokeObjectURL });

    vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => {});

    downloadJSON('file.json', '{}');

    expect(revokeObjectURL).toHaveBeenCalledWith('blob:to-revoke');
  });

  it('triggers a click on the anchor element', () => {
    const createObjectURL = vi.fn().mockReturnValue('blob:url');
    const revokeObjectURL = vi.fn();
    vi.stubGlobal('URL', { createObjectURL, revokeObjectURL });

    const clickSpy = vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => {});

    downloadJSON('file.json', '{"data":true}');

    expect(clickSpy).toHaveBeenCalledTimes(1);
  });
});
