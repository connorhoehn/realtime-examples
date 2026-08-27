// src/realtime-fanout/fileupload/index.ts
//
// Barrel for the gateway-native file-upload service. See
// FileUploadService.ts for the WS lifecycle, upload-routes.ts for the
// PUT/GET HTTP surface, FileBlobStore.ts for the filesystem blob backend,
// and FileUploadMetadataRepository.ts for the DDB `file-uploads` table.

export { FileUploadService } from './FileUploadService';
export type { FileUploadServiceOptions } from './FileUploadService';
export { TenantScopedBlobStore } from './TenantScopedBlobStore';
export { FileBlobStore, resolveBlobDir, resolveMaxBytes, sanitizeUploadId, DEFAULT_BLOB_DIR, DEFAULT_MAX_BYTES } from './FileBlobStore';
export { FileUploadMetadataRepository } from './FileUploadMetadataRepository';
export type { FileUploadRow, FileUploadStatus } from './FileUploadMetadataRepository';
export { matchUploadRoute, handleUploadPut, handleUploadGet } from './upload-routes';
export type { UploadRouteDeps } from './upload-routes';
