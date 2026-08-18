// src/realtime-fanout/fileupload/FileBlobStore.ts — re-export shim.
// Implementation moved to `@connorhoehn/realtime-modules/fileupload`.
export {
    FileBlobStore,
    resolveMaxBytes,
    resolveBlobDir,
    sanitizeUploadId,
    DEFAULT_BLOB_DIR,
    DEFAULT_MAX_BYTES,
} from '@connorhoehn/realtime-modules/fileupload';
