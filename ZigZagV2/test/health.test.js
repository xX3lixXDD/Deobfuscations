'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const http = require('node:http');
const { EventEmitter, once } = require('node:events');
const { Events } = require('discord.js');
const config = require('../src/config');
const { createBot } = require('../src/index');

class FakeClient extends EventEmitter {
  constructor() {
    super();
    this.ready = false;
  }

  async login() {}
  isReady() { return this.ready; }
  destroy() {}
}

async function getUnusedPort() {
  const probe = http.createServer();
  probe.listen(0, '127.0.0.1');
  await once(probe, 'listening');
  const { port } = probe.address();
  await new Promise((resolve, reject) => probe.close(error => error ? reject(error) : resolve()));
  return port;
}

test('ZigZag serves Railway /healthz and reports Discord readiness', async t => {
  const previousPort = process.env.PORT;
  const port = await getUnusedPort();
  process.env.PORT = String(port);
  t.after(() => {
    if (previousPort === undefined) delete process.env.PORT;
    else process.env.PORT = previousPort;
  });

  const client = new FakeClient();
  const bot = createBot({ client, config: { ...config, token: 'test-token' } });
  t.after(() => bot.stop());
  await bot.start();

  const endpoint = `http://127.0.0.1:${port}/healthz`;
  const beforeReady = await fetch(endpoint);
  assert.equal(beforeReady.status, 503);
  assert.equal(await beforeReady.text(), 'not ready\n');

  client.ready = true;
  client.emit(Events.ClientReady, { user: { tag: 'zigzag-test' } });
  const afterReady = await fetch(endpoint);
  assert.equal(afterReady.status, 200);
  assert.equal(await afterReady.text(), 'ok\n');

  const missingRoute = await fetch(`http://127.0.0.1:${port}/not-found`);
  assert.equal(missingRoute.status, 404);
  assert.equal(await missingRoute.text(), 'not found\n');
});
