// src/realtime-fanout/fileupload/upload-routes.ts
//
// Browser-facing HTTP surface for the gateway-native file-upload service:
//
//   PUT /api/uploads/:uploadId   — stream the file body into the blob dir,
//                                  size-capped (FILEUPLOAD_MAX_BYTES, default
//                                  25 MiB; 413 over). Flips the DDB row to
//                                  'uploaded'. 200 → { uploadId, size }.
//   GET /api/uploads/:uploadId   — stream the stored blob back with the
//                                  stored content-type + filename.
//
// Auth: Cognito ID token via `Authorization: Bearer <token>` — the SAME
// browser-session model the WS upgrade + /api/presence/channel/:c +
// /api/calls/active routes use (NOT the HMAC service-auth that gates the
// proxy-client /api/channels|presence|chat|activity routes — those are
// server-to-server). server.ts does the bearer→validateToken step (so the
// SKIP_AUTH dev bypass + JWKS verify path stay in one place) and passes the
// resolved `authedUserId` into these handlers, mirroring resume-route.ts.
//
// These handlers are extracted as standalone functions taking explicit deps
// so test/server/fileupload-routes.test.js can drive them with stub
// req/res + an in-memory metadata repo + a tmpdir blob store — the same
// hermetic pattern as resume-route.ts + api-routes.ts.

import * as http from 'http';
import { Transform } from 'stream';

import type { FileBlobStore } from './FileBlobStore';
import type { FileUploadMetadataRepository, FileUploadRow } from './FileUploadMetadataRepository';

export interface UploadRouteDeps {
    blobStore: FileBlobStore;
    metadataRepo: FileUploadMetadataRepository;
    maxBytes: number;
    /** Authoritative document policy; success also grants GET independent of live socket membership. */
    authorizeUpload?: (row: FileUploadRow, operation: 'read' | 'edit') => Promise<boolean | undefined>;
    logger: {
        debug?: (...args: unknown[]) => void;
        info?: (...args: unknown[]) => void;
        warn?: (...args: unknown[]) => void;
        error?: (...args: unknown[]) => void;
    };
    /**
     * Channel-membership predicate for the GET download authz check. Returns
     * true when `userId` is currently a member of `channel` (any live local
     * client of that user is subscribed). Optional: when omitted, GET falls
     * back to uploader-only access (fail-closed for non-owners). server.ts
     * wires this off the message-router's channel subscriber set.
     */
    isChannelMember?: (userId: string, channel: string) => boolean | Promise<boolean>;
    /**
     * Called as bytes land, with the CUMULATIVE count for this upload.
     *
     * This is the receiving side of the transfer counting what it actually
     * received. It exists here — in the HTTP route, on the socket that the
     * bytes are physically arriving on — rather than in the browser, because
     * a sender-reported percentage is unfalsifiable: a client can claim 99%
     * forever, or claim completion for a transfer that never happened, and
     * every observer in the channel would believe it.
     *
     * server.ts routes this into distributed-core's TransferRegistry (which
     * coalesces) and then into FileUploadService.publishProgress (which fans
     * out to the channel). Optional so the hermetic route tests don't need
     * either.
     */
    onProgress?: (uploadId: string, transferred: number) => void;
    /** Terminal notification so observers' progress bars stop. */
    onSettled?: (uploadId: string, phase: 'failed', error: string) => void;
}

const UPLOAD_PREFIX = '/api/uploads/';

/** Returns the (decoded) uploadId for an /api/uploads/:id path, or null. */
export function matchUploadRoute(urlPathOnly: string): string | null {
    if (!urlPathOnly.startsWith(UPLOAD_PREFIX)) return null;
    const rest = urlPathOnly.slice(UPLOAD_PREFIX.length).split('?')[0]?.replace(/\/+$/, '') ?? '';
    if (!rest || rest.includes('/')) return null; // single path segment only
    try {
        return decodeURIComponent(rest);
    } catch {
        return null;
    }
}

function writeJson(
    res: http.ServerResponse,
    status: number,
    body: unknown,
    corsHeaders: Record<string, string>,
): void {
    res.writeHead(status, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store', ...corsHeaders });
    res.end(JSON.stringify(body));
}

/**
 * PUT /api/uploads/:uploadId — stream the request body into the blob dir.
 * Assumes bearer-token validation already populated `authedUserId`.
 *
 *   200 → { uploadId, size }
 *   404 → no pending metadata row for this uploadId
 *   403 → row exists but belongs to a different uploader
 *   409 → row is in a terminal state (cancelled/failed)
 *   413 → body exceeded FILEUPLOAD_MAX_BYTES (partial blob unlinked)
 *   500 → blob write / metadata error
 */
export async function handleUploadPut(
    req: http.IncomingMessage,
    res: http.ServerResponse,
    uploadId: string,
    authedUserId: string,
    deps: UploadRouteDeps,
    corsHeaders: Record<string, string> = {},
): Promise<void> {
    let row;
    try {
        row = await deps.metadataRepo.get(uploadId);
    } catch (err: unknown) {
        deps.logger.error?.('[upload-routes] metadata get failed', { uploadId, error: err instanceof Error ? err.message : String(err) });
        writeJson(res, 500, { error: { code: 'INTERNAL_ERROR', message: 'metadata read failed' } }, corsHeaders);
        return;
    }
    if (!row) {
        writeJson(res, 404, { error: { code: 'UPLOAD_NOT_FOUND', message: 'no upload was requested for this id' } }, corsHeaders);
        return;
    }
    if (deps.authorizeUpload && await deps.authorizeUpload(row, 'edit') === false) {
        writeJson(res, 403, { error: { code: 'FORBIDDEN', message: 'Document upload denied' } }, corsHeaders);
        return;
    }
    // Ownership: an upload may only be PUT by the user who requested it.
    // Under SKIP_AUTH the uploader is 'anonymous' and authedUserId is
    // 'anonymous' too (dev), so the check is a no-op in that mode.
    if (row.uploader !== authedUserId && row.uploader !== 'anonymous') {
        writeJson(res, 403, { error: { code: 'FORBIDDEN', message: 'upload belongs to another user' } }, corsHeaders);
        return;
    }
    if (row.status === 'cancelled' || row.status === 'failed') {
        writeJson(res, 409, { error: { code: 'UPLOAD_TERMINAL', message: `upload is ${row.status}` } }, corsHeaders);
        return;
    }

    const contentType = (req.headers['content-type'] as string | undefined) || 'application/octet-stream';

    // Count what actually arrives, on the socket it arrives on.
    //
    // This MUST be a Transform, not a `req.on('data')` listener. Attaching a
    // data listener puts the stream into flowing mode immediately, while the
    // blob store only attaches ITS listener after an async mkdir — so every
    // chunk that arrives in that window is delivered to the counter and to
    // nobody else, and is silently lost. (Observed: a 28598-byte upload
    // stored as 26550 bytes, with a 200 and a cheerful progress bar.) A
    // Transform only pulls when the destination reads, so nothing can be
    // dropped no matter when the store attaches.
    let counted = 0;
    let source: NodeJS.ReadableStream = req;
    if (deps.onProgress) {
        const counter = new Transform({
            transform(chunk: Buffer, _enc, cb) {
                counted += chunk.length;
                deps.onProgress?.(uploadId, counted);
                cb(null, chunk);
            },
        });
        req.pipe(counter);
        source = counter;
    }

    let bytesWritten: number;
    try {
        bytesWritten = await deps.blobStore.putStream(uploadId, source, deps.maxBytes);
    } catch (err: unknown) {
        const code = (err as { code?: string }).code;
        if (code === 'TOO_LARGE') {
            // Best-effort flip to failed so a later `complete` is rejected.
            await deps.metadataRepo.updateStatus(uploadId, 'failed').catch(() => { /* */ });
            // Everyone in the channel has a progress bar on screen for this
            // upload. 413 tells the sender; only this tells them.
            deps.onSettled?.(uploadId, 'failed', 'file exceeded the size limit');
            writeJson(res, 413, { error: { code: 'PAYLOAD_TOO_LARGE', message: `upload exceeds ${deps.maxBytes} byte cap` } }, corsHeaders);
            return;
        }
        if (code === 'BAD_ID') {
            writeJson(res, 400, { error: { code: 'BAD_REQUEST', message: 'invalid upload id' } }, corsHeaders);
            return;
        }
        deps.logger.error?.('[upload-routes] blob write failed', { uploadId, error: err instanceof Error ? err.message : String(err) });
        deps.onSettled?.(uploadId, 'failed', 'upload failed');
        writeJson(res, 500, { error: { code: 'INTERNAL_ERROR', message: 'blob write failed' } }, corsHeaders);
        return;
    }

    // The bytes are down. Snap every observer to 100% now rather than leaving
    // the last coalesced tick (which could be 97%) as the final word until the
    // `complete` frame arrives a round-trip later.
    deps.onProgress?.(uploadId, bytesWritten);

    try {
        await deps.metadataRepo.updateStatus(uploadId, 'uploaded', { size: bytesWritten, contentType });
    } catch (err: unknown) {
        deps.logger.error?.('[upload-routes] metadata update failed', { uploadId, error: err instanceof Error ? err.message : String(err) });
        // Bytes are on disk but metadata didn't flip — surface 500 so the
        // client retries / fails rather than posting `complete` against a
        // still-'pending' row.
        writeJson(res, 500, { error: { code: 'INTERNAL_ERROR', message: 'metadata update failed' } }, corsHeaders);
        return;
    }

    writeJson(res, 200, { uploadId, size: bytesWritten }, corsHeaders);
}

/**
 * GET /api/uploads/:uploadId — stream the stored blob back.
 * Assumes bearer-token validation already populated `authedUserId`.
 *
 * AUTHZ: the caller must be EITHER the uploader OR a current member of the
 * upload's channel (the channel-shared-asset model — the downloadUrl is
 * broadcast to the whole channel on complete, so members are entitled). Any
 * other authed user is denied. Before this check the route returned the blob
 * to ANY authed user who knew/guessed the id — combined with the old
 * client-chosen id that was a trivial IDOR. Under SKIP_AUTH the uploader is
 * 'anonymous' and authedUserId is 'anonymous' too, so the check is a no-op.
 *
 *   200 → blob bytes with stored Content-Type + Content-Disposition
 *   403 → authed but neither uploader nor channel member
 *   404 → no metadata row, or blob missing on disk
 */
export async function handleUploadGet(
    _req: http.IncomingMessage,
    res: http.ServerResponse,
    uploadId: string,
    authedUserId: string,
    deps: UploadRouteDeps,
    corsHeaders: Record<string, string> = {},
): Promise<void> {
    let row;
    try {
        row = await deps.metadataRepo.get(uploadId);
    } catch (err: unknown) {
        deps.logger.error?.('[upload-routes] metadata get failed', { uploadId, error: err instanceof Error ? err.message : String(err) });
        writeJson(res, 500, { error: { code: 'INTERNAL_ERROR', message: 'metadata read failed' } }, corsHeaders);
        return;
    }
    if (!row || (row.status !== 'uploaded' && row.status !== 'completed')) {
        writeJson(res, 404, { error: { code: 'UPLOAD_NOT_FOUND', message: 'no downloadable upload for this id' } }, corsHeaders);
        return;
    }

    const authorizedDocument = deps.authorizeUpload ? await deps.authorizeUpload(row, 'read') : undefined;
    if (authorizedDocument === false) { writeJson(res, 403, { error: { code: 'FORBIDDEN', message: 'Document asset denied' } }, corsHeaders); return; }
    // An authorized grant works after reload with no live editor socket; legacy membership remains for other uploads.
    if (authorizedDocument !== true && authedUserId !== 'anonymous' && row.uploader !== authedUserId) {
        let isMember = false;
        if (deps.isChannelMember) {
            try {
                isMember = await Promise.resolve(deps.isChannelMember(authedUserId, row.channel));
            } catch (err: unknown) {
                deps.logger.warn?.('[upload-routes] isChannelMember check failed', { uploadId, error: err instanceof Error ? err.message : String(err) });
                isMember = false;
            }
        }
        if (!isMember) {
            writeJson(res, 403, { error: { code: 'FORBIDDEN', message: 'not permitted to download this upload' } }, corsHeaders);
            return;
        }
    }

    const stream = deps.blobStore.createReadStream(uploadId);
    if (!stream) {
        writeJson(res, 404, { error: { code: 'BLOB_NOT_FOUND', message: 'upload bytes are missing' } }, corsHeaders);
        return;
    }

    // Sanitize the filename for the Content-Disposition header (strip quotes
    // / control chars / CR-LF so a hostile filename can't inject headers).
    const safeName = (row.filename || 'download').replace(/[^A-Za-z0-9._ -]/g, '_').slice(0, 200);

    res.writeHead(200, {
        'Content-Type': row.contentType || 'application/octet-stream',
        'Content-Length': String(row.size),
        'Content-Disposition': `attachment; filename="${safeName}"`,
        // Uploaded bytes are user content: never sniffed, never executed, and
        // sandboxed if a browser is navigated straight to the URL.
        'X-Content-Type-Options': 'nosniff',
        'Content-Security-Policy': "sandbox; default-src 'none'",
        'Cache-Control': 'private, max-age=300',
        ...corsHeaders,
    });

    stream.on('error', (err: NodeJS.ErrnoException) => {
        deps.logger.error?.('[upload-routes] blob read stream error', { uploadId, error: err && err.message });
        // Headers are already sent — just destroy the response.
        res.destroy();
    });
    stream.pipe(res);
}
