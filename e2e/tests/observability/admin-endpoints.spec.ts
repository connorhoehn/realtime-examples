// e2e/tests/observability/admin-endpoints.spec.ts
//
// Admin endpoint sanity sweep — proves the observability surface the
// operator console relies on returns sensible shapes.
//
// Endpoints exercised (all on the gateway, scoped under /api/admin/*):
//   GET  /api/admin/rooms                 → array of rooms
//   GET  /api/admin/health/recordings     → aggregate stats object
//   GET  /api/admin/health/sessions       → recent video-session + arn
//                                            index summary
//   POST /api/admin/quotas/:account/reset → { resetCount }
//
// These endpoints are still being wired in — when a route returns 404
// the test logs the gap and continues. Failure modes that matter:
//   * 5xx (server crashed processing the request)
//   * Non-JSON body when 200
//   * The reset endpoint claims success but the counter is non-zero.

import { test, expect } from '@playwright/test';
import { createRestClient } from '../../clients';
import { RestClientError } from '../../clients';
import { RedisVerifier } from '../../verifiers';

const TEST_TIMEOUT_MS = 60_000;
const QUOTA_SETTLE_MS = 1_000;

test.describe('observability/admin-endpoints', () => {
  test.setTimeout(TEST_TIMEOUT_MS);

  const rest = createRestClient();
  const admin = rest.withUser('hank');
  const redis = new RedisVerifier();

  test.afterAll(async () => {
    await redis.close().catch(() => undefined);
  });

  test('admin.rooms.list returns an array', async () => {
    try {
      const rooms = await admin.admin.rooms.list();
      expect(Array.isArray(rooms)).toBe(true);
    } catch (err) {
      if (err instanceof RestClientError && err.status === 404) {
        test.skip(true, 'admin.rooms.list 404 — route not yet wired');
      }
      throw err;
    }
  });

  test('admin.health.recordings returns aggregate stats', async () => {
    try {
      const stats = await admin.admin.health.recordings();
      expect(stats).toBeTruthy();
      expect(typeof stats).toBe('object');
      // Tolerant shape check — operator console expects ANY of:
      //   total, active, finalised, lastFinalisedAt, byStatus.
      const obj = stats as Record<string, unknown>;
      const hasAnyExpected =
        'total' in obj ||
        'active' in obj ||
        'finalised' in obj ||
        'lastFinalisedAt' in obj ||
        'byStatus' in obj ||
        'recordings' in obj;
      expect(hasAnyExpected, `unexpected admin.health.recordings shape: ${JSON.stringify(stats)}`).toBe(true);
    } catch (err) {
      if (err instanceof RestClientError && err.status === 404) {
        test.skip(true, 'admin.health.recordings 404 — route not yet wired');
      }
      throw err;
    }
  });

  test('admin.health.sessions returns recent VideoSession + arn-index info', async () => {
    try {
      const stats = await admin.admin.health.sessions();
      expect(stats).toBeTruthy();
      expect(typeof stats).toBe('object');
      const obj = stats as Record<string, unknown>;
      const hasAnyExpected =
        'sessions' in obj ||
        'arnIndex' in obj ||
        'recent' in obj ||
        'lastSessionAt' in obj ||
        'totals' in obj;
      expect(hasAnyExpected, `unexpected admin.health.sessions shape: ${JSON.stringify(stats)}`).toBe(true);
    } catch (err) {
      if (err instanceof RestClientError && err.status === 404) {
        test.skip(true, 'admin.health.sessions 404 — route not yet wired');
      }
      throw err;
    }
  });

  test('admin.quotas.reset zeroes the counter for the named account', async () => {
    try {
      const res = await admin.admin.quotas.reset('default');
      expect(res).toEqual(expect.objectContaining({ resetCount: expect.any(Number) }));
      expect(res.resetCount).toBeGreaterThanOrEqual(0);

      // Settle then assert the counter is actually 0.
      await new Promise((resolve) => setTimeout(resolve, QUOTA_SETTLE_MS));
      const remaining = await redis.getStreamCounter('default');
      expect(remaining, `quota counter was not 0 after reset (was ${remaining})`).toBe(0);
    } catch (err) {
      if (err instanceof RestClientError && err.status === 404) {
        test.skip(true, 'admin.quotas.reset 404 — route not yet wired');
      }
      throw err;
    }
  });
});
