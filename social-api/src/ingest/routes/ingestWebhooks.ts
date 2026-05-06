// social-api/src/ingest/routes/ingestWebhooks.ts
//
// Public webhook endpoint for ingest source change notifications.
// Accepts push notifications from external sources (S3, Drive, etc.) and
// triggers an immediate sync. Mounted at /api/ingest/webhooks in app.ts
// BEFORE the auth middleware so external systems can call without a JWT.

import express, { Router, type Request, type Response } from 'express';
import { createHmac, timingSafeEqual } from 'crypto';
import { withContext } from '../../lib/logger';
import { ingestSourceRepo } from '../repositories';
import { getIngestEngine } from '../engine-singleton';

const log = withContext({ route: 'ingestWebhooks' });

export const ingestWebhooksRouter = Router();

// Capture raw body for HMAC verification — same technique as pipelineWebhooks.
// Scoped to this router only; the rest of the API continues to use express.json().
const captureRawBody = express.raw({ type: '*/*', limit: '1mb' });

/**
 * Verify HMAC-SHA256 signature. The caller sends the hex digest in the
 * `X-Webhook-Signature` header. Returns true when the digest matches or
 * when no secret is configured (skip validation).
 */
function verifyHmac(secret: string, rawBody: Buffer, headerValue: string | undefined): boolean {
  if (!headerValue || typeof headerValue !== 'string') return false;
  const expected = createHmac('sha256', secret).update(rawBody).digest('hex');
  if (expected.length !== headerValue.length) return false;
  try {
    return timingSafeEqual(Buffer.from(expected), Buffer.from(headerValue));
  } catch {
    return false;
  }
}

/**
 * Extract file paths from the webhook payload.
 * Supports two formats:
 *   - S3 event: { Records: [{ s3: { object: { key } } }] }
 *   - Generic:  { files: ["path1", "path2"] }
 */
function extractFilePaths(body: unknown): string[] {
  if (!body || typeof body !== 'object') return [];
  const obj = body as Record<string, unknown>;

  // S3 event format
  if (Array.isArray(obj.Records)) {
    const paths: string[] = [];
    for (const record of obj.Records) {
      const key = (record as any)?.s3?.object?.key;
      if (typeof key === 'string') paths.push(key);
    }
    return paths;
  }

  // Generic format
  if (Array.isArray(obj.files)) {
    return obj.files.filter((f): f is string => typeof f === 'string');
  }

  return [];
}

// POST /api/ingest/webhooks/:sourceId
ingestWebhooksRouter.post(
  '/:sourceId',
  captureRawBody,
  async (req: Request, res: Response) => {
    const sourceId = req.params.sourceId;

    // 1. Look up source
    const source = await ingestSourceRepo.getById(sourceId);
    if (!source) {
      return res.status(404).json({ error: `source ${sourceId} not found` });
    }

    // Raw body buffer (express.raw puts a Buffer on req.body)
    const rawBody: Buffer = Buffer.isBuffer(req.body) ? req.body : Buffer.alloc(0);

    // 2. Validate webhook signature if source has a webhookSecret configured
    const webhookSecret = source.config.webhookSecret;
    if (typeof webhookSecret === 'string' && webhookSecret.length > 0) {
      const signature = req.headers['x-webhook-signature'] as string | undefined;
      if (!verifyHmac(webhookSecret, rawBody, signature)) {
        log.error({ sourceId }, 'ingest webhook signature verification failed');
        return res.status(401).json({ error: 'invalid webhook signature' });
      }
    }

    // 3. Parse body to extract changed file paths
    let parsedBody: unknown;
    try {
      parsedBody = rawBody.length > 0 ? JSON.parse(rawBody.toString('utf8')) : {};
    } catch {
      parsedBody = {};
    }

    const filesHinted = extractFilePaths(parsedBody);

    // 4. Trigger sync
    const engine = getIngestEngine();
    if (!engine) {
      return res.status(503).json({ error: 'ingest engine not available' });
    }

    void engine.triggerSync(sourceId, 'webhook').catch((err) => {
      log.error(
        { err: err instanceof Error ? err.message : String(err), sourceId },
        'webhook-triggered sync failed',
      );
    });

    log.info({ sourceId, filesHinted: filesHinted.length }, 'ingest webhook accepted');

    // 5. Return 202 Accepted
    return res.status(202).json({ accepted: true, filesHinted: filesHinted.length });
  },
);
