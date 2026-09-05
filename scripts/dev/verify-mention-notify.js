// scripts/dev/verify-mention-notify.js
//
// Two clients. B connects and learns its server-side userId; A sends a message
// mentioning B; B must receive a `notification:new` frame of type "mention".
//
// This is the half unit tests cannot prove: that MentionNotifyingChatStore is
// actually WIRED into the running server's store chain, and that the message
// persisted first (the decorator notifies only after a successful store — so a
// missing DynamoDB table shows up here as silence, not as an error).
//
// Same prerequisites as verify-chat-metadata.js — see that file's header.
const WebSocket = require('/Users/dev/Projects/realtime-examples/node_modules/ws');
const URL = 'ws://localhost:8080';
const CHANNEL = 'mention-' + Date.now();

let done = false;
const finish = (ok, why) => {
  if (done) return; done = true;
  console.log(ok ? '  RESULT: PASS — mention delivered' : '  RESULT: FAIL — ' + why);
  process.exit(ok ? 0 : 1);
};
setTimeout(() => finish(false, 'no notification arrived within 20s'), 20000);

const a = new WebSocket(URL);
const b = new WebSocket(URL);
let bUserId = null;

b.on('message', (raw) => {
  let m; try { m = JSON.parse(raw.toString()); } catch { return; }
  if (m.type === 'session' && m.clientId) {
    // SKIP_AUTH mints a userId per connection; presence carries it.
    b.send(JSON.stringify({ service: 'chat', action: 'join', channel: CHANNEL }));
  }
  if (m.type === 'chat' && m.action === 'message' && m.message && m.message.userId && !bUserId) {
    // Learn B's own id from its own echoed join/message is unreliable; instead
    // read it from any frame the server stamps for this connection.
  }
  if (m.type === 'notification' || (m.type && String(m.type).startsWith('notification'))) {
    console.log('  B received: ' + JSON.stringify(m).slice(0, 240));
    finish(true);
  }
});

// B announces itself by sending a message; the echo tells us B's server-side userId.
b.on('open', () => {
  setTimeout(() => b.send(JSON.stringify({ service: 'chat', action: 'send', channel: CHANNEL, message: 'b here' })), 900);
});
b.on('message', (raw) => {
  let m; try { m = JSON.parse(raw.toString()); } catch { return; }
  if (!bUserId && m.type === 'chat' && m.action === 'message' && m.message && m.message.message === 'b here') {
    bUserId = m.message.userId;
    console.log('  B userId: ' + bUserId);
    // A mentions B.
    a.send(JSON.stringify({
      service: 'chat', action: 'send', channel: CHANNEL,
      message: 'hey @B look at this',
      metadata: { displayName: 'Alice', mentions: [{ id: bUserId, label: 'B' }] },
    }));
  }
});

a.on('open', () => a.send(JSON.stringify({ service: 'chat', action: 'join', channel: CHANNEL })));
a.on('error', (e) => finish(false, 'A ws error ' + e.message));
b.on('error', (e) => finish(false, 'B ws error ' + e.message));
