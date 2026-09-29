// test/realtime-fanout/chat/conversation-index-members.test.js
//
// Who a conversations-index write is for when a message changes. The index
// writes `peers = members` on every member's row, so a DM edit that named only
// the sender rewrote the sender's row to a conversation with nobody — the rail
// lost the other person and the header read "Conversation".

'use strict';

const { changedMessageIndexMembers } = require('../../../src/realtime-fanout/chat/adapters/conversationIndexMembers');

describe('changedMessageIndexMembers', () => {
    test('a DM edit keeps both people, whoever edited', () => {
        expect(changedMessageIndexMembers('chat:dm:dev-dave:dev-eve', 'dev-dave', [])).toEqual(['dev-dave', 'dev-eve']);
        expect(changedMessageIndexMembers('chat:dm:dev-dave:dev-eve', 'dev-eve', [])).toEqual(['dev-dave', 'dev-eve']);
    });

    test('a DM edit ignores whatever recipients were passed — the name is the roster', () => {
        expect(changedMessageIndexMembers('chat:dm:dev-dave:dev-eve', 'dev-dave', ['dev-dave'])).toEqual(['dev-dave', 'dev-eve']);
    });

    test('a hashed group DM writes nothing (its sends write nothing either)', () => {
        expect(changedMessageIndexMembers('chat:dmg:0123456789abcdef0123456789abcdef', 'dev-dave', [])).toEqual([]);
    });

    test('a channel: the sender plus the channel\'s recipients, once each', () => {
        expect(changedMessageIndexMembers('room:design', 'dev-dave', ['dev-eve', 'dev-dave', 'dev-bob'])).toEqual(['dev-dave', 'dev-eve', 'dev-bob']);
        expect(changedMessageIndexMembers('room:design', undefined, ['dev-eve'])).toEqual(['dev-eve']);
    });
});

describe('a card the server posts (no sender)', () => {
    test('in a DM: both members, so a DM whose only message is a call card has a row', () => {
        expect(changedMessageIndexMembers('chat:dm:dev-carol:dev-frank', undefined, [])).toEqual(['dev-carol', 'dev-frank']);
    });

    test('in a channel: nobody — channels are indexed from their sends', () => {
        expect(changedMessageIndexMembers('room:design', undefined, [])).toEqual([]);
    });
});
