// social-api/src/ingest/routes/ingestItems.ts
//
// REST routes for IngestItem inspection and retry/skip actions.
// Endpoints: GET list (filter by source/status), GET :id detail,
// POST :id/retry, POST :id/skip.

import { Router, Request, Response } from 'express';
import type { IngestItemRepository } from '../repositories/IngestItemRepository';
import type { IngestBootstrapHandle } from '../bootstrap';

export interface IngestItemRoutesConfig {
  itemRepository: IngestItemRepository;
  ingestHandle: IngestBootstrapHandle;
}

export function createIngestItemRoutes(config: IngestItemRoutesConfig): Router {
  const { itemRepository, ingestHandle } = config;
  const router = Router();

  // GET /api/ingest/items - List items with optional filters
  router.get('/', async (req: Request, res: Response) => {
    try {
      const { sourceId, status } = req.query;

      let items = await itemRepository.list();

      // Filter by sourceId
      if (sourceId && typeof sourceId === 'string') {
        items = items.filter(item => item.sourceId === sourceId);
      }

      // Filter by status
      if (status && typeof status === 'string') {
        items = items.filter(item => item.status === status);
      }

      res.json({ items });
    } catch (err: any) {
      console.error('[ingest-items] GET list error:', err);
      res.status(500).json({ error: err.message });
    }
  });

  // GET /api/ingest/items/:id - Get item detail
  router.get('/:id', async (req: Request, res: Response) => {
    try {
      const item = await itemRepository.get(req.params.id);
      if (!item) {
        return res.status(404).json({ error: 'Item not found' });
      }
      res.json(item);
    } catch (err: any) {
      console.error('[ingest-items] GET :id error:', err);
      res.status(500).json({ error: err.message });
    }
  });

  // POST /api/ingest/items/:id/retry - Retry failed item
  router.post('/:id/retry', async (req: Request, res: Response) => {
    try {
      const item = await itemRepository.get(req.params.id);
      if (!item) {
        return res.status(404).json({ error: 'Item not found' });
      }

      if (item.status !== 'failed') {
        return res.status(400).json({ error: 'Only failed items can be retried' });
      }

      // Reset item to queued status and re-enqueue
      const retried = {
        ...item,
        status: 'queued' as const,
        error: null,
        updatedAt: new Date().toISOString(),
      };

      await itemRepository.put(retried);

      // Re-enqueue via idempotent producer
      const result = await ingestHandle.ingestProducer.send(retried);

      res.json({ status: result.deduped ? 'deduped' : 'enqueued', item: retried });
    } catch (err: any) {
      console.error('[ingest-items] POST :id/retry error:', err);
      res.status(500).json({ error: err.message });
    }
  });

  // POST /api/ingest/items/:id/skip - Skip item permanently
  router.post('/:id/skip', async (req: Request, res: Response) => {
    try {
      const item = await itemRepository.get(req.params.id);
      if (!item) {
        return res.status(404).json({ error: 'Item not found' });
      }

      // Mark as skipped (use 'failed' status with skip indicator in error field)
      const skipped = {
        ...item,
        status: 'failed' as const,
        error: 'Skipped by operator',
        updatedAt: new Date().toISOString(),
      };

      await itemRepository.put(skipped);
      res.json(skipped);
    } catch (err: any) {
      console.error('[ingest-items] POST :id/skip error:', err);
      res.status(500).json({ error: err.message });
    }
  });

  return router;
}
