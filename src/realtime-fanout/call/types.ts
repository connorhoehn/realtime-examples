// src/realtime-fanout/call/types.ts
//
// Re-export shim. The call type surface moved home to
// `@connorhoehn/realtime-modules/call` in the v0.18.0 extraction (this
// repo's fork had evolved past the library ancestor; the evolved version
// is now the library). Kept so the many in-repo import sites and tests
// keep their paths; new code may import from the package directly.
export {
    ALLOWED_CALL_ACTIONS,
    isParticipantStateBroadcast,
} from '@connorhoehn/realtime-modules/call';
export type {
    ActiveCallState,
    CallAction,
    CallConfig,
    CallCrossNodePubSub,
    CallErrorFrame,
    CallEvent,
    CallInvite,
    CallLogger,
    CallMessageRouter,
    CallServiceOptions,
    CallSweeperIsLeader,
    CallWithSpan,
    CallUserStatus,
    DocumentCallInvite,
    DocumentCallInviteState,
    DocumentCallMeta,
    DocumentCallMetaPatch,
    DocumentCallMetaStore,
    DocumentCallOfflineInvite,
    DocumentCallPresenting,
    ParticipantStateBroadcast,
    UserClientMatch,
} from '@connorhoehn/realtime-modules/call';
