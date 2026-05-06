// social-api/src/ingest/routes/ingestMapping.ts
//
// REST endpoints for ingest mapping preview (dry-run).
//
// Endpoints (mounted at /api/ingest/mapping in routes/index.ts):
//   POST   /preview       — dry-run mapping rules against a file descriptor

import { Router, type Request, type Response } from 'express';
import { asyncHandler, ValidationError } from '../../middleware/error-handler';
import { withContext } from '../../lib/logger';
import { matchByRules } from '../mapping/rule-matcher';
import type { FileDescriptor, MappingRule } from '../types';

const log = withContext({ route: 'ingestMapping' });

export const ingestMappingRouter = Router();

// Preview mapping
ingestMappingRouter.post(
  '/preview',
  asyncHandler(async (req: Request, res: Response): Promise<void> => {
    const body = (req.body ?? {}) as Record<string, unknown>;

    if (!body.file || typeof body.file !== 'object' || Array.isArray(body.file)) {
      throw new ValidationError('file is required and must be an object (FileDescriptor)');
    }
    if (!Array.isArray(body.rules)) {
      throw new ValidationError('rules is required and must be an array of MappingRule[]');
    }

    const file = body.file as FileDescriptor;
    const rules = body.rules as MappingRule[];

    // Validate minimal FileDescriptor shape
    if (typeof file.path !== 'string' || typeof file.name !== 'string') {
      throw new ValidationError('file must include at least path and name fields');
    }

    const result = matchByRules(file, rules);

    log.info(
      { matched: result !== null, ruleId: result?.ruleId ?? null, action: 'mapping.preview' },
      'mapping preview',
    );
    res.json({ result });
  }),
);
