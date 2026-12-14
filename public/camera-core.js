// Camera: pure helpers (no DOM, no WebRTC objects), so they can be unit-tested in Node
// (test/camera-core.test.js) and are also loaded as a classic script in the browser before camera.js.
'use strict';

// A face needs far less than a shared screen. In a full mesh every viewer gets its own copy of the picture, so one
// total budget is split between the viewers and the picture steps down (size first, then frame rate) as people join.
const CAMERA_PROFILE = {
  contentHint: 'motion',
  capture: { width: 1280, height: 720, fps: 30 },
  totalKbps: 2400,      // everything the camera uploads, split between the viewers
  perPeerMaxKbps: 1200, // one viewer never gets more than this
  minKbps: 120,
  // from the best picture down; the first tier that fits the per-viewer bitrate wins. Heights are the SHORT side of the
  // picture, so a phone held upright (portrait) is treated like a landscape camera.
  tiers: [
    { kbps: 900, height: 720, fps: 30 },
    { kbps: 500, height: 540, fps: 30 },
    { kbps: 250, height: 360, fps: 24 },
    { kbps: 0, height: 240, fps: 15 }
  ]
};

// What to send to each viewer. Returns null when nobody is watching (nothing is sent at all).
function planCameraEncoding({ watchers, sourceWidth, sourceHeight }) {
  const count = Math.floor(Number(watchers));
  if (!(count > 0)) return null;
  const perPeer = Math.min(CAMERA_PROFILE.perPeerMaxKbps, Math.max(CAMERA_PROFILE.minKbps, CAMERA_PROFILE.totalKbps / count));
  const tier = CAMERA_PROFILE.tiers.find((item) => perPeer >= item.kbps) || CAMERA_PROFILE.tiers[CAMERA_PROFILE.tiers.length - 1];
  const width = Number(sourceWidth) > 0 ? Number(sourceWidth) : 0;
  const height = Number(sourceHeight) > 0 ? Number(sourceHeight) : 0;
  const shortSide = width && height ? Math.min(width, height) : (height || width || tier.height);
  // scaleResolutionDownBy must be 1 or more; never upscale a small picture.
  const scaleDown = Math.max(1, Math.round(shortSide / tier.height * 100) / 100);
  return { maxBitrate: Math.round(perPeer * 1000), maxFramerate: tier.fps, scaleDown, tierHeight: tier.height };
}

const CAMERA_FACINGS = ['user', 'environment'];

function cameraNormalizeFacing(value, fallback = 'user') {
  return CAMERA_FACINGS.includes(value) ? value : fallback;
}

function cameraOtherFacing(facing) {
  return cameraNormalizeFacing(facing) === 'user' ? 'environment' : 'user';
}

// Constraints for getUserMedia. A concrete device (desktop list) wins over the front/back choice (phones).
// Front/back is only "ideal": a device with one camera still opens, and cameraActualFacing() tells what we got.
function cameraConstraints({ deviceId = '', facing = '' } = {}) {
  const capture = CAMERA_PROFILE.capture;
  const video = { width: { ideal: capture.width }, height: { ideal: capture.height }, frameRate: { ideal: capture.fps, max: capture.fps } };
  if (deviceId) video.deviceId = { exact: deviceId };
  else if (CAMERA_FACINGS.includes(facing)) video.facingMode = { ideal: facing };
  return { audio: false, video };
}

// The browser may report which way the camera looks; when it does not (most desktops), trust the request.
function cameraActualFacing(settings, requested) {
  const reported = settings && typeof settings.facingMode === 'string' ? settings.facingMode : '';
  if (CAMERA_FACINGS.includes(reported)) return reported;
  return cameraNormalizeFacing(requested);
}

// Only a camera that looks at the person is mirrored (like a mirror); the back camera never is. This is only how
// the person sees their own picture: everybody else always gets the picture the right way round.
function cameraShouldMirror({ facing, mirror }) {
  return mirror !== false && cameraNormalizeFacing(facing) !== 'environment';
}

// Which i18n key explains why the camera did not start.
function cameraErrorKey(error) {
  switch (error && error.name) {
    case 'NotAllowedError':
    case 'PermissionDeniedError':
    case 'SecurityError':
      return 'Camera access is blocked. Allow the camera for Socialka in the browser or system settings.';
    case 'NotFoundError':
    case 'DevicesNotFoundError':
      return 'No camera was found on this device.';
    case 'NotReadableError':
    case 'TrackStartError':
    case 'AbortError':
      return 'The camera is busy or cannot be started. Close other apps that use it and try again.';
    case 'OverconstrainedError':
    case 'ConstraintNotSatisfiedError':
      return 'This camera is not available. Pick another one.';
    default:
      return 'Could not start the camera.';
  }
}

// Video inputs for the picker, with a readable name even when the browser hides labels (before permission).
function cameraListDevices(devices) {
  if (!Array.isArray(devices)) return [];
  return devices
    .filter((device) => device && device.kind === 'videoinput' && device.deviceId)
    .map((device, index) => ({ deviceId: device.deviceId, label: String(device.label || '').trim(), index }));
}

if (typeof module !== 'undefined' && module.exports) {
  module.exports = { CAMERA_PROFILE, CAMERA_FACINGS, planCameraEncoding, cameraNormalizeFacing, cameraOtherFacing, cameraConstraints, cameraActualFacing, cameraShouldMirror, cameraErrorKey, cameraListDevices };
}
