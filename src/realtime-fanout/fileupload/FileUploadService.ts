// src/realtime-fanout/fileupload/FileUploadService.ts
//
// Gateway-native file-upload WS service. Closes the long-standing gap where
// realtime-modules' useFileUpload hook had no server counterpart (the
// MessageValidator allow-list rejected `fileupload` frames as
// SERVICE_NOT_ENABLED).
//
// SCOPE: the WS signaling half of the upload lifecycle. The byte transfer
// itself rides a plain gateway HTTP endpoint (PUT /api/uploads/:id streams
// to a filesystem blob dir — see api-routes-fileupload.ts + FileBlobStore).
// This service handles three client verbs and emits the matching push frames.
//
// Wire contract — GROUND TRUTH is realtime-modules/src/client/useFileUpload.ts
// (the hook's `fileupload:*` frame types), NOT the ws.upload.* / type:'upload'
// declarations in event-catalog/gateway-signal.ts. The hook is the live
// consumer; the ws.upload.* frames are a parallel (unused-by-this-hook)
// declaration. The naming tension is documented in EC client-frames.ts.
//
//   IN  { service:'fileupload', action:'request-upload', channel, id, filename, size, metadata? }
//   OUT { type:'fileupload:url', channel, id, uploadUrl }      (to the requesting client)
//
//   IN  { service:'fileupload', action:'complete', channel, id }
//   OUT { type:'fileupload:complete', channel, id, downloadUrl } (broadcast to channel)
//
//   IN  { service:'fileupload', action:'cancel', channel, id }
//   OUT { type:'fileupload:cancelled', channel, id }            (to the requesting client)
//
//   failures → { type:'fileupload:failed', channel, id, error } (to the requesting client)
//
// uploadUrl  = `${FILEUPLOAD_PUBLIC_BASE}/api/uploads/${id}`  (HTTP PUT target)
// downloadUrl= `${FILEUPLOAD_PUBLIC_BASE}/api/uploads/${id}`  (HTTP GET target)
//
// AV-SCAN: deferred. We emit `fileupload:complete` directly with no
// scanning/clean/infected intermediate. A future scanner integration would
// slot a `fileupload:scanning` ack on `complete`, run the scan async, then
// emit `fileupload:clean` (with downloadUrl) or `fileupload:infected`.

import { FileBlobStore, resolveMaxBytes } from './FileBlobStore';
import { FileUploadMetadataRepository } from './FileUploadMetadataRepository';
import { sanitizeUploadId } from './FileBlobStore';

interface RouterLike {
    sendToClient(clientId: string, message: unknown): Promise<unknown> | unknown;
    sendToChannel(channel: string, message: unknown, excludeClientId?: string | null): Promise<unknown> | unknown;
    getUserIdForClient?(clientId: string): string | null;
}

interface LoggerLike {
    debug?: (...args: unknown[]) => void;
    info?: (...args: unknown[]) => void;
    warn?: (...args: unknown[]) => void;
    error?: (...args: unknown[]) => void;
}

export interface FileUploadServiceOptions {
    messageRouter: RouterLike;
    logger: LoggerLike;
    metricsCollector?: { recordMetric?: (name: string, value: number) => void };
    blobStore?: FileBlobStore;
    metadataRepo?: FileUploadMetadataRepository;
    /**
     * Public base URL the browser uses to reach this gateway's HTTP surface.
     * Defaults to '' so the issued uploadUrl/downloadUrl are root-relative
     * (`/api/uploads/<id>`) — the browser resolves them against the gateway
     * origin it already holds the WS connection to. Override with
     * FILEUPLOAD_PUBLIC_BASE when the HTTP origin differs from the WS origin.
     */
    publicBaseUrl?: string;
    maxBytes?: number;
}

const ALLOWED_ACTIONS = new Set(['request-upload', 'complete', 'cancel']);

const MAX_FILENAME_LEN = 255;
const CHANNEL_PATTERN = /^[a-zA-Z0-9_:-]{1,50}$/;

export class FileUploadService {
    private router: RouterLike;
    private logger: LoggerLike;
    private metrics?: { recordMetric?: (name: string, value: number) => void };
    readonly blobStore: FileBlobStore;
    readonly metadataRepo: FileUploadMetadataRepository;
    private publicBaseUrl: string;
    readonly maxBytes: number;

    constructor(opts: FileUploadServiceOptions) {
        this.router = opts.messageRouter;
        this.logger = opts.logger;
        this.metrics = opts.metricsCollector;
        this.blobStore = opts.blobStore ?? new FileBlobStore();
        this.metadataRepo = opts.metadataRepo ?? new FileUploadMetadataRepository();
        this.publicBaseUrl = (opts.publicBaseUrl ?? process.env.FILEUPLOAD_PUBLIC_BASE ?? '').replace(/\/+$/, '');
        this.maxBytes = opts.maxBytes ?? resolveMaxBytes();
    }

    /** Build the HTTP url (PUT for upload, GET for download — same path). */
    uploadUrlFor(uploadId: string): string {
        return `${this.publicBaseUrl}/api/uploads/${encodeURIComponent(uploadId)}`;
    }

    private uploaderFor(clientId: string): string {
        const uid = this.router.getUserIdForClient?.(clientId);
        return typeof uid === 'string' && uid.length > 0 ? uid : 'anonymous';
    }

    private emitFailed(clientId: string, channel: string, id: string, error: string): void {
        void this.router.sendToClient(clientId, {
            type: 'fileupload:failed',
            channel,
            id,
            error,
            timestamp: new Date().toISOString(),
        });
    }

    /**
     * Dispatch entrypoint — same `handleAction(clientId, action, data)`
     * contract every gateway WS service implements. `data` is the inbound
     * frame minus `service`/`action` (channel, id, filename, size, metadata).
     */
    async handleAction(clientId: string, action: string, data: Record<string, unknown>): Promise<void> {
        if (!ALLOWED_ACTIONS.has(action)) {
            void this.router.sendToClient(clientId, {
                type: 'fileupload:failed',
                channel: typeof data.channel === 'string' ? data.channel : '',
                id: typeof data.id === 'string' ? data.id : '',
                error: `Unknown fileupload action: ${action}`,
            });
            return;
        }

        const channel = typeof data.channel === 'string' ? data.channel : '';
        const id = typeof data.id === 'string' ? data.id : '';

        // Common validation: channel + id are required on every verb.
        if (!channel || !CHANNEL_PATTERN.test(channel)) {
            this.emitFailed(clientId, channel, id, 'invalid or missing channel');
            return;
        }
        if (!id || !sanitizeUploadId(id)) {
            this.emitFailed(clientId, channel, id, 'invalid or missing upload id');
            return;
        }

        try {
            switch (action) {
                case 'request-upload':
                    await this.handleRequestUpload(clientId, channel, id, data);
                    return;
                case 'complete':
                    await this.handleComplete(clientId, channel, id);
                    return;
                case 'cancel':
                    await this.handleCancel(clientId, channel, id);
                    return;
                default:
                    return;
            }
        } catch (err: unknown) {
            const message = err instanceof Error ? err.message : String(err);
            this.logger.error?.('[FileUploadService] handleAction failed', {
                clientId, action, channel, id, error: message,
            });
            this.emitFailed(clientId, channel, id, 'internal upload error');
        }
    }

    private async handleRequestUpload(
        clientId: string,
        channel: string,
        id: string,
        data: Record<string, unknown>,
    ): Promise<void> {
        const filenameRaw = typeof data.filename === 'string' ? data.filename : '';
        const filename = filenameRaw.slice(0, MAX_FILENAME_LEN) || 'upload';
        const size = typeof data.size === 'number' && Number.isFinite(data.size) ? data.size : 0;

        // Reject declared sizes over the cap up front — saves a round-trip
        // (the HTTP PUT enforces the real cap on bytes regardless).
        if (size > this.maxBytes) {
            this.emitFailed(clientId, channel, id, `file exceeds ${this.maxBytes} byte limit`);
            return;
        }

        const metadata = data.metadata && typeof data.metadata === 'object'
            ? (data.metadata as Record<string, unknown>)
            : undefined;

        const uploader = this.uploaderFor(clientId);

        // Persist the pending row BEFORE issuing the URL so the HTTP PUT
        // handler can authorize against it. If the DDB write fails we fail
        // the upload rather than issue a URL with no backing row.
        await this.metadataRepo.create({
            uploadId: id,
            channel,
            uploader,
            filename,
            size,
            status: 'pending',
            ...(metadata ? { metadata } : {}),
        });

        this.metrics?.recordMetric?.('FileUpload.requested', 1);

        void this.router.sendToClient(clientId, {
            type: 'fileupload:url',
            channel,
            id,
            uploadUrl: this.uploadUrlFor(id),
            timestamp: new Date().toISOString(),
        });
    }

    private async handleComplete(clientId: string, channel: string, id: string): Promise<void> {
        const row = await this.metadataRepo.get(id);
        if (!row) {
            this.emitFailed(clientId, channel, id, 'unknown upload');
            return;
        }
        // The bytes must have actually landed (HTTP PUT flipped status to
        // 'uploaded'). A `complete` before the PUT lands is a client bug or
        // a race — fail it rather than broadcast a download URL for an
        // empty/absent blob.
        if (row.status !== 'uploaded' && row.status !== 'completed') {
            this.emitFailed(clientId, channel, id, `cannot complete upload in status '${row.status}'`);
            return;
        }

        if (row.status !== 'completed') {
            await this.metadataRepo.updateStatus(id, 'completed');
        }

        this.metrics?.recordMetric?.('FileUpload.completed', 1);

        // AV-SCAN deferred: emit complete directly. A scanner integration
        // would instead ack `fileupload:scanning` here and emit
        // `fileupload:clean` / `fileupload:infected` asynchronously.
        void this.router.sendToChannel(channel, {
            type: 'fileupload:complete',
            channel,
            id,
            downloadUrl: this.uploadUrlFor(id),
            filename: row.filename,
            size: row.size,
            timestamp: new Date().toISOString(),
        });
    }

    private async handleCancel(clientId: string, channel: string, id: string): Promise<void> {
        const row = await this.metadataRepo.get(id);
        // Idempotent: cancelling an unknown / already-terminal upload still
        // acks so the client's pending state resolves.
        if (row && row.status !== 'completed') {
            await this.metadataRepo.updateStatus(id, 'cancelled').catch(() => { /* best-effort */ });
            await this.blobStore.delete(id);
        }

        this.metrics?.recordMetric?.('FileUpload.cancelled', 1);

        void this.router.sendToClient(clientId, {
            type: 'fileupload:cancelled',
            channel,
            id,
            timestamp: new Date().toISOString(),
        });
    }
}
