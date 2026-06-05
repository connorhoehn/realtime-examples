// frontend/src/lib/__tests__/imageUpload.test.ts
//
// Unit tests for uploadImage(). Mocks the global fetch so we can assert
// on request shape (headers, raw body) without standing up a server.

import { describe, test, expect, vi, beforeEach, afterEach } from 'vitest';
import { uploadImage, uploadImageFromUrl, imageDisplayUrl, ImageUploadError, UPLOAD_MAX_BYTES } from '../imageUpload';

function makeFile(bytes: number, type = 'image/jpeg'): File {
  const buf = new Uint8Array(bytes);
  return new File([buf], 'test.jpg', { type });
}

const realFetch = globalThis.fetch;

beforeEach(() => {
  globalThis.fetch = vi.fn();
});

afterEach(() => {
  globalThis.fetch = realFetch;
});

describe('uploadImage — input validation', () => {
  test('rejects empty file before issuing fetch', async () => {
    await expect(uploadImage(makeFile(0))).rejects.toThrow(/empty/);
    expect(globalThis.fetch).not.toHaveBeenCalled();
  });

  test('rejects file over the size cap', async () => {
    const big = makeFile(UPLOAD_MAX_BYTES + 1);
    await expect(uploadImage(big)).rejects.toThrow(/cap/);
    expect(globalThis.fetch).not.toHaveBeenCalled();
  });

  test('rejects disallowed MIME type', async () => {
    await expect(uploadImage(makeFile(100, 'image/gif'))).rejects.toThrow(/unsupported file type/);
    expect(globalThis.fetch).not.toHaveBeenCalled();
  });
});

describe('uploadImage — request shape', () => {
  test('POSTs raw bytes with Content-Type=file.type', async () => {
    (globalThis.fetch as ReturnType<typeof vi.fn>).mockResolvedValueOnce(
      new Response(JSON.stringify({ imageId: 'img_1', mimeType: 'image/jpeg', sizeBytes: 100, width: 100, height: 100 }), {
        status: 201,
        headers: { 'content-type': 'application/json' },
      }),
    );
    await uploadImage(makeFile(100, 'image/jpeg'));
    const [url, init] = (globalThis.fetch as ReturnType<typeof vi.fn>).mock.calls[0];
    expect(url).toMatch(/\/api\/images$/);
    expect((init as RequestInit).method).toBe('POST');
    const headers = (init as RequestInit).headers as Record<string, string>;
    expect(headers['Content-Type']).toBe('image/jpeg');
    expect((init as RequestInit).body).toBeInstanceOf(ArrayBuffer);
  });

  test('sets Authorization header when authToken is provided', async () => {
    (globalThis.fetch as ReturnType<typeof vi.fn>).mockResolvedValueOnce(
      new Response(JSON.stringify({ imageId: 'img_1', mimeType: 'image/png', sizeBytes: 1, width: 1, height: 1 }), {
        status: 201,
        headers: { 'content-type': 'application/json' },
      }),
    );
    await uploadImage(makeFile(100, 'image/png'), { authToken: 'tok_abc' });
    const [, init] = (globalThis.fetch as ReturnType<typeof vi.fn>).mock.calls[0];
    const headers = (init as RequestInit).headers as Record<string, string>;
    expect(headers.Authorization).toBe('Bearer tok_abc');
  });

  test('returns the parsed server payload on 201', async () => {
    (globalThis.fetch as ReturnType<typeof vi.fn>).mockResolvedValueOnce(
      new Response(JSON.stringify({ imageId: 'img_xyz', mimeType: 'image/jpeg', sizeBytes: 500, width: 200, height: 150 }), {
        status: 201,
        headers: { 'content-type': 'application/json' },
      }),
    );
    const result = await uploadImage(makeFile(100));
    expect(result.imageId).toBe('img_xyz');
    expect(result.width).toBe(200);
  });

  test('forwards the AbortSignal to fetch', async () => {
    (globalThis.fetch as ReturnType<typeof vi.fn>).mockResolvedValueOnce(
      new Response('{"imageId":"x","mimeType":"image/jpeg","sizeBytes":1,"width":1,"height":1}', { status: 201 }),
    );
    const ctrl = new AbortController();
    await uploadImage(makeFile(100), { signal: ctrl.signal });
    const [, init] = (globalThis.fetch as ReturnType<typeof vi.fn>).mock.calls[0];
    expect((init as RequestInit).signal).toBe(ctrl.signal);
  });
});

describe('uploadImage — error paths', () => {
  test('throws ImageUploadError with status from non-2xx response (json body)', async () => {
    (globalThis.fetch as ReturnType<typeof vi.fn>).mockResolvedValueOnce(
      new Response(JSON.stringify({ error: 'image too big' }), { status: 413, headers: { 'content-type': 'application/json' } }),
    );
    try {
      await uploadImage(makeFile(100));
      throw new Error('should have thrown');
    } catch (err) {
      expect(err).toBeInstanceOf(ImageUploadError);
      expect((err as ImageUploadError).status).toBe(413);
      expect((err as ImageUploadError).message).toMatch(/image too big/);
    }
  });

  test('falls back to status text when body is not parseable', async () => {
    (globalThis.fetch as ReturnType<typeof vi.fn>).mockResolvedValueOnce(
      new Response('not json', { status: 500, statusText: 'Server Boom' }),
    );
    await expect(uploadImage(makeFile(100))).rejects.toThrow(/500/);
  });
});

describe('uploadImageFromUrl', () => {
  test('rejects empty url before issuing fetch', async () => {
    await expect(uploadImageFromUrl('')).rejects.toThrow(/empty/);
    expect(globalThis.fetch).not.toHaveBeenCalled();
  });

  test('rejects non-http protocols on the client', async () => {
    await expect(uploadImageFromUrl('file:///etc/passwd')).rejects.toThrow(/must be http/);
    expect(globalThis.fetch).not.toHaveBeenCalled();
  });

  test('rejects malformed urls', async () => {
    await expect(uploadImageFromUrl('not a url')).rejects.toThrow(/invalid/);
    expect(globalThis.fetch).not.toHaveBeenCalled();
  });

  test('POSTs JSON {url} to /api/images/from-url', async () => {
    (globalThis.fetch as ReturnType<typeof vi.fn>).mockResolvedValueOnce(
      new Response(JSON.stringify({ imageId: 'img_x', mimeType: 'image/jpeg', sizeBytes: 100, width: 100, height: 100 }), {
        status: 201,
        headers: { 'content-type': 'application/json' },
      }),
    );
    await uploadImageFromUrl('https://example.com/cat.jpg');
    const [url, init] = (globalThis.fetch as ReturnType<typeof vi.fn>).mock.calls[0];
    expect(url).toMatch(/\/api\/images\/from-url$/);
    expect((init as RequestInit).method).toBe('POST');
    const headers = (init as RequestInit).headers as Record<string, string>;
    expect(headers['Content-Type']).toBe('application/json');
    expect(JSON.parse((init as RequestInit).body as string)).toEqual({ url: 'https://example.com/cat.jpg' });
  });

  test('threads Authorization header when authToken provided', async () => {
    (globalThis.fetch as ReturnType<typeof vi.fn>).mockResolvedValueOnce(
      new Response('{"imageId":"x","mimeType":"image/jpeg","sizeBytes":1,"width":1,"height":1}', { status: 201 }),
    );
    await uploadImageFromUrl('https://example.com/cat.jpg', { authToken: 'tok_abc' });
    const [, init] = (globalThis.fetch as ReturnType<typeof vi.fn>).mock.calls[0];
    const headers = (init as RequestInit).headers as Record<string, string>;
    expect(headers.Authorization).toBe('Bearer tok_abc');
  });

  test('throws ImageUploadError with server detail on non-2xx', async () => {
    (globalThis.fetch as ReturnType<typeof vi.fn>).mockResolvedValueOnce(
      new Response(JSON.stringify({ error: 'refusing to fetch from internal address' }), { status: 400, headers: { 'content-type': 'application/json' } }),
    );
    await expect(uploadImageFromUrl('http://10.0.0.1/img')).rejects.toThrow(/internal address/);
  });
});

describe('imageDisplayUrl', () => {
  test('builds /api/images/:id with the imageId URI-encoded', () => {
    expect(imageDisplayUrl('img_abc', 'http://platform')).toBe('http://platform/api/images/img_abc');
  });

  test('URI-encodes special characters', () => {
    expect(imageDisplayUrl('a b', 'http://x')).toBe('http://x/api/images/a%20b');
  });
});
