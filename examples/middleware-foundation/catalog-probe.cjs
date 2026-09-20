#!/usr/bin/env node
// Exercise the installed catalog consumer against MQ and a real store outage.
const assert = require('node:assert/strict');
const readline = require('node:readline');
const { DurableTransport } = require('@connorhoehn/event-catalog/durable');
const { createServiceRequestHeaders } = require('@connorhoehn/service-runtime');
const input = readline.createInterface({ input: process.stdin })[Symbol.asyncIterator]();
const transport = new DurableTransport({ url: 'http://message-queue:3000', maxProcessingAttempts: 1,
  requestHeaders: createServiceRequestHeaders({ secret: process.env.MQ_SERVICE_AUTH_SECRET, serviceId: 'platform-api', audience: 'message-queue' }),
  acknowledgementTimeoutMs: 8000, logger: { debug() {}, info() {}, warn() {}, error() {} } });
const queue = 'foundation-catalog-ack';
async function until(predicate) {
  const deadline = Date.now() + 25000;
  while (!predicate()) {
    if (Date.now() > deadline) throw Error('Timed out: ' + JSON.stringify(transport.getMetrics(queue)));
    await new Promise(resolve => setTimeout(resolve, 50));
  }
}
(async () => {
  await transport.connect();
  await transport.publish(queue, { eventName: 'foundation:ack', payload: { retained: true },
    metadata: { id: 'foundation-one', producer: 'acceptance', timestamp: Date.now() } });
  let handled = 0;
  transport.subscribe(queue, async envelope => {
    assert.equal(envelope.payload.retained, true);
    handled++;
    if (handled === 1) {
      console.log(JSON.stringify({ readyForOutage: true }));
      assert.equal((await input.next()).value, 'release');
    }
  }, { visibilityTimeout: 2, pollingInterval: 100 });
  await until(() => transport.getMetrics(queue).failed >= 1);
  assert.equal(transport.getMetrics(queue).received, 0);
  assert.equal(transport.getOverflowStats().handlerFailures, 0);
  assert.equal(transport.getDLQ().length, 0);
  console.log(JSON.stringify({ acknowledgementFailureObserved: true }));
  assert.equal((await input.next()).value, 'recover');
  await until(() => transport.getMetrics(queue).received >= 1);
  assert(handled >= 2, 'Queue must redeliver after failed acknowledgement');
  assert.equal(transport.getDLQ().length, 0);
  console.log(JSON.stringify({ redeliveryRecovered: true }));
})().catch(error => { console.error(error); process.exitCode = 1; }).finally(async () => {
  await transport.disconnect();
  await input.return();
  process.stdin.pause();
});
