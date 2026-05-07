// src/pipeline-relay.js
//
// !!! TEMPORARY STUB — Agent β placeholder for hub task #2200 !!!
//
// Agent α owns the real implementation. This stub exists so the gateway
// boots while α's worktree is in flight; the integrator MUST replace this
// file with α's version before merge.
//
// Documented signature (matches what α is shipping):
//
//   const { start } = require('./pipeline-relay');
//   const stop = start({
//     eventSource,    // EventEmitter — relay emits 'event' frames here
//     redisUrl,       // string — Redis URL for the cluster pubsub channel
//     logger,         // gateway logger
//   });
//   await stop();     // returns a Promise that resolves when the relay is closed
//
// Real behaviour (per task #2200): subscribe to the cluster's pipeline
// event topic over Redis, normalize each message into the BusEvent shape
// PipelineBridge expects, and re-emit on `eventSource.emit('event', ev)`.

function start({ eventSource, redisUrl, logger } = {}) {
    if (!eventSource) {
        throw new Error('pipeline-relay.start: eventSource is required');
    }
    const log = logger || console;
    log.warn(
        '[pipeline-relay] STUB ACTIVE — no events will flow until Agent α\'s pipeline-relay.js lands. '
        + '(task #2200, Agent β placeholder)',
        { redisUrl: redisUrl || '(none)' },
    );

    // No-op stop handle. Real implementation closes the Redis subscriber.
    return async function stop() {
        log.info('[pipeline-relay] stub stop() called — no-op');
    };
}

module.exports = { start };
