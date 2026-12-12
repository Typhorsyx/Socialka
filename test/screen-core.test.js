'use strict';
// Запуск: node --test test/screen-core.test.js (чистая логика показа экрана: битрейт, кодеки, SDP)
const test = require('node:test');
const assert = require('node:assert');
const core = require('../public/screen-core.js');

test('encoding plan splits the budget between viewers', () => {
  assert.strictEqual(core.planScreenEncoding({ mode: 'detail', watchers: 0, sourceHeight: 1080 }), null);
  const one = core.planScreenEncoding({ mode: 'detail', watchers: 1, sourceHeight: 1440 });
  assert.strictEqual(one.maxBitrate, 3500000);
  assert.strictEqual(one.scaleDown, 1);
  const seven = core.planScreenEncoding({ mode: 'detail', watchers: 7, sourceHeight: 1440 });
  assert.ok(seven.maxBitrate < 900000 && seven.maxBitrate >= 500000);
  assert.ok(seven.scaleDown > 1);
  // smoothness keeps 60 fps for a single viewer and drops it as viewers are added
  assert.strictEqual(core.planScreenEncoding({ mode: 'motion', watchers: 1, sourceHeight: 1080 }).maxFramerate, 60);
  assert.strictEqual(core.planScreenEncoding({ mode: 'motion', watchers: 3, sourceHeight: 1080 }).maxFramerate, 30);
  // never upscale a small window, unknown mode falls back to clarity
  assert.strictEqual(core.planScreenEncoding({ mode: 'nope', watchers: 1, sourceHeight: 500 }).scaleDown, 1);
  // total upload never exceeds the profile budget
  for (const mode of ['detail', 'motion']) {
    for (let n = 1; n <= 7; n += 1) {
      const plan = core.planScreenEncoding({ mode, watchers: n, sourceHeight: 1080 });
      const budget = core.SCREEN_PROFILES[mode].totalKbps * 1000;
      const floor = core.SCREEN_PROFILES[mode].minKbps * 1000 * n;
      assert.ok(plan.maxBitrate * n <= Math.max(budget, floor) + n);
    }
  }
});

test('codec order prefers VP9, drops heavy and redundant codecs', () => {
  const codecs = ['video/H264', 'video/AV1', 'video/rtx', 'video/VP8', 'video/red', 'video/VP9', 'video/ulpfec'].map((mimeType) => ({ mimeType }));
  assert.deepStrictEqual(core.orderVideoCodecs(codecs).map((c) => c.mimeType), ['video/VP9', 'video/VP8', 'video/H264', 'video/rtx']);
  const onlyRtx = [{ mimeType: 'video/rtx' }];
  assert.strictEqual(core.orderVideoCodecs(onlyRtx), onlyRtx);
  assert.deepStrictEqual(core.orderVideoCodecs(null), []);
});

test('video SDP section gets a start bitrate once', () => {
  const lines = ['m=video 9 UDP/TLS/RTP/SAVPF 96 97 98', 'a=rtpmap:96 VP8/90000', 'a=rtpmap:97 rtx/90000', 'a=fmtp:97 apt=96', 'a=rtpmap:98 VP9/90000', 'a=fmtp:98 profile-id=0'];
  const out = core.mungeVideoSection(lines, { startKbps: 1000 });
  assert.ok(out.includes('a=fmtp:96 x-google-start-bitrate=1000'));
  assert.ok(out.includes('a=fmtp:98 profile-id=0;x-google-start-bitrate=1000'));
  assert.ok(out.includes('a=fmtp:97 apt=96'));
  assert.deepStrictEqual(core.mungeVideoSection(out), out);
  assert.strictEqual(lines.length, 6, 'input is not modified');
});

test('bitrate formatting', () => {
  assert.strictEqual(core.formatScreenBitrate(0), '—');
  assert.strictEqual(core.formatScreenBitrate(850000), '850 kbps');
  assert.strictEqual(core.formatScreenBitrate(2400000), '2.4 Mbps');
});
