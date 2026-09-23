// NFR #76: the work-graph source outbox drains on a 1 s `setInterval` with
// `void drainTick()`. With DynamoDB down, every tick's Query rejected with
// nobody listening — the unhandled rejection that restarted the gateway on a
// 1 s DynamoDB swap. A tick now fails on its own: the error is logged (first
// failure, then every 10th), later ticks back off exponentially up to
// `maxBackoffMs`, and the first success after a failure logs the recovery.

export interface BackoffTickLogger {
    warn(fields: Record<string, unknown>, message: string): void;
    info(fields: Record<string, unknown>, message: string): void;
}

export function createBackoffTick(
    name: string,
    run: () => Promise<void>,
    opts: { logger: BackoffTickLogger; baseMs?: number; maxBackoffMs?: number; now?: () => number },
): () => Promise<void> {
    const baseMs = opts.baseMs ?? 1_000;
    const maxBackoffMs = opts.maxBackoffMs ?? 30_000;
    const now = opts.now ?? Date.now;
    let failures = 0;
    let skipUntil = 0;
    return async () => {
        if (now() < skipUntil) return;
        try {
            await run();
            if (failures > 0) {
                opts.logger.info({ failures }, `${name}: recovered`);
                failures = 0;
            }
        } catch (err) {
            failures += 1;
            const backoffMs = Math.min(maxBackoffMs, baseMs * 2 ** Math.min(failures - 1, 16));
            skipUntil = now() + backoffMs;
            if (failures === 1 || failures % 10 === 0) {
                opts.logger.warn({ err, failures, backoffMs }, `${name}: failed, backing off`);
            }
        }
    };
}
