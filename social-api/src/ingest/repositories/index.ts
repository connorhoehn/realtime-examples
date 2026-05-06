// Singleton instances for ingest repositories — mirrors the pattern in
// social-api/src/repositories/index.ts. Share the same docClient so
// connection pooling is centralized.

import { docClient } from '../../lib/aws-clients';
import { IngestSourceRepository } from './IngestSourceRepository';
import { IngestItemRepository } from './IngestItemRepository';
import { SyncCursorRepository } from './SyncCursorRepository';

export const ingestSourceRepo = new IngestSourceRepository(docClient);
export const ingestItemRepo = new IngestItemRepository(docClient);
export const syncCursorRepo = new SyncCursorRepository(docClient);

export { IngestSourceRepository } from './IngestSourceRepository';
export { IngestItemRepository } from './IngestItemRepository';
export { SyncCursorRepository } from './SyncCursorRepository';
