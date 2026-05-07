// frontend/src/utils/platformApi.ts
//
// Shared helper for platform API availability.
// When the platform API URL is not configured or unreachable,
// hooks should silently no-op instead of spamming console errors.

const url = (import.meta.env as Record<string, string>).VITE_PLATFORM_API_URL ?? '';

/** The configured platform API base URL. Empty string = same-origin (use proxy). */
export const PLATFORM_API_URL = url;

/** Whether the platform API is available (always true — empty URL uses same-origin proxy). */
export const isPlatformApiConfigured = true;

let _reachable: boolean | null = null;
let _checkPromise: Promise<boolean> | null = null;

/**
 * Probe the platform API once. Returns true if reachable, false otherwise.
 * Result is cached for the lifetime of the page.
 */
export function checkPlatformApiReachable(): Promise<boolean> {
  if (_reachable !== null) return Promise.resolve(_reachable);
  if (_checkPromise) return _checkPromise;

  if (!isPlatformApiConfigured) {
    _reachable = false;
    return Promise.resolve(false);
  }

  _checkPromise = fetch(`${url}/api/rooms`, { method: 'HEAD', signal: AbortSignal.timeout(2000) })
    .then(() => { _reachable = true; return true; })
    .catch(() => { _reachable = false; return false; })
    .finally(() => { _checkPromise = null; });

  return _checkPromise;
}

/**
 * Wrapper for fetch that silently returns null when the platform API is unreachable.
 * Use instead of raw fetch() in platform hooks.
 */
export async function platformFetch(path: string, options?: RequestInit): Promise<Response | null> {
  if (!isPlatformApiConfigured) return null;

  const reachable = await checkPlatformApiReachable();
  if (!reachable) return null;

  try {
    return await fetch(`${url}${path}`, options);
  } catch {
    // Network error — mark as unreachable for subsequent calls
    _reachable = false;
    return null;
  }
}
