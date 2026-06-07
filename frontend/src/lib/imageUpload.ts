// frontend/src/lib/imageUpload.ts
//
// Thin client wrapper around `POST /api/images` on platform-api.
//
// Sends raw bytes (NOT multipart) with a Content-Type header set to the
// browser File's MIME. Server re-encodes via Sharp + strips EXIF +
// resizes to a 1568px long edge before storing in the `pipeline-images`
// DDB table — see platform-api/src/routes/images.ts.
//
// Returns the imageId the rest of the pipeline references via the
// vision node's `imageRefPath` (e.g. set context to `{ imageRef: id }`
// then point the vision node at `$.trigger.imageRef`).
//
// Caller is expected to pass a fresh `getAuthToken()` per upload — same
// pattern as the AppLayout's other platform-api fetches.

import { PLATFORM_API_URL } from '../utils/platformApi';

/**
 * The shape of the upload response. Mirrors the server-side
 * `UploadResponse` interface in `platform-api/src/routes/images.ts`.
 */
export interface UploadedImage {
  imageId: string;
  mimeType: string;
  sizeBytes: number;
  width: number;
  height: number;
}

export interface UploadImageOptions {
  /** Bearer token. When provided, sent as `Authorization: Bearer <t>`. */
  authToken?: string;
  /** Override the base URL (defaults to `PLATFORM_API_URL`). */
  baseUrl?: string;
  /** Cancel hook — forwarded to fetch. */
  signal?: AbortSignal;
}

/** Server-side cap (also enforced at the route). 5 MB pre-resize. */
export const UPLOAD_MAX_BYTES = 5 * 1024 * 1024;

/** Whitelist mirrored from the server route. */
export const ALLOWED_MIME = new Set(['image/jpeg', 'image/png', 'image/webp']);

export class ImageUploadError extends Error {
  readonly status?: number;

  constructor(message: string, status?: number) {
    super(message);
    this.name = 'ImageUploadError';
    this.status = status;
  }
}

/**
 * Upload a single image. Resolves with the server's record on 201, or
 * throws `ImageUploadError` with status + message on any failure.
 *
 * Browsers expose `File.type` from the OS file extension / sniffed
 * header. We pass it straight through; the server enforces the
 * whitelist a second time so malicious clients can't bypass.
 */
export async function uploadImage(
  file: File,
  opts: UploadImageOptions = {},
): Promise<UploadedImage> {
  if (file.size === 0) {
    throw new ImageUploadError('file is empty');
  }
  if (file.size > UPLOAD_MAX_BYTES) {
    throw new ImageUploadError(
      `file is ${file.size}B (cap is ${UPLOAD_MAX_BYTES}B). Compress before upload.`,
    );
  }
  if (!ALLOWED_MIME.has(file.type)) {
    throw new ImageUploadError(
      `unsupported file type '${file.type}'. Allowed: ${[...ALLOWED_MIME].join(', ')}`,
    );
  }

  const baseUrl = opts.baseUrl ?? PLATFORM_API_URL;
  const headers: Record<string, string> = {
    'Content-Type': file.type,
  };
  if (opts.authToken) {
    headers.Authorization = `Bearer ${opts.authToken}`;
  }

  const bytes = await file.arrayBuffer();
  const response = await fetch(`${baseUrl}/api/images`, {
    method: 'POST',
    headers,
    body: bytes,
    ...(opts.signal ? { signal: opts.signal } : {}),
  });

  if (!response.ok) {
    let detail = '';
    try {
      const errBody = (await response.json()) as { error?: string };
      detail = errBody.error ?? '';
    } catch {
      detail = await response.text().catch(() => '');
    }
    throw new ImageUploadError(
      `upload failed: ${response.status} ${detail || response.statusText}`,
      response.status,
    );
  }

  return (await response.json()) as UploadedImage;
}

/**
 * Build the canonical URL the browser can use to display a stored
 * image (e.g. as the `src` attribute of an `<img>` tag). The route
 * returns the raw bytes with the original MIME on Content-Type. Auth
 * is enforced server-side via the existing requireAuth middleware.
 */
export function imageDisplayUrl(imageId: string, baseUrl: string = PLATFORM_API_URL): string {
  return `${baseUrl}/api/images/${encodeURIComponent(imageId)}`;
}

/**
 * Server-side URL fetch wrapper around `POST /api/images/from-url`.
 *
 * Used by the Run modal when the user pastes an image URL instead of
 * uploading a file from disk. The server fetches the URL with the
 * same Sharp pipeline + SSRF defenses + size cap as the upload route.
 *
 * Returns the same shape as `uploadImage` — callers can treat both
 * paths identically.
 */
export async function uploadImageFromUrl(
  url: string,
  opts: UploadImageOptions = {},
): Promise<UploadedImage> {
  const trimmed = url.trim();
  if (trimmed.length === 0) {
    throw new ImageUploadError('url is empty');
  }
  // Lightweight client-side sanity check — the server enforces a much
  // stricter validation including SSRF protections.
  try {
    const parsed = new URL(trimmed);
    if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') {
      throw new ImageUploadError(`url must be http(s) — got '${parsed.protocol}'`);
    }
  } catch (err) {
    if (err instanceof ImageUploadError) throw err;
    throw new ImageUploadError(`invalid url: ${(err as Error).message}`);
  }

  const baseUrl = opts.baseUrl ?? PLATFORM_API_URL;
  const headers: Record<string, string> = {
    'Content-Type': 'application/json',
  };
  if (opts.authToken) {
    headers.Authorization = `Bearer ${opts.authToken}`;
  }

  const response = await fetch(`${baseUrl}/api/images/from-url`, {
    method: 'POST',
    headers,
    body: JSON.stringify({ url: trimmed }),
    ...(opts.signal ? { signal: opts.signal } : {}),
  });

  if (!response.ok) {
    let detail = '';
    try {
      const errBody = (await response.json()) as { error?: string };
      detail = errBody.error ?? '';
    } catch {
      detail = await response.text().catch(() => '');
    }
    throw new ImageUploadError(
      `url fetch failed: ${response.status} ${detail || response.statusText}`,
      response.status,
    );
  }

  return (await response.json()) as UploadedImage;
}
