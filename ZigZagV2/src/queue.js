'use strict';

function createJobQueue({ concurrency = 2, maxQueued = 12 } = {}) {
  if (!Number.isSafeInteger(concurrency) || concurrency < 1) throw new TypeError('concurrency must be a positive integer');
  if (!Number.isSafeInteger(maxQueued) || maxQueued < 0) throw new TypeError('maxQueued must be a non-negative integer');
  let active = 0;
  const waiting = [];

  function pump() {
    while (active < concurrency && waiting.length) {
      const item = waiting.shift();
      active += 1;
      Promise.resolve().then(item.task).then(
        value => { active -= 1; item.resolve(value); pump(); },
        error => { active -= 1; item.reject(error); pump(); },
      );
    }
  }

  function enqueue(task) {
    if (typeof task !== 'function') return Promise.reject(new TypeError('task must be a function'));
    if (active >= concurrency && waiting.length >= maxQueued) {
      return Promise.reject(Object.assign(new Error('ZigZag queue is full.'), { code: 'QUEUE_FULL' }));
    }
    return new Promise((resolve, reject) => {
      waiting.push({ task, resolve, reject });
      pump();
    });
  }

  return Object.freeze({
    enqueue,
    stats: () => Object.freeze({ active, waiting: waiting.length, concurrency, maxQueued }),
  });
}

module.exports = { createJobQueue };
