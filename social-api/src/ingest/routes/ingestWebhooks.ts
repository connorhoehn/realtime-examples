// social-api/src/ingest/routes/ingestWebhooks.ts
//
// Webhook listener for source change notifications. Accepts push notifications
// from external sources (Drive, S3, etc.) and triggers immediate sync for
// changed files, bypassing scheduled sync.

import { Router, Request, Response } from 'express';
import * as crypto from 'crypto';
import type { IngestSourceRepository } from '../repositories/IngestSourceRepository';
import type { IngestBootstrapHandle } from '../bootstrap';
import type { SyncTask } from '../types';

export interface IngestWebhookRoutesConfig {
  sourceRepository: IngestSourceRepository;
  ingestHandle: IngestBootstrapHandle;
}

// Webhook payload formats (simplified for mock implementations)
interface DriveNotification {
  kind: 'drive#change';
  changes: Array<{
    fileId: string;
    file: {
      name: string;
      mimeType: string;
    };
    removed: boolean;
  }>;
}

interface S3Event {
  Records: Array<{
    eventName: string;
    s3: {
      bucket: { name: string };
      object: { key: string; eTag: string };
    };
  }>;
}

export function createIngestWebhookRoutes(config: IngestWebhookRoutesConfig): Router {
  const { sourceRepository, ingestHandle } = config;
  const router = Router();

  /**
   * POST /api/ingest/webhooks/:sourceId
   *
   * Generic webhook endpoint accepting source-specific payloads.
   * Validates signature (mock HMAC), parses changed files, enqueues immediate sync.
   */
  router.post('/:sourceId', async (req: Request, res: Response) => {
    try {
      const sourceId = req.params.sourceId;

      // Fetch source config
      const source = await sourceRepository.get(sourceId);
      if (!source) {
        return res.status(404).json({ error: 'Source not found' });
      }

      // Mock signature validation (Phase 3: implement real HMAC verification)
      const signature = req.headers['x-webhook-signature'] as string;
      if (signature) {
        const isValid = validateWebhookSignature(signature, req.body, source.config.webhookSecret as string);
        if (!isValid) {
          return res.status(403).json({ error: 'Invalid webhook signature' });
        }
      }

      // Parse payload based on source type
      const changedFiles = parseWebhookPayload(source.type, req.body);

      if (changedFiles.length === 0) {
        return res.json({ status: 'no_changes', message: 'No files changed' });
      }

      // Trigger immediate sync for this source
      const syncTask: SyncTask = {
        sourceId,
        triggeredBy: 'webhook',
        requestedAt: new Date().toISOString(),
      };

      const result = await ingestHandle.syncProducer.send(syncTask);

      res.json({
        status: result.deduped ? 'sync_in_progress' : 'sync_triggered',
        filesChanged: changedFiles.length,
        files: changedFiles,
      });
    } catch (err: any) {
      console.error('[ingest-webhooks] Error:', err);
      res.status(500).json({ error: err.message });
    }
  });

  return router;
}

/**
 * Mock HMAC signature validation.
 * Phase 3: implement proper HMAC-SHA256 verification per source type.
 */
function validateWebhookSignature(
  signature: string,
  payload: any,
  secret: string | undefined,
): boolean {
  if (!secret) {
    console.warn('[ingest-webhooks] No webhook secret configured, skipping validation');
    return true; // Allow unsigned webhooks for testing
  }

  try {
    const payloadString = JSON.stringify(payload);
    const expectedSignature = crypto
      .createHmac('sha256', secret)
      .update(payloadString)
      .digest('hex');

    return crypto.timingSafeEqual(
      Buffer.from(signature),
      Buffer.from(`sha256=${expectedSignature}`)
    );
  } catch (err) {
    console.error('[ingest-webhooks] Signature validation error:', err);
    return false;
  }
}

/**
 * Parse webhook payload into changed file list.
 * Supports Google Drive change notifications and S3 event format.
 */
function parseWebhookPayload(sourceType: string, payload: any): Array<{ path: string; action: string }> {
  const files: Array<{ path: string; action: string }> = [];

  try {
    if (sourceType === 'google-drive') {
      const notification = payload as DriveNotification;
      if (notification.changes) {
        for (const change of notification.changes) {
          files.push({
            path: change.file.name,
            action: change.removed ? 'deleted' : 'modified',
          });
        }
      }
    } else if (sourceType === 's3') {
      const event = payload as S3Event;
      if (event.Records) {
        for (const record of event.Records) {
          files.push({
            path: record.s3.object.key,
            action: record.eventName.includes('Delete') ? 'deleted' : 'modified',
          });
        }
      }
    } else {
      // Generic format: { files: [{ path, action }] }
      if (payload.files && Array.isArray(payload.files)) {
        files.push(...payload.files);
      }
    }
  } catch (err) {
    console.error('[ingest-webhooks] Failed to parse payload:', err);
  }

  return files;
}
