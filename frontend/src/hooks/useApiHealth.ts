// frontend/src/hooks/useApiHealth.ts
//
// The library's `useApiHealth` (ui-components 2.359.0), pointed at this app's
// platform API. This file used to be a full copy of it, kept because the
// library read `import.meta.env.VITE_SOCIAL_API_URL` inlined at its OWN build
// (so '' — it never polled for us) and lacked two things this copy had grown:
// the v2 /health shape (`healthy` + an array of checks) and an immediate poll
// when the tab comes back. Both moved into the library, which now takes the
// origin as an option; all that is left here is which origin.

import {
  modelUnavailableMessage,
  useApiHealth as useLibraryApiHealth,
  type ApiHealthSnapshot,
} from '@connorhoehn/ui-components/hooks';
import { PLATFORM_API_URL } from '../utils/platformApi';

export type {
  ApiHealthCheck,
  ApiHealthSnapshot,
  ApiHealthStatus,
} from '@connorhoehn/ui-components/hooks';

export function useApiHealth(pollMs?: number): ApiHealthSnapshot {
  return useLibraryApiHealth({ baseUrl: PLATFORM_API_URL, ...(pollMs !== undefined ? { pollMs } : {}) });
}

/**
 * "Model unavailable — <reason>" while the platform's `model` health check
 * (its shared probe + circuit breaker, NFR #225) says the model cannot be
 * reached; null otherwise. For surfaces that ask the model — the composer,
 * the Run draft — so a person sees why before an offline draft or a failed edit.
 */
export function useModelUnavailable(pollMs = 30_000): string | null {
  return modelUnavailableMessage(useApiHealth(pollMs));
}
