'use strict';
const test = require('node:test');
const assert = require('node:assert');
const { spawn } = require('node:child_process');
const path = require('node:path');
const WebSocket = require('ws');
const { createRateBucket } = require('../ratelimit');

test('bucket allows a burst, drops the excess, closes on long flooding, and recovers', () => {
  let time = 0;
  const bucket = createRateBucket({ burst: 5, perSecond: 1, maxDrops: 3, now: () => time });
  for (let i = 0; i < 5; i += 1) assert.strictEqual(bucket.take(), 'ok');
  assert.strictEqual(bucket.take(), 'drop');
  time += 2000;
  assert.strictEqual(bucket.take(), 'ok');
  assert.strictEqual(bucket.take(), 'ok');
  assert.strictEqual(bucket.take(), 'drop');
  assert.strictEqual(bucket.take(), 'drop');
  assert.strictEqual(bucket.take(), 'close');
  time += 10000;
  assert.strictEqual(bucket.take(), 'ok');
});

test('warning is not repeated more often than every 2 seconds', () => {
  let time = 10000;
  const bucket = createRateBucket({ now: () => time });
  assert.strictEqual(bucket.shouldWarn(), true);
  assert.strictEqual(bucket.shouldWarn(), false);
  time += 2500;
  assert.strictEqual(bucket.shouldWarn(), true);
});

test('server closes a flooding socket but serves a normal one', async (t) => {
  const port = 3900 + Math.floor(Math.random() * 90);
  const child = spawn(process.execPath, [path.join(__dirname, '..', 'server.js')], {
    env: { ...process.env, PORT: String(port), WS_RATE_BURST: '10', WS_RATE_PER_SEC: '1', WS_RATE_MAX_DROPS: '20' }
  });
  t.after(() => child.kill());
  await new Promise((resolve) => child.stdout.on('data', (data) => String(data).includes('listening') && resolve()));
  const open = () => new Promise((resolve) => { const ws = new WebSocket(`ws://127.0.0.1:${port}`); ws.once('open', () => resolve(ws)); });

  const normal = await open();
  const pongs = [];
  normal.on('message', (raw) => pongs.push(JSON.parse(raw.toString()).type));
  for (let i = 0; i < 5; i += 1) normal.send(JSON.stringify({ type: 'ping' }));
  await new Promise((resolve) => setTimeout(resolve, 200));
  assert.strictEqual(pongs.filter((type) => type === 'pong').length, 5);

  const flood = await open();
  const closed = new Promise((resolve) => flood.once('close', (code) => resolve(code)));
  for (let i = 0; i < 100; i += 1) flood.send(JSON.stringify({ type: 'ping' }));
  assert.strictEqual(await closed, 1008);
  normal.close();
});
