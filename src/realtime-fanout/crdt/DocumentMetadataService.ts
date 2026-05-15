// services/crdt/DocumentMetadataService.ts
/**
 * Document metadata CRUD — creating, listing, updating, and deleting
 * document metadata in Redis (hot) + DynamoDB (durable).
 *
 * Extracted from the monolithic CRDTService so it can be tested and
 * evolved independently.  The orchestrator delegates to this module
 * for all document-level metadata operations.
 */

import * as crypto from 'crypto';
import {
    PutItemCommand,
    GetItemCommand,
    DeleteItemCommand,
    ScanCommand,
    CreateTableCommand,
    DescribeTableCommand,
} from '@aws-sdk/client-dynamodb';

import { DOCUMENTS_TABLE, TYPE_ICONS } from './config';

interface DocumentMetadataServiceOpts {
    dynamoClient: any;
    redisClient: any;
    logger: any;
    isRedisAvailable?: () => boolean;
    /**
     * wave20-e — when supplied, the doc.created activity is published via
     * the canonical MessageRouter path (matching the catalog-declared
     * `ws.activity.event` envelope) instead of a raw redis.publish. The
     * old raw path emitted a shape no listener consumed; routing through
     * MessageRouter aligns it with the rest of the activity-broadcast
     * pipeline so the event shows up on /api/topology + /api/flow.
     */
    messageRouter?: any;
}

class DocumentMetadataService {
    dynamoClient: any;
    redisClient: any;
    logger: any;
    _isRedisAvailable: () => boolean;
    documentsTableName: string;
    docMetaFallback: Map<string, any>;
    docListFallback: Array<{ id: string; updatedAt: number }>;
    messageRouter: any;

    constructor({ dynamoClient, redisClient, logger, isRedisAvailable, messageRouter }: DocumentMetadataServiceOpts) {
        this.dynamoClient = dynamoClient;
        this.redisClient = redisClient;
        this.logger = logger;
        this._isRedisAvailable = isRedisAvailable || (() => !!this.redisClient);
        this.messageRouter = messageRouter || null;

        this.documentsTableName = DOCUMENTS_TABLE;

        // In-memory fallback when Redis is unavailable
        this.docMetaFallback = new Map();   // documentId -> meta object
        this.docListFallback = [];          // sorted array of { id, updatedAt }
    }

    // ------------------------------------------------------------------
    // Public API — called by the orchestrator
    // ------------------------------------------------------------------

    /**
     * Ensure the DynamoDB documents table exists (local dev only).
     */
    async ensureTable(): Promise<void> {
        try {
            await this.dynamoClient.send(new DescribeTableCommand({ TableName: this.documentsTableName }));
            this.logger.info(`DynamoDB table ${this.documentsTableName} exists`);
        } catch (err: any) {
            if (err.name === 'ResourceNotFoundException') {
                this.logger.info(`Creating DynamoDB table ${this.documentsTableName}...`);
                await this.dynamoClient.send(new CreateTableCommand({
                    TableName: this.documentsTableName,
                    AttributeDefinitions: [
                        { AttributeName: 'documentId', AttributeType: 'S' },
                    ],
                    KeySchema: [
                        { AttributeName: 'documentId', KeyType: 'HASH' },
                    ],
                    BillingMode: 'PAY_PER_REQUEST',
                }));
                this.logger.info(`DynamoDB table ${this.documentsTableName} created`);
            } else {
                this.logger.error('Error checking DynamoDB documents table:', err.message);
            }
        }
    }

    /**
     * Create a new document with metadata stored in Redis + DynamoDB.
     * Returns the created document object.
     *
     * @param params
     * @param params.meta            - { title, type?, icon?, description? }
     * @param params.createdBy       - userId of creator
     * @returns the created document
     */
    async handleCreateDocument({ meta, createdBy, createdByName }: { meta: any; createdBy: string; createdByName?: string | null }): Promise<any> {
        const documentId = crypto.randomUUID();
        const now = new Date().toISOString();
        const docType = (meta && meta.type) || 'custom';

        const document: any = {
            id: documentId,
            title: meta.title.trim(),
            type: docType,
            status: 'draft',
            createdBy: createdBy || 'unknown',
            createdByName: createdByName || null,
            createdAt: now,
            updatedAt: now,
            icon: (meta && meta.icon) || TYPE_ICONS[docType] || TYPE_ICONS.custom,
            description: (meta && meta.description) || '',
        };

        if (this._isRedisAvailable()) {
            await this.redisClient.set(`doc:meta:${documentId}`, JSON.stringify(document));
            await this.redisClient.zAdd('doc:list', { score: Date.now(), value: documentId });

            // wave20-e — publish via the canonical MessageRouter path so
            // the doc.created activity flows through the catalog-declared
            // `ws.activity.event` envelope (eventType discriminator). The
            // legacy raw redis.publish wrote an envelope shape no
            // consumer was reading; this routes through the same path
            // ActivityService.handlePublish uses for user-initiated
            // activities. When messageRouter is not wired (e.g. unit
            // tests), the publish is a no-op.
            if (this.messageRouter) {
                try {
                    await this.messageRouter.sendToChannel('activity:broadcast', {
                        type: 'activity:event',
                        payload: {
                            eventType: 'doc.created',
                            detail: { documentId, title: document.title },
                            timestamp: now,
                            userId: document.createdBy,
                            displayName: document.createdByName || document.createdBy,
                        },
                    });
                } catch (pubErr: any) {
                    this.logger.error('Failed to broadcast doc.created activity:', pubErr.message);
                }
            }
        } else {
            // In-memory fallback
            this.docMetaFallback.set(documentId, document);
            this.docListFallback.push({ id: documentId, updatedAt: Date.now() });
            this.docListFallback.sort((a, b) => b.updatedAt - a.updatedAt);
        }

        // Persist to DynamoDB so metadata survives Redis restarts
        await this._persistDocumentMeta(document);

        this.logger.info(`Document created: ${documentId} (${document.title})`);
        return document;
    }

    /**
     * List all documents, returning metadata for each.
     * Reads from Redis first, falls back to DynamoDB, then in-memory.
     *
     * @returns Promise<object[]>
     */
    async handleListDocuments(): Promise<any[]> {
        let documents: any[] = [];

        if (this._isRedisAvailable()) {
            // Read document IDs from sorted set (newest first)
            const docIds = await this.redisClient.zRange('doc:list', 0, -1, { REV: true });
            if (docIds && docIds.length > 0) {
                const metas = await Promise.all(
                    docIds.map((id: string) => this.redisClient.get(`doc:meta:${id}`))
                );
                documents = metas
                    .filter(Boolean)
                    .map((raw: string) => JSON.parse(raw));
            }

            // If Redis is empty, hydrate from DynamoDB (e.g. after Redis restart)
            if (documents.length === 0) {
                this.logger.info('Redis doc list empty -- hydrating from DynamoDB');
                documents = await this._loadAllDocumentsFromDynamo();
                // Re-populate Redis cache from DynamoDB
                for (const doc of documents) {
                    try {
                        await this.redisClient.set(`doc:meta:${doc.id}`, JSON.stringify(doc));
                        await this.redisClient.zAdd('doc:list', {
                            score: new Date(doc.updatedAt).getTime(),
                            value: doc.id,
                        });
                    } catch (cacheErr: any) {
                        this.logger.error(`Failed to re-cache doc ${doc.id} in Redis:`, cacheErr.message);
                    }
                }
                // Sort newest first after hydration
                documents.sort((a, b) => new Date(b.updatedAt).getTime() - new Date(a.updatedAt).getTime());
            }
        } else {
            // In-memory fallback
            documents = [...this.docMetaFallback.values()]
                .sort((a, b) => new Date(b.updatedAt).getTime() - new Date(a.updatedAt).getTime());
        }

        return documents;
    }

    /**
     * Delete a document's metadata from Redis + DynamoDB.
     *
     * @param documentId
     * @returns Promise<void>
     */
    async handleDeleteDocument(documentId: string): Promise<void> {
        if (this._isRedisAvailable()) {
            await this.redisClient.del(`doc:meta:${documentId}`);
            await this.redisClient.zRem('doc:list', documentId);
        } else {
            this.docMetaFallback.delete(documentId);
            this.docListFallback = this.docListFallback.filter(e => e.id !== documentId);
        }

        // Remove from DynamoDB as well
        await this._deleteDocumentMetaFromDynamo(documentId);

        // Also remove Redis snapshot cache if available
        if (this._isRedisAvailable()) {
            try {
                await this.redisClient.del(`crdt:snapshot:doc:${documentId}`);
            } catch (_) { /* best effort */ }
        }

        this.logger.info(`Document deleted: ${documentId}`);
    }

    /**
     * Update metadata fields on an existing document.
     *
     * @param documentId
     * @param meta - fields to merge (title, status, description, icon, type)
     * @returns updated document or null if not found
     */
    async handleUpdateDocumentMeta(documentId: string, meta: any): Promise<any | null> {
        let existing: any = null;

        if (this._isRedisAvailable()) {
            const raw = await this.redisClient.get(`doc:meta:${documentId}`);
            if (raw) existing = JSON.parse(raw);
        }

        if (!existing) {
            existing = this.docMetaFallback.get(documentId);
            if (existing) existing = { ...existing }; // shallow copy for safe merge
        }

        // DynamoDB fallback when both Redis and in-memory miss
        if (!existing) {
            existing = await this._loadDocumentMetaFromDynamo(documentId);
        }

        if (!existing) return null;

        // Merge only allowed fields
        const allowedFields = ['title', 'status', 'description', 'icon', 'type', 'activeCallSessionId', 'createdByName'];
        for (const field of allowedFields) {
            if (meta[field] !== undefined) {
                existing[field] = meta[field];
            }
        }
        existing.updatedAt = new Date().toISOString();

        if (this._isRedisAvailable()) {
            await this.redisClient.set(`doc:meta:${documentId}`, JSON.stringify(existing));
            await this.redisClient.zAdd('doc:list', { score: Date.now(), value: documentId });
        } else {
            this.docMetaFallback.set(documentId, existing);
            const entry = this.docListFallback.find(e => e.id === documentId);
            if (entry) entry.updatedAt = Date.now();
            this.docListFallback.sort((a, b) => b.updatedAt - a.updatedAt);
        }

        // Persist updated metadata to DynamoDB
        await this._persistDocumentMeta(existing);

        this.logger.info(`Document metadata updated: ${documentId}`);
        return existing;
    }

    // ------------------------------------------------------------------
    // DynamoDB persistence helpers (private)
    // ------------------------------------------------------------------

    /**
     * Persist document metadata to DynamoDB (crdt-documents table).
     */
    private async _persistDocumentMeta(document: any): Promise<void> {
        try {
            const item: Record<string, any> = {
                documentId: { S: document.id },
                title: { S: document.title },
                type: { S: document.type || 'custom' },
                status: { S: document.status || 'draft' },
                createdBy: { S: document.createdBy || 'unknown' },
                createdAt: { S: document.createdAt },
                updatedAt: { S: document.updatedAt },
            };
            // Optional fields
            if (document.icon) item.icon = { S: document.icon };
            if (document.description) item.description = { S: document.description };

            await this.dynamoClient.send(new PutItemCommand({
                TableName: this.documentsTableName,
                Item: item,
            }));
            this.logger.debug(`Document metadata persisted to DynamoDB: ${document.id}`);
        } catch (err: any) {
            this.logger.error(`Failed to persist document metadata to DynamoDB for ${document.id}:`, err.message);
        }
    }

    /**
     * Load a single document metadata from DynamoDB.
     */
    private async _loadDocumentMetaFromDynamo(documentId: string): Promise<any | null> {
        try {
            const result = await this.dynamoClient.send(new GetItemCommand({
                TableName: this.documentsTableName,
                Key: { documentId: { S: documentId } },
            }));
            if (!result.Item) return null;
            return this._dynamoItemToDocument(result.Item);
        } catch (err: any) {
            this.logger.error(`Failed to load document meta from DynamoDB for ${documentId}:`, err.message);
            return null;
        }
    }

    /**
     * Load all document metadata from DynamoDB (used to hydrate Redis on startup).
     */
    private async _loadAllDocumentsFromDynamo(): Promise<any[]> {
        try {
            const result = await this.dynamoClient.send(new ScanCommand({
                TableName: this.documentsTableName,
            }));
            if (!result.Items || result.Items.length === 0) return [];
            return result.Items.map((item: any) => this._dynamoItemToDocument(item));
        } catch (err: any) {
            this.logger.error('Failed to scan documents from DynamoDB:', err.message);
            return [];
        }
    }

    /**
     * Convert a DynamoDB item to a plain document metadata object.
     */
    private _dynamoItemToDocument(item: any): any {
        return {
            id: item.documentId.S,
            title: item.title ? item.title.S : 'Untitled',
            type: item.type ? item.type.S : 'custom',
            status: item.status ? item.status.S : 'draft',
            createdBy: item.createdBy ? item.createdBy.S : 'unknown',
            createdAt: item.createdAt ? item.createdAt.S : new Date().toISOString(),
            updatedAt: item.updatedAt ? item.updatedAt.S : new Date().toISOString(),
            icon: item.icon ? item.icon.S : '',
            description: item.description ? item.description.S : '',
        };
    }

    /**
     * Delete document metadata from DynamoDB.
     */
    private async _deleteDocumentMetaFromDynamo(documentId: string): Promise<void> {
        try {
            await this.dynamoClient.send(new DeleteItemCommand({
                TableName: this.documentsTableName,
                Key: { documentId: { S: documentId } },
            }));
            this.logger.debug(`Document metadata deleted from DynamoDB: ${documentId}`);
        } catch (err: any) {
            this.logger.error(`Failed to delete document metadata from DynamoDB for ${documentId}:`, err.message);
        }
    }
}

export = DocumentMetadataService;
