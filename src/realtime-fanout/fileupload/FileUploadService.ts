// src/realtime-fanout/fileupload/FileUploadService.ts
//
// Gateway wrapper over the library FileUploadService (v0.18.0 extraction).
// Injects this deployment's channel-authz interceptor into the library's
// authz seam — the default-allow library behavior is a cross-tenant
// isolation hole in this multi-tenant deployment.
import type { FileUploadServiceOptions } from '@connorhoehn/realtime-modules/fileupload';
import { enforceChannelPermission } from '../authz-interceptor';
import { authorizeDocumentOperation } from '../document-grant-policy';

// eslint-disable-next-line @typescript-eslint/no-var-requires
const { FileUploadService: LibFileUploadService } = require('@connorhoehn/realtime-modules/fileupload') as {
    FileUploadService: new (opts: FileUploadServiceOptions) => any;
};

export class FileUploadService extends LibFileUploadService {
    constructor(opts: FileUploadServiceOptions) {
        super({
            authz: (service, clientId, channel) => channel.startsWith('doc:') ? authorizeDocumentOperation(clientId, channel, service, 'update') : enforceChannelPermission(service, clientId, channel),
            ...opts,
        });
    }
}

export type {
    FileUploadServiceOptions,
    FileUploadMetadataStore,
    FileUploadRow,
} from '@connorhoehn/realtime-modules/fileupload';
