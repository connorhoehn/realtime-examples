// frontend/src/api/platformAuth.ts
//
// The signed-in user's id token for module-level platform-api callers.
//
// Hooks read `idToken` from `useIdentityContext()`, but the pipeline
// definition store (`pipelineStorageRemote`) and a few run helpers are plain
// modules called from contexts, pages and chat. They used to send no
// `Authorization` at all, so platform-api's SKIP_AUTH dev fallback ran them as
// `dev-user`: a pipeline created with a person's token 404'd in the editor and
// every editor save was attributed to `dev-user`. `IdentityProvider` now
// publishes the current token here on every render, and these callers attach
// it through `platformAuthHeaders`.

let currentIdToken: string | null = null;

/** Called by `IdentityProvider` whenever the identity value renders. */
export function setPlatformIdToken(token: string | null): void {
  currentIdToken = token && token.length > 0 ? token : null;
}

export function getPlatformIdToken(): string | null {
  return currentIdToken;
}

/**
 * Headers for a platform-api request: `extra` plus `Authorization: Bearer
 * <token>` when someone is signed in. With no token the request goes out
 * without one, and platform-api decides (401, or its logged dev fallback).
 */
export function platformAuthHeaders(extra: Record<string, string> = {}): Record<string, string> {
  return currentIdToken ? { ...extra, Authorization: `Bearer ${currentIdToken}` } : { ...extra };
}
