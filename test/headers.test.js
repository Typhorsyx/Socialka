'use strict';
const test = require('node:test');
const assert = require('node:assert');
const http = require('node:http');
const express = require('express');
const WebSocket = require('ws');
const { createSecurityHeaders, isOriginAllowed, parseAllowedOrigins, buildCsp } = require('../security');

test('isOriginAllowed: тот же хост, чужой хост, без Origin, мусор', () => {
  assert.equal(isOriginAllowed('https://socialka.onrender.com', 'socialka.onrender.com'), true);
  assert.equal(isOriginAllowed('http://localhost:3000', 'localhost:3000'), true);
  assert.equal(isOriginAllowed('https://evil.example', 'socialka.onrender.com'), false);
  assert.equal(isOriginAllowed('https://socialka.onrender.com.evil.example', 'socialka.onrender.com'), false);
  assert.equal(isOriginAllowed(undefined, 'socialka.onrender.com'), true);
  assert.equal(isOriginAllowed('null', 'socialka.onrender.com'), false);
  assert.equal(isOriginAllowed('file://x', 'socialka.onrender.com'), false);
  assert.equal(isOriginAllowed('https://app.example.com', 'socialka.onrender.com', parseAllowedOrigins('https://App.example.com, ')), true);
});

test('CSP: режим по умолчанию report-only, enforce по переменной; остальные заголовки на месте', async () => {
  for (const [mode, name] of [[undefined, 'content-security-policy-report-only'], ['enforce', 'content-security-policy']]) {
    const app = express();
    app.use(createSecurityHeaders({ CSP_MODE: mode }));
    app.get('/', (_req, res) => res.send('ok'));
    const server = await new Promise((resolve) => { const s = app.listen(0, '127.0.0.1', () => resolve(s)); });
    const headers = await new Promise((resolve) => http.get({ port: server.address().port, host: '127.0.0.1', headers: { 'x-forwarded-proto': 'https' } }, (res) => { res.resume(); resolve(res.headers); }));
    server.close();
    assert.equal(headers[name], buildCsp());
    assert.equal(mode ? headers['content-security-policy-report-only'] : headers['content-security-policy'], undefined);
    assert.equal(headers['x-content-type-options'], 'nosniff');
    assert.equal(headers['x-frame-options'], 'DENY');
    assert.match(headers['strict-transport-security'], /max-age=/);
    assert.match(headers['permissions-policy'], /microphone=\(self\)/);
    assert.match(headers['permissions-policy'], /camera=\(self\)/);
  }
});

test('WebSocket с чужим Origin получает 403, со своим подключается', async () => {
  const { spawn } = require('node:child_process');
  const port = 3900 + Math.floor(Math.random() * 90);
  const child = spawn(process.execPath, ['server.js'], { cwd: require('node:path').join(__dirname, '..'), env: { ...process.env, PORT: String(port) } });
  try {
    await new Promise((resolve, reject) => { child.stdout.on('data', (d) => String(d).includes('listening') && resolve()); child.on('error', reject); setTimeout(() => reject(new Error('server did not start')), 8000); });
    const attempt = (origin) => new Promise((resolve) => {
      const ws = new WebSocket(`ws://127.0.0.1:${port}`, { headers: origin ? { Origin: origin } : {} });
      ws.on('open', () => { ws.close(); resolve('open'); });
      ws.on('unexpected-response', (_req, res) => resolve(res.statusCode));
      ws.on('error', () => {});
    });
    assert.equal(await attempt('https://evil.example'), 403);
    assert.equal(await attempt(`http://127.0.0.1:${port}`), 'open');
    assert.equal(await attempt(null), 'open');
  } finally { child.kill(); }
});
