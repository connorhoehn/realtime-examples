import { createHash } from 'crypto';
import type { WorkGraphViewV2 } from './subscriptionService';

/**
 * NFR #85. A v2 snapshot asked with `viewBase=1` publishes its activity view
 * to the shared Redis under a content hash (platform-api
 * src/work-graph/viewBase.ts) and hands the hash to the browser, which echoes
 * it on subscribe as `baseViewHash`. The gateway reads the view back here and,
 * only when the hash of what it read — bound to this stream's organization,
 * viewer, person, day, timezone and cursor watermark — equals the declared
 * hash, uses it as the base of the subscription's first patch.
 *
 * No gateway memory is involved: a reconnect that lands on another replica
 * proves the base the same way. A miss, a mismatch, a slow or absent Redis all
 * fall back to the whole view, which is always correct.
 *
 * `hashViewBase` must stay identical to the platform's copy; both suites pin
 * the same test vector.
 */
export interface ViewBaseScope {
  organizationId: string;
  viewerId: string;
  personId: string;
  day: string;
  timezone: string;
  watermark: number;
}

export interface WorkGraphViewBaseSource {
  get(key: string): Promise<string | null>;
}

export const VIEW_BASE_HASH = /^[A-Za-z0-9_-]{43}$/;
const READ_TIMEOUT_MS = 200;
/** A view larger than the v2 snapshot limit was never published by the platform. */
const MAX_VIEW_BYTES = 1_048_576;

export function viewBaseRedisKey(hash: string): string {
  return `wg:viewbase:${hash}`;
}

export function hashViewBase(scope: ViewBaseScope, serializedView: string): string {
  return createHash('sha256')
    .update(['wgvb1', scope.organizationId, scope.viewerId, scope.personId, scope.day, scope.timezone,
      String(scope.watermark)].join('\n'))
    .update('\n')
    .update(serializedView)
    .digest('base64url');
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

/** The proven base view, or null (the first frame is then whole). */
export async function resolveViewBase(
  source: WorkGraphViewBaseSource | undefined,
  scope: ViewBaseScope,
  hash: string,
): Promise<WorkGraphViewV2 | null> {
  if (!source || !VIEW_BASE_HASH.test(hash)) return null;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let serialized: string | null;
  try {
    serialized = await Promise.race([
      source.get(viewBaseRedisKey(hash)),
      new Promise<null>((resolve) => { timer = setTimeout(() => resolve(null), READ_TIMEOUT_MS); }),
    ]);
  } catch {
    return null;
  } finally {
    if (timer) clearTimeout(timer);
  }
  if (typeof serialized !== 'string' || serialized.length > MAX_VIEW_BYTES) return null;
  if (hashViewBase(scope, serialized) !== hash) return null;
  let view: unknown;
  try {
    view = JSON.parse(serialized);
  } catch {
    return null;
  }
  if (!isRecord(view) || !isRecord(view.query) || !isRecord(view.temporal)
    || !Array.isArray(view.efforts) || !Array.isArray(view.details)
    || !Array.isArray(view.operations) || !Array.isArray(view.eventBuckets)) return null;
  return view as unknown as WorkGraphViewV2;
}
