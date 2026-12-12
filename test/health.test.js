'use strict';
// /health нужен экрану ожидания клиентов и внешнему «будильнику» Render (UptimeRobot, cron-job.org).
// Запуск: node --test test/health.test.js
const test = require('node:test');
const assert = require('node:assert');
const http = require('node:http');
const path = require('node:path');
const { spawn } = require('node:child_process');

test('/health: GET и HEAD отвечают 200, тело «ok», без кэша', async () => {
  const port = 3700 + Math.floor(Math.random() * 90);
  const child = spawn(process.execPath, ['server.js'], { cwd: path.join(__dirname, '..'), env: { ...process.env, PORT: String(port) } });
  try {
    await new Promise((resolve, reject) => { child.stdout.on('data', (d) => String(d).includes('listening') && resolve()); child.on('error', reject); setTimeout(() => reject(new Error('server did not start')), 8000); });
    const request = (method) => new Promise((resolve, reject) => {
      const req = http.request({ host: '127.0.0.1', port, path: '/health', method }, (res) => {
        let body = '';
        res.on('data', (chunk) => { body += chunk; });
        res.on('end', () => resolve({ status: res.statusCode, cache: res.headers['cache-control'], body }));
      });
      req.on('error', reject);
      req.end();
    });
    const get = await request('GET');
    assert.deepEqual([get.status, get.body, get.cache], [200, 'ok', 'no-store']);
    const head = await request('HEAD');
    assert.deepEqual([head.status, head.body, head.cache], [200, '', 'no-store']);
  } finally { child.kill(); }
});
