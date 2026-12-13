import assert from 'node:assert/strict';
import { setTimeout as sleep } from 'node:timers/promises';
import { Miniflare, convertV4MiniflareOptions } from 'miniflare';

// No account credentials, network service bindings, persistent storage, or application resources.
const q = 'roteiva-ci-harness-queue';
const cron = '49 23 31 12 *';
const mf = new Miniflare(convertV4MiniflareOptions({
  host: '127.0.0.1',
  workers: [{ name: 'roteiva-trigger-harness', modules: true,
  compatibilityDate: '2026-10-19',
  queueProducers: { EVENTS: q },
  queueConsumers: { [q]: { maxBatchSize: 1, maxBatchTimeout: 1, maxRetries: 1 } },
  script: `
let event = null;
let deliveries = [];
export default {
  fetch() { return Response.json({event, deliveries}); },
  scheduled(controller) { event = {cron:controller.cron, at:controller.scheduledTime}; controller.noRetry(); },
  queue(batch) { for (const m of batch.messages) { deliveries.push({queue:batch.queue,body:m.body}); m.ack(); } },
};
`,
  }],
}));
try {
  const worker = await mf.getWorker('roteiva-trigger-harness');
  const at = 1767225600000;
  const result = await worker.scheduled({cron,scheduledTime:new Date(at)});
  assert.equal(result.outcome,'ok'); assert.equal(result.noRetry,true);
  const queue = await mf.getQueueProducer('EVENTS','roteiva-trigger-harness');
  const fixture = {type:'reviewed-test-only',id:1};
  await queue.send(fixture);
  const deadline = Date.now()+10000;
  let state;
  do {
    state = await (await mf.dispatchFetch('http://localhost/observed')).json();
    if (state.deliveries.length) break;
    await sleep(50);
  } while (Date.now()<deadline);
  assert.deepEqual(state,{event:{cron,at},deliveries:[{queue:q,body:fixture}]});
  console.log('PASS: local workerd dispatched a scheduled event and delivered one real embedded-queue message.');
} finally {
  await mf.dispose();
}
