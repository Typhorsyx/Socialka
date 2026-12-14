'use strict';
// Запуск: node --test test/camera-core.test.js (чистая логика камеры: битрейт на зрителей, ограничения, зеркало, ошибки)
const test = require('node:test');
const assert = require('node:assert');
const core = require('../public/camera-core.js');

test('encoding plan: nobody watches means nothing is sent', () => {
  assert.strictEqual(core.planCameraEncoding({ watchers: 0, sourceWidth: 1280, sourceHeight: 720 }), null);
  assert.strictEqual(core.planCameraEncoding({ watchers: -2 }), null);
});

test('encoding plan: the budget is split and the picture steps down as viewers are added', () => {
  const one = core.planCameraEncoding({ watchers: 1, sourceWidth: 1280, sourceHeight: 720 });
  assert.strictEqual(one.maxBitrate, 1200000);
  assert.strictEqual(one.maxFramerate, 30);
  assert.strictEqual(one.scaleDown, 1);
  const four = core.planCameraEncoding({ watchers: 4, sourceWidth: 1280, sourceHeight: 720 });
  assert.strictEqual(four.tierHeight, 540);
  assert.ok(four.scaleDown > 1);
  const seven = core.planCameraEncoding({ watchers: 7, sourceWidth: 1280, sourceHeight: 720 });
  assert.ok(seven.maxFramerate <= 24 && seven.tierHeight <= 360);
  // total upload never exceeds the budget (unless the per-viewer floor needs more)
  for (let n = 1; n <= 12; n += 1) {
    const plan = core.planCameraEncoding({ watchers: n, sourceWidth: 1280, sourceHeight: 720 });
    assert.ok(plan.maxBitrate * n <= Math.max(core.CAMERA_PROFILE.totalKbps, core.CAMERA_PROFILE.minKbps * n) * 1000 + n);
    assert.ok(plan.scaleDown >= 1);
  }
});

test('encoding plan: portrait phones use the short side, small pictures are never upscaled', () => {
  const portrait = core.planCameraEncoding({ watchers: 1, sourceWidth: 720, sourceHeight: 1280 });
  assert.strictEqual(portrait.scaleDown, 1);
  const small = core.planCameraEncoding({ watchers: 1, sourceWidth: 320, sourceHeight: 240 });
  assert.strictEqual(small.scaleDown, 1);
  const unknown = core.planCameraEncoding({ watchers: 1 });
  assert.strictEqual(unknown.scaleDown, 1);
});

test('constraints: a chosen device wins over front/back; front/back is only a preference', () => {
  const byDevice = core.cameraConstraints({ deviceId: 'abc', facing: 'environment' });
  assert.deepStrictEqual(byDevice.video.deviceId, { exact: 'abc' });
  assert.strictEqual(byDevice.video.facingMode, undefined);
  const back = core.cameraConstraints({ facing: 'environment' });
  assert.deepStrictEqual(back.video.facingMode, { ideal: 'environment' });
  assert.strictEqual(back.video.deviceId, undefined);
  assert.strictEqual(back.audio, false);
  assert.strictEqual(core.cameraConstraints({}).video.facingMode, undefined);
  assert.strictEqual(core.cameraConstraints({ facing: 'sideways' }).video.facingMode, undefined);
});

test('facing helpers', () => {
  assert.strictEqual(core.cameraNormalizeFacing('environment'), 'environment');
  assert.strictEqual(core.cameraNormalizeFacing('x'), 'user');
  assert.strictEqual(core.cameraOtherFacing('user'), 'environment');
  assert.strictEqual(core.cameraOtherFacing('environment'), 'user');
  assert.strictEqual(core.cameraActualFacing({ facingMode: 'environment' }, 'user'), 'environment');
  assert.strictEqual(core.cameraActualFacing({}, 'environment'), 'environment');
  assert.strictEqual(core.cameraActualFacing(undefined, undefined), 'user');
});

test('mirror: only the camera that looks at the person, and only when the person wants it', () => {
  assert.strictEqual(core.cameraShouldMirror({ facing: 'user', mirror: true }), true);
  assert.strictEqual(core.cameraShouldMirror({ facing: 'user', mirror: false }), false);
  assert.strictEqual(core.cameraShouldMirror({ facing: 'environment', mirror: true }), false);
  assert.strictEqual(core.cameraShouldMirror({ facing: 'user' }), true);
});

test('errors map to a readable message, anything unknown gets the generic one', () => {
  const generic = core.cameraErrorKey(new Error('boom'));
  for (const name of ['NotAllowedError', 'NotFoundError', 'NotReadableError', 'OverconstrainedError']) {
    const key = core.cameraErrorKey({ name });
    assert.notStrictEqual(key, generic, name);
  }
  assert.strictEqual(core.cameraErrorKey(null), generic);
  assert.strictEqual(core.cameraErrorKey({ name: 'PermissionDeniedError' }), core.cameraErrorKey({ name: 'NotAllowedError' }));
});

test('device list keeps only video inputs', () => {
  const devices = [
    { kind: 'audioinput', deviceId: 'm', label: 'Mic' },
    { kind: 'videoinput', deviceId: 'a', label: ' HD Webcam ' },
    { kind: 'videoinput', deviceId: '', label: 'hidden' },
    { kind: 'videoinput', deviceId: 'b', label: '' }
  ];
  assert.deepStrictEqual(core.cameraListDevices(devices).map((d) => [d.deviceId, d.label]), [['a', 'HD Webcam'], ['b', '']]);
  assert.deepStrictEqual(core.cameraListDevices(undefined), []);
});
