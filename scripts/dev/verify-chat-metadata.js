// scripts/dev/verify-chat-metadata.js
//
// Proves the chat wire contract against a RUNNING gateway: a message carrying
// metadata.mentions + metadata.attachments is accepted, broadcast, and replayed
// from history with that metadata intact.
//
// Needs: redis, dynamodb-local (WITH -sharedDb), and `npm run dev:gw`.
//
//   docker run -d --name rte-redis -p 6379:6379 redis:7-alpine
//   docker run -d --name rte-ddb -p 8000:8000 amazon/dynamodb-local \
//     -jar DynamoDBLocal.jar -inMemory -sharedDb
//
// The -sharedDb flag is NOT optional: without it DynamoDB-local partitions
// tables by credential set, so a table created with the CLI is invisible to the
// gateway and every write fails "Cannot do operations on a non-existent table".
//
//   aws --endpoint-url http://localhost:8000 dynamodb create-table \
//     --table-name chat-messages \
//     --attribute-definitions AttributeName=channelId,AttributeType=S \
//       AttributeName=messageId,AttributeType=S \
//     --key-schema AttributeName=channelId,KeyType=HASH \
//       AttributeName=messageId,KeyType=RANGE \
//     --billing-mode PAY_PER_REQUEST --region us-east-1
const WebSocket = require('/Users/dev/Projects/realtime-examples/node_modules/ws');

const URL = 'ws://localhost:8080';
const CHANNEL = 'verify-' + Date.now();
const ws = new WebSocket(URL);
const seen = [];
let done = false;

const finish = (ok, why) => {
  if (done) return; done = true;
  console.log(ok ? '  RESULT: PASS' : '  RESULT: FAIL — ' + why);
  try { ws.close(); } catch {}
  process.exit(ok ? 0 : 1);
};

setTimeout(() => finish(false, 'timed out'), 25000);

ws.on('open', () => {
  console.log('  connected');
  ws.send(JSON.stringify({ service: 'chat', action: 'join', channel: CHANNEL }));
  setTimeout(() => {
    ws.send(JSON.stringify({
      service: 'chat',
      action: 'send',
      channel: CHANNEL,
      message: 'look at this @Nora',
      metadata: {
        displayName: 'Verifier',
        mentions: [{ id: 'dev-nora', label: 'Nora DaSilva' }],
        attachments: [{ id: 'att-1', name: 'shot.png', size: 2048, contentType: 'image/png', url: 'http://x/att-1' }],
        html: '<p>look at this <span class="mention">@Nora</span></p>',
      },
    }));
  }, 600);
  // Ask for history after the write has settled.
  setTimeout(() => ws.send(JSON.stringify({ service: 'chat', action: 'history', channel: CHANNEL, limit: 20 })), 2500);
});

ws.on('message', (raw) => {
  let m; try { m = JSON.parse(raw.toString()); } catch { return; }
  seen.push(m.type);
  if (process.env.TRACE) console.log('   frame> ' + JSON.stringify(m).slice(0, 220));
  const carriers = [];
  if (m.type && String(m.type).startsWith('chat')) {
    if (m.message) carriers.push(m.message);
    if (Array.isArray(m.messages)) carriers.push(...m.messages);
  }
  for (const c of carriers) {
    const md = c && c.metadata;
    if (md && Array.isArray(md.mentions) && md.mentions[0] && md.mentions[0].id === 'dev-nora') {
      const att = Array.isArray(md.attachments) ? md.attachments[0] : null;
      console.log('  frame        : ' + m.type);
      console.log('  body         : ' + c.message);
      console.log('  mentions[0]  : ' + JSON.stringify(md.mentions[0]));
      console.log('  attachment[0]: ' + (att ? att.name + ' (' + att.contentType + ')' : 'MISSING'));
      console.log('  html kept    : ' + (typeof md.html === 'string' ? 'yes' : 'no'));
      if (m.action === 'history') finish(!!att, 'history lacked the attachment');
    }
  }
});

ws.on('error', (e) => finish(false, 'ws error: ' + e.message));
ws.on('close', () => { if (!done) finish(false, 'closed early; frames: ' + seen.join(',')); });
