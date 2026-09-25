// src/realtime-fanout/call/CallService.ts
//
// Gateway wrapper over the library CallService (v0.18.0 extraction — the
// implementation that evolved in this repo now lives in
// `@connorhoehn/realtime-modules/call`). This subclass exists for glue only:
//   - injecting distributed-core's `withSpan` so call actions keep their
//     tracing without every construction site knowing about the seam;
//   - document calls: telling platform-api what the sockets showed. RM ends a
//     document call when its roster empties (rejoin grace expired, dead
//     replica pruned, host ended it) and announces `user-status: left` for a
//     person who is gone; PA's session row is told both, so its discovery
//     count and `active` flag follow the sockets instead of waiting ~5 min
//     for PA's reaper. Each event happens once, on the replica that saw it.
import type { CallServiceOptions } from '@connorhoehn/realtime-modules/call';
import type { DocumentCallPlatformReporter } from './documentCallWiring';

// eslint-disable-next-line @typescript-eslint/no-var-requires
const { CallService: LibCallService } = require('@connorhoehn/realtime-modules/call') as {
    CallService: new (opts: CallServiceOptions) => any;
};
// eslint-disable-next-line @typescript-eslint/no-var-requires
const { withSpan } = require('distributed-core') as {
    withSpan: NonNullable<CallServiceOptions['withSpan']>;
};

export interface GatewayCallServiceOptions extends CallServiceOptions {
    /** Document calls: report participants gone and calls ended to platform-api. */
    platformReporter?: DocumentCallPlatformReporter | null;
}

export class CallService extends LibCallService {
    private readonly _platformReporter: DocumentCallPlatformReporter | null;

    constructor(opts: GatewayCallServiceOptions) {
        const { platformReporter, ...rest } = opts;
        super({ withSpan, ...rest });
        this._platformReporter = platformReporter ?? null;
    }

    /** RM builds this for every document-call status change it sends. */
    userStatusEnvelope(callId: string, meta: any, userId: string, status: string, reason: string, extra: Record<string, unknown> = {}): any {
        const env = super.userStatusEnvelope(callId, meta, userId, status, reason, extra);
        if (status === 'left' && this._platformReporter && meta?.documentId && userId) {
            void this._platformReporter.left(meta.documentId, callId, userId).catch(() => { /* logged by reporter */ });
        }
        return env;
    }

    async endDocumentCall(callId: string, meta: any, reason: string, endedBy?: string): Promise<void> {
        await super.endDocumentCall(callId, meta, reason, endedBy);
        if (this._platformReporter && meta?.documentId) {
            await this._platformReporter.ended(meta.documentId, callId, reason).catch(() => { /* logged by reporter */ });
        }
    }
}

export { ALLOWED_CALL_ACTIONS } from '@connorhoehn/realtime-modules/call';
