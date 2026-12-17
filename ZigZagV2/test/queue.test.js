'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { createJobQueue } = require('../src/queue');

test('queue enforces bounded concurrency and FIFO order', async () => {
  const queue = createJobQueue({ concurrency: 1, maxQueued: 2 });
  const order = [];
  let release;
  const gate = new Promise(resolve => { release = resolve; });
  const first = queue.enqueue(async () => { order.push('first'); await gate; return 1; });
  const second = queue.enqueue(async () => { order.push('second'); return 2; });
  const third = queue.enqueue(async () => { order.push('third'); return 3; });
  await new Promise(resolve => setImmediate(resolve));
  await assert.rejects(queue.enqueue(async () => 4), error => error.code === 'QUEUE_FULL');
  release();
  assert.deepEqual(await Promise.all([first, second, third]), [1, 2, 3]);
  assert.deepEqual(order, ['first', 'second', 'third']);
});
