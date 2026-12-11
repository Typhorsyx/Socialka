'use strict';
const test = require('node:test');
const assert = require('node:assert');
const { getClientIp } = require('../clientip');

const req = (headers, remoteAddress = '127.0.0.1') => ({ headers, socket: { remoteAddress } });

test('client IP cannot be spoofed through the left side of X-Forwarded-For', () => {
  assert.strictEqual(getClientIp(req({ 'x-forwarded-for': '1.2.3.4, 9.9.9.9' })), '9.9.9.9');
  assert.strictEqual(getClientIp(req({ 'x-forwarded-for': '9.9.9.9' })), '9.9.9.9');
});

test('Cloudflare header wins, with a fallback to the socket address', () => {
  assert.strictEqual(getClientIp(req({ 'cf-connecting-ip': '5.5.5.5', 'x-forwarded-for': '1.2.3.4, 9.9.9.9' })), '5.5.5.5');
  assert.strictEqual(getClientIp(req({})), '127.0.0.1');
  assert.strictEqual(getClientIp({ headers: {}, socket: {} }), 'unknown');
});

test('more trusted hops move the pick to the left', () => {
  assert.strictEqual(getClientIp(req({ 'x-forwarded-for': '1.2.3.4, 7.7.7.7, 9.9.9.9' }), 2), '7.7.7.7');
  assert.strictEqual(getClientIp(req({ 'x-forwarded-for': '9.9.9.9' }), 3), '9.9.9.9');
});
