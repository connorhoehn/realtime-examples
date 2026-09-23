/**
 * The gateway talks to Redis over two clients (publisher + subscriber) and
 * reports one `redisConnected`. It used to be set true on the PUBLISHER's
 * `connect` and false on EITHER client's `error`. After a Redis restart the
 * publisher came back first (true), the subscriber then failed one more
 * attempt (false), and its own reconnect ~5 s later set nothing — so the flag
 * stayed false with both clients healthy: /health said redis disconnected,
 * readiness went 0/1 for good and a one-replica Service refused new sockets
 * until the pod restarted (NFR #88, loop 13, Redis swap at 11:12:03Z).
 *
 * The flag is now derived from both clients every time either changes state.
 */
export interface RedisPairClient {
    readonly isReady?: boolean;
    on(event: string, listener: (...args: any[]) => void): unknown;
}

export function trackRedisPairReady(
    publisher: RedisPairClient,
    subscriber: RedisPairClient,
    onChange: (ready: boolean) => void,
): void {
    const refresh = () => onChange(Boolean(publisher.isReady && subscriber.isReady));
    for (const client of [publisher, subscriber]) {
        client.on('ready', refresh);
        client.on('error', () => onChange(false));
        client.on('end', () => onChange(false));
    }
}
