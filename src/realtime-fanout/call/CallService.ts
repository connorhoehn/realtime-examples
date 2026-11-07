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
    /**
     * Lobbies where an untargeted ("ambient") invite may go out — it rings
     * every connected client. realtime-modules 0.146.0 refuses them
     * everywhere; this re-opens exactly these lobbies and keeps every other
     * lobby refused with the library's `untargeted-invite` error. Unset or
     * empty: the library's closed default, untouched.
     */
    ambientInviteLobbies?: Iterable<string> | null;
}

/** The lobbies the gateway opens to ambient invites by default: the header's shared hangout. */
export const DEFAULT_AMBIENT_INVITE_LOBBIES = ['global-hangout'];

/** `CALL_AMBIENT_INVITE_LOBBIES` (comma-separated); unset = the default, `""` = none. */
export function ambientInviteLobbiesFromEnv(env: Record<string, string | undefined> = process.env): string[] {
    const raw = env.CALL_AMBIENT_INVITE_LOBBIES;
    if (raw === undefined) return DEFAULT_AMBIENT_INVITE_LOBBIES.slice();
    return raw.split(',').map((l) => l.trim()).filter(Boolean);
}

function unwrapInvite(data: any): any {
    let payload = data ?? {};
    const nested = payload?.data;
    if (payload.callId == null && payload.lobbyName == null && nested && typeof nested === 'object' && !Array.isArray(nested)) {
        payload = { ...nested, ...payload };
    }
    return payload;
}

export class CallService extends LibCallService {
    private readonly _platformReporter: DocumentCallPlatformReporter | null;
    private readonly _ambientLobbies: Set<string> | null;

    constructor(opts: GatewayCallServiceOptions) {
        const { platformReporter, ambientInviteLobbies, ...rest } = opts;
        const ambient = new Set(Array.from(ambientInviteLobbies ?? []).filter((l) => typeof l === 'string' && l.length > 0));
        // Opening the library's gate is safe only because handleCallEvent
        // below re-closes it for every lobby not on the list.
        super({
            withSpan,
            ...rest,
            ...(ambient.size > 0
                ? { config: { ...(rest.config ?? {}), allowUntargetedInvites: true, refuseEmptyTargets: false } }
                : {}),
        });
        this._platformReporter = platformReporter ?? null;
        this._ambientLobbies = ambient.size > 0 ? ambient : null;
    }

    async handleCallEvent(clientId: string, action: any, data: any): Promise<void> {
        if (this._ambientLobbies && action === 'invite') {
            const payload = unwrapInvite(data);
            const targets: string[] = (this as any).normalizeTargetUserIds(payload);
            const lobbyName = payload.lobbyName;
            const documentCall = payload.kind === 'document-review' && !!(this as any).metaStore;
            if (targets.length === 0 && !documentCall && !(typeof lobbyName === 'string' && this._ambientLobbies.has(lobbyName))) {
                this.logger?.warn?.(`[CallService] refused untargeted invite from ${clientId} (callId=${payload.callId} lobby=${lobbyName}): not an ambient lobby`);
                this.sendError(clientId, 'invite needs targetUserIds: an untargeted invite would ring every connected client', {
                    action,
                    ...(typeof payload.callId === 'string' ? { callId: payload.callId } : {}),
                    ...(typeof lobbyName === 'string' ? { lobbyName } : {}),
                    ...(typeof payload.requestId === 'string' && payload.requestId.length <= 128 ? { requestId: payload.requestId } : {}),
                    code: 'untargeted-invite',
                });
                return;
            }
        }
        return super.handleCallEvent(clientId, action, data);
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
