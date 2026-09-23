import { EventEmitter } from 'events';
import { trackRedisPairReady } from '../src/utils/redis-pair-health';

class FakeClient extends EventEmitter {
    isReady = false;
    up() { this.isReady = true; this.emit('ready'); }
    down(event: 'error' | 'end' = 'error') { this.isReady = false; this.emit(event, new Error('Socket closed unexpectedly')); }
}

describe('trackRedisPairReady', () => {
    test('a subscriber that reconnects after the publisher leaves the pair connected (Redis swap order, NFR #88)', () => {
        const pub = new FakeClient();
        const sub = new FakeClient();
        const states: boolean[] = [];
        trackRedisPairReady(pub, sub, (ready) => states.push(ready));
        pub.up(); sub.up();
        expect(states.at(-1)).toBe(true);
        // Redis restarts: both drop, the publisher returns first, the
        // subscriber fails once more, then returns ~5 s later.
        pub.down(); sub.down();
        pub.up();
        expect(states.at(-1)).toBe(false);
        sub.down();
        expect(states.at(-1)).toBe(false);
        sub.up();
        expect(states.at(-1)).toBe(true);
    });

    test('is not connected while either client is down', () => {
        const pub = new FakeClient();
        const sub = new FakeClient();
        let ready = true;
        trackRedisPairReady(pub, sub, (r) => { ready = r; });
        pub.up();
        expect(ready).toBe(false);
        sub.up();
        expect(ready).toBe(true);
        sub.down('end');
        expect(ready).toBe(false);
    });
});
