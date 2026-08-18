// src/realtime-fanout/call/CallService.ts
//
// Gateway wrapper over the library CallService (v0.18.0 extraction — the
// implementation that evolved in this repo now lives in
// `@connorhoehn/realtime-modules/call`). This subclass exists for exactly
// one piece of glue: injecting distributed-core's `withSpan` so call
// actions keep their tracing without every construction site (server.ts,
// tests) having to know about the seam. Everything else passes through.
import type { CallServiceOptions } from '@connorhoehn/realtime-modules/call';

// eslint-disable-next-line @typescript-eslint/no-var-requires
const { CallService: LibCallService } = require('@connorhoehn/realtime-modules/call') as {
    CallService: new (opts: CallServiceOptions) => any;
};
// eslint-disable-next-line @typescript-eslint/no-var-requires
const { withSpan } = require('distributed-core') as {
    withSpan: NonNullable<CallServiceOptions['withSpan']>;
};

export class CallService extends LibCallService {
    constructor(opts: CallServiceOptions) {
        super({ withSpan, ...opts });
    }
}

export { ALLOWED_CALL_ACTIONS } from '@connorhoehn/realtime-modules/call';
