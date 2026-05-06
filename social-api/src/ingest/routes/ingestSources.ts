// social-api/src/ingest/routes/ingestSources.ts
//
// REST routes for IngestSource CRUD + manual sync trigger.
// Endpoints: POST/GET/GET:id/PUT/DELETE for /api/ingest/sources
// POST :id/sync for manual trigger, GET :id/stats for sync history.

import { Router, Request, Response } from 'express';
import { ulid } from 'ulid';
import type { IngestSourceRepository } from '../repositories/IngestSourceRepository';
import type { IngestBootstrapHandle } from '../bootstrap';
import type { IngestSource, SyncTask } from '../types';

export interface IngestSourceRoutesConfig {
  sourceRepository: IngestSourceRepository;
  ingestHandle: IngestBootstrapHandle;
}

export function createIngestSourceRoutes(config: IngestSourceRoutesConfig): Router {
  const { sourceRepository, ingestHandle } = config;
  const router = Router();

  // POST /api/ingest/sources - Create new source
  router.post('/', async (req: Request, res: Response) => {
    try {
      const { name, type, config: sourceConfig, syncSchedule, mappingRules, defaultPipelineId } = req.body;

      if (!name || !type) {
        return res.status(400).json({ error: 'Missing required fields: name, type' });
      }

      const source: IngestSource = {
        sourceId: ulid(),
        name,
        type,
        config: sourceConfig || {},
        syncSchedule: syncSchedule || null,
        mappingRules: mappingRules || [],
        defaultPipelineId: defaultPipelineId || null,
        status: 'active',
        lastSyncAt: null,
        lastSyncStats: null,
        createdAt: new Date().toISOString(),
        updatedAt: new Date().toISOString(),
      };

      await sourceRepository.put(source);
      res.status(201).json(source);
    } catch (err: any) {
      console.error('[ingest-sources] POST error:', err);
      res.status(500).json({ error: err.message });
    }
  });

  // GET /api/ingest/sources - List all sources
  router.get('/', async (_req: Request, res: Response) => {
    try {
      const sources = await sourceRepository.list();
      res.json({ sources });
    } catch (err: any) {
      console.error('[ingest-sources] GET list error:', err);
      res.status(500).json({ error: err.message });
    }
  });

  // GET /api/ingest/sources/:id - Get source detail
  router.get('/:id', async (req: Request, res: Response) => {
    try {
      const source = await sourceRepository.get(req.params.id);
      if (!source) {
        return res.status(404).json({ error: 'Source not found' });
      }
      res.json(source);
    } catch (err: any) {
      console.error('[ingest-sources] GET :id error:', err);
      res.status(500).json({ error: err.message });
    }
  });

  // PUT /api/ingest/sources/:id - Update source
  router.put('/:id', async (req: Request, res: Response) => {
    try {
      const existing = await sourceRepository.get(req.params.id);
      if (!existing) {
        return res.status(404).json({ error: 'Source not found' });
      }

      const updated: IngestSource = {
        ...existing,
        ...req.body,
        sourceId: existing.sourceId,
        createdAt: existing.createdAt,
        updatedAt: new Date().toISOString(),
      };

      await sourceRepository.put(updated);
      res.json(updated);
    } catch (err: any) {
      console.error('[ingest-sources] PUT error:', err);
      res.status(500).json({ error: err.message });
    }
  });

  // DELETE /api/ingest/sources/:id - Delete source
  router.delete('/:id', async (req: Request, res: Response) => {
    try {
      await sourceRepository.delete(req.params.id);
      res.status(204).send();
    } catch (err: any) {
      console.error('[ingest-sources] DELETE error:', err);
      res.status(500).json({ error: err.message });
    }
  });

  // POST /api/ingest/sources/:id/sync - Manual sync trigger
  router.post('/:id/sync', async (req: Request, res: Response) => {
    try {
      const source = await sourceRepository.get(req.params.id);
      if (!source) {
        return res.status(404).json({ error: 'Source not found' });
      }

      if (source.status !== 'active') {
        return res.status(400).json({ error: 'Source is not active' });
      }

      const syncTask: SyncTask = {
        sourceId: source.sourceId,
        triggeredBy: 'manual',
        requestedAt: new Date().toISOString(),
      };

      // Enqueue sync task via idempotent producer
      const result = await ingestHandle.syncProducer.send(syncTask);

      if (result.deduped) {
        return res.json({ status: 'deduped', message: 'Sync already in progress' });
      }

      res.json({ status: 'enqueued', syncTask });
    } catch (err: any) {
      console.error('[ingest-sources] POST :id/sync error:', err);
      res.status(500).json({ error: err.message });
    }
  });

  // GET /api/ingest/sources/:id/stats - Sync history/stats
  router.get('/:id/stats', async (req: Request, res: Response) => {
    try {
      const source = await sourceRepository.get(req.params.id);
      if (!source) {
        return res.status(404).json({ error: 'Source not found' });
      }

      res.json({
        sourceId: source.sourceId,
        lastSyncAt: source.lastSyncAt,
        lastSyncStats: source.lastSyncStats,
        status: source.status,
      });
    } catch (err: any) {
      console.error('[ingest-sources] GET :id/stats error:', err);
      res.status(500).json({ error: err.message });
    }
  });

  return router;
}
