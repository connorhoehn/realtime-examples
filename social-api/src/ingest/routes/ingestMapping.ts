// social-api/src/ingest/routes/ingestMapping.ts
//
// REST routes for mapping operations: LLM-suggest (placeholder) and
// rule preview (dry-run rules against file).

import { Router, Request, Response } from 'express';
import { matchRules } from '../mapping/rule-matcher';
import type { IngestSourceRepository } from '../repositories/IngestSourceRepository';
import type { FileDescriptor, MappingRule } from '../types';

export interface IngestMappingRoutesConfig {
  sourceRepository: IngestSourceRepository;
}

export function createIngestMappingRoutes(config: IngestMappingRoutesConfig): Router {
  const { sourceRepository } = config;
  const router = Router();

  // POST /api/ingest/mapping/suggest - LLM-suggest type for file
  // Placeholder for Phase 2 LLM-assisted mapping
  router.post('/suggest', async (req: Request, res: Response) => {
    try {
      const { fileContent, fileName } = req.body;

      if (!fileContent || !fileName) {
        return res.status(400).json({ error: 'Missing fileContent or fileName' });
      }

      // Phase 2: invoke LLM with file content + existing doc type schemas
      // For now, return placeholder response
      res.json({
        message: 'LLM-assisted mapping not yet implemented (Phase 2)',
        suggestion: null,
      });
    } catch (err: any) {
      console.error('[ingest-mapping] POST /suggest error:', err);
      res.status(500).json({ error: err.message });
    }
  });

  // POST /api/ingest/mapping/preview - Dry-run rules against file descriptor
  router.post('/preview', async (req: Request, res: Response) => {
    try {
      const { sourceId, fileDescriptor } = req.body as {
        sourceId: string;
        fileDescriptor: FileDescriptor;
      };

      if (!sourceId || !fileDescriptor) {
        return res.status(400).json({ error: 'Missing sourceId or fileDescriptor' });
      }

      const source = await sourceRepository.get(sourceId);
      if (!source) {
        return res.status(404).json({ error: 'Source not found' });
      }

      const rules = source.mappingRules as MappingRule[];
      const result = matchRules(rules, fileDescriptor);

      if (result) {
        res.json({
          matched: true,
          targetTypeId: result.targetTypeId,
          fieldMapping: result.fieldMapping,
          ruleId: result.ruleId,
        });
      } else {
        res.json({
          matched: false,
          message: 'No matching rule found',
        });
      }
    } catch (err: any) {
      console.error('[ingest-mapping] POST /preview error:', err);
      res.status(500).json({ error: err.message });
    }
  });

  return router;
}
