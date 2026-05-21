'use strict';

const { SubscriptionTracker } = require('@connorhoehn/realtime-modules/chat');

describe('SubscriptionTracker', () => {
    describe('Map compatibility', () => {
        test('exposes the same Map<string, Set<string>> shape consumer tests rely on', () => {
            const t = new SubscriptionTracker();
            t.set('c-1', new Set(['ch-a', 'ch-b']));
            expect(t.has('c-1')).toBe(true);
            expect(t.get('c-1').size).toBe(2);
            expect(t.get('c-1').has('ch-a')).toBe(true);
            expect(t.size).toBe(1);
            t.delete('c-1');
            expect(t.has('c-1')).toBe(false);
        });

        test('supports for..of iteration with [clientId, channels] pairs', () => {
            const t = new SubscriptionTracker();
            t.set('c-1', new Set(['ch-a']));
            t.set('c-2', new Set(['ch-b', 'ch-c']));
            const seen = [];
            for (const [clientId, channels] of t.entries()) {
                seen.push([clientId, Array.from(channels).sort()]);
            }
            expect(seen.sort()).toEqual([['c-1', ['ch-a']], ['c-2', ['ch-b', 'ch-c']]]);
        });
    });

    describe('addSubscription', () => {
        test('creates a Set on first add for a client', () => {
            const t = new SubscriptionTracker();
            t.addSubscription('c-1', 'ch-a');
            expect(t.get('c-1')).toBeInstanceOf(Set);
            expect(t.get('c-1').has('ch-a')).toBe(true);
        });

        test('appends to existing Set on subsequent adds', () => {
            const t = new SubscriptionTracker();
            t.addSubscription('c-1', 'ch-a');
            t.addSubscription('c-1', 'ch-b');
            expect(t.get('c-1').size).toBe(2);
        });

        test('is idempotent on duplicate (clientId, channel) pairs', () => {
            const t = new SubscriptionTracker();
            t.addSubscription('c-1', 'ch-a');
            t.addSubscription('c-1', 'ch-a');
            expect(t.get('c-1').size).toBe(1);
        });
    });

    describe('removeSubscription', () => {
        test('removes the channel and returns true', () => {
            const t = new SubscriptionTracker();
            t.addSubscription('c-1', 'ch-a');
            t.addSubscription('c-1', 'ch-b');
            expect(t.removeSubscription('c-1', 'ch-a')).toBe(true);
            expect(t.get('c-1').has('ch-a')).toBe(false);
            expect(t.get('c-1').has('ch-b')).toBe(true);
        });

        test('removes the clientId entry when its last channel is removed', () => {
            const t = new SubscriptionTracker();
            t.addSubscription('c-1', 'ch-a');
            t.removeSubscription('c-1', 'ch-a');
            expect(t.has('c-1')).toBe(false);
            expect(t.size).toBe(0);
        });

        test('returns false when the client was never tracked', () => {
            const t = new SubscriptionTracker();
            expect(t.removeSubscription('ghost', 'ch-a')).toBe(false);
        });

        test('returns false when the client exists but channel was not subscribed', () => {
            const t = new SubscriptionTracker();
            t.addSubscription('c-1', 'ch-a');
            expect(t.removeSubscription('c-1', 'ch-z')).toBe(false);
            expect(t.has('c-1')).toBe(true);
        });
    });

    describe('removeClient', () => {
        test('returns all tracked channels and removes the client', () => {
            const t = new SubscriptionTracker();
            t.addSubscription('c-1', 'ch-a');
            t.addSubscription('c-1', 'ch-b');
            const channels = t.removeClient('c-1');
            expect(channels.sort()).toEqual(['ch-a', 'ch-b']);
            expect(t.has('c-1')).toBe(false);
        });

        test('returns an empty array for an unknown client', () => {
            const t = new SubscriptionTracker();
            expect(t.removeClient('ghost')).toEqual([]);
        });
    });

    describe('getChannels', () => {
        test('returns channels as an array', () => {
            const t = new SubscriptionTracker();
            t.addSubscription('c-1', 'ch-a');
            t.addSubscription('c-1', 'ch-b');
            expect(t.getChannels('c-1').sort()).toEqual(['ch-a', 'ch-b']);
        });

        test('returns [] for an unknown client', () => {
            const t = new SubscriptionTracker();
            expect(t.getChannels('ghost')).toEqual([]);
        });
    });

    describe('hasSubscription', () => {
        test('true when both client and channel are tracked', () => {
            const t = new SubscriptionTracker();
            t.addSubscription('c-1', 'ch-a');
            expect(t.hasSubscription('c-1', 'ch-a')).toBe(true);
        });

        test('false when client is tracked but channel is not', () => {
            const t = new SubscriptionTracker();
            t.addSubscription('c-1', 'ch-a');
            expect(t.hasSubscription('c-1', 'ch-z')).toBe(false);
        });

        test('false when client is not tracked at all', () => {
            const t = new SubscriptionTracker();
            expect(t.hasSubscription('ghost', 'ch-a')).toBe(false);
        });
    });

    describe('clientsSubscribedTo', () => {
        test('yields only clients subscribed to the named channel', () => {
            const t = new SubscriptionTracker();
            t.addSubscription('c-match-1', 'shared');
            t.addSubscription('c-match-2', 'shared');
            t.addSubscription('c-other', 'private');
            const found = Array.from(t.clientsSubscribedTo('shared')).sort();
            expect(found).toEqual(['c-match-1', 'c-match-2']);
        });

        test('yields nothing for a channel with no subscribers', () => {
            const t = new SubscriptionTracker();
            t.addSubscription('c-1', 'ch-a');
            expect(Array.from(t.clientsSubscribedTo('ghost'))).toEqual([]);
        });
    });

    describe('getStats', () => {
        test('returns subscribedClients + totalSubscriptions counts', () => {
            const t = new SubscriptionTracker();
            t.addSubscription('c-1', 'ch-a');
            t.addSubscription('c-1', 'ch-b');
            t.addSubscription('c-2', 'ch-a');
            expect(t.getStats()).toEqual({
                subscribedClients: 2,
                totalSubscriptions: 3,
            });
        });

        test('zeros after all clients removed', () => {
            const t = new SubscriptionTracker();
            t.addSubscription('c-1', 'ch-a');
            t.removeClient('c-1');
            expect(t.getStats()).toEqual({
                subscribedClients: 0,
                totalSubscriptions: 0,
            });
        });
    });
});
