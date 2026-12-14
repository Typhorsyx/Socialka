// Camera: every participant can show their camera to the room.
//
// Safety first: pressing the camera button never turns the camera on for the room. It opens a "get ready" sheet with a
// private preview (nobody sees it), a front/back or device choice and a mirror switch. Only the explicit button
// "Show me to everyone" starts the real thing. Turning the camera off is always one tap.
//
// How it fits the full mesh (same idea as screen sharing, see screen.js): each peer connection has, from its very first
// offer, one more VIDEO transceiver for the camera (see ensureMusicTransceiver in app.js). It is sendrecv and carries
// no track until somebody turns a camera on, so starting, stopping and flipping the camera is replaceTrack() on every
// connection: no renegotiation, no glare, and several people can have their camera on at the same time. The server only
// keeps the list "who has a camera on" (message `cameras`) and relays a viewer's "do not send me the picture" (`camera-watch`).
// The camera has no sound of its own: the voice goes through the microphone channel as always.
//
// This is a classic script loaded after app.js and shares its globals (peerConnections, peerParts, participants,
// localPeerId, roomCode, send, logPc, t, tn, showRoomToast, ...). The pure parts live in camera-core.js.
'use strict';

const CAMERA_FACING_KEY = 'socialka-camera-facing';
const CAMERA_DEVICE_KEY = 'socialka-camera-device';
const CAMERA_MIRROR_KEY = 'socialka-camera-mirror';

function cameraById(id) { return document.getElementById(id); }

const cameraButton = cameraById('camera-button');
const cameraStage = cameraById('camera-stage');
const cameraTilesEl = cameraById('camera-tiles');
const cameraSetupOverlay = cameraById('camera-setup');
const cameraPreview = cameraById('camera-preview');
const cameraPreviewFrame = cameraById('camera-preview-frame');
const cameraPreviewOverlay = cameraById('camera-preview-overlay');
const cameraPreviewText = cameraById('camera-preview-text');
const cameraPreviewSpinner = cameraById('camera-preview-spinner');
const cameraFacingRow = cameraById('camera-facing-row');
const cameraFacingButtons = Array.from(document.querySelectorAll('[data-camera-facing]'));
const cameraDeviceRow = cameraById('camera-device-row');
const cameraDeviceSelect = cameraById('camera-device');
const cameraMirrorBox = cameraById('camera-mirror');
const cameraSetupStatus = cameraById('camera-setup-status');
const cameraSetupStart = cameraById('camera-setup-start');
const cameraSetupCancel = cameraById('camera-setup-cancel');
const cameraSetupClose = cameraById('camera-setup-close');

function cameraReadPrefs() {
  const prefs = { facing: 'user', deviceId: '', mirror: true };
  try {
    prefs.facing = cameraNormalizeFacing(localStorage.getItem(CAMERA_FACING_KEY));
    prefs.deviceId = localStorage.getItem(CAMERA_DEVICE_KEY) || '';
    prefs.mirror = localStorage.getItem(CAMERA_MIRROR_KEY) !== 'false';
  } catch { /* Storage is optional. */ }
  return prefs;
}

function cameraPersist(key, value) {
  try { localStorage.setItem(key, String(value)); } catch { /* Storage is optional. */ }
}

const cameraPrefs = cameraReadPrefs();
let cameraLocal = null;        // what this device shows: { stream, track, facing, deviceId, startedAt, confirmed, viewers, tile }
let cameraBusy = false;        // the camera is being started or switched
let cameraMax = 6;             // how many cameras may be on at once (the server's limit)
let cameraList = [];           // the server's list: { peerId, startedAt }
let cameraApplyRunning = false;
let cameraApplyAgain = false;
let cameraBackgroundStopped = false;
let cameraDevices = [];        // video inputs known to the browser (labels appear after the first permission)
const cameraWatchers = new Map();   // owner side: viewer peerId -> false when that viewer does not want the picture
const cameraUnwatched = new Set();  // viewer side: owners whose picture I switched off
const cameraRemote = new Map();     // viewer side: owner peerId -> tile state
const cameraTracks = new Map();     // peerId -> receiver track of that peer's camera transceiver
const cameraSetup = { open: false, stream: null, token: 0, facing: cameraPrefs.facing, deviceId: cameraPrefs.deviceId, notice: '' };

// ---------- small helpers ----------

function cameraSupported() {
  return Boolean(navigator.mediaDevices && navigator.mediaDevices.getUserMedia) && typeof RTCRtpSender !== 'undefined';
}

// Phones and tablets: choose between the front and the back camera. Computers: pick a device from a list.
function cameraLooksMobile() {
  if (typeof isNativeApp === 'function' && isNativeApp()) return true;
  const ua = navigator.userAgent || '';
  return /Android|iPhone|iPad|iPod/i.test(ua) || (/Macintosh/i.test(ua) && navigator.maxTouchPoints > 1);
}

function cameraIsOn(peerId) {
  if (!peerId) return false;
  if (peerId === localPeerId && cameraLocal) return true;
  return cameraList.some((entry) => entry.peerId === peerId);
}

function cameraPeerName(peerId) {
  return participants.get(peerId)?.name || t('Guest');
}

function cameraTag(peerId) { return String(peerId).slice(0, 12); }

function cameraElement(tag, className, text) {
  const element = document.createElement(tag);
  if (className) element.className = className;
  if (text !== undefined) element.textContent = text;
  return element;
}

const CAMERA_ICONS = {
  camera: '<path d="M4 8h2.5l1.4-2h8.2l1.4 2H20a1.5 1.5 0 0 1 1.5 1.5v8A1.5 1.5 0 0 1 20 19H4a1.5 1.5 0 0 1-1.5-1.5v-8A1.5 1.5 0 0 1 4 8Z"/><circle cx="12" cy="13.2" r="3.4"/>',
  cameraOff: '<path d="M4 8h2.5l1.4-2h8.2l1.4 2H20a1.5 1.5 0 0 1 1.5 1.5v8A1.5 1.5 0 0 1 20 19H4a1.5 1.5 0 0 1-1.5-1.5v-8A1.5 1.5 0 0 1 4 8Z"/><circle cx="12" cy="13.2" r="3.4"/><path d="M3 3l18 18"/>',
  flip: '<path d="M3.5 10.5V8A2 2 0 0 1 5.5 6H9M20.5 13.5V16a2 2 0 0 1-2 2H15M9 6 7 4M9 6 7 8M15 18l2-2M15 18l2 2"/><circle cx="12" cy="12" r="2.6"/>',
  expand: '<path d="M15 3h6v6M9 21H3v-6M21 3l-7 7M3 21l7-7"/>',
  collapse: '<path d="M21 3l-7 7M3 21l7-7M14 4v6h6M10 20v-6H4"/>',
  eye: '<path d="M2.5 12S6 5 12 5s9.5 7 9.5 7-3.5 7-9.5 7S2.5 12 2.5 12z"/><circle cx="12" cy="12" r="3"/>',
  eyeOff: '<path d="M3 3l18 18M10.6 5.1A10.9 10.9 0 0 1 12 5c6 0 9.5 7 9.5 7a17 17 0 0 1-3.2 4.1M6.6 6.6C3.9 8.3 2.5 12 2.5 12S6 19 12 19c1.6 0 3-.4 4.3-1M9.9 9.9a3 3 0 0 0 4.2 4.2"/>'
};

function cameraIcon(name, size = 20) {
  const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
  svg.setAttribute('viewBox', '0 0 24 24');
  svg.setAttribute('width', String(size));
  svg.setAttribute('height', String(size));
  svg.setAttribute('fill', 'none');
  svg.setAttribute('stroke', 'currentColor');
  svg.setAttribute('stroke-width', '1.8');
  svg.setAttribute('stroke-linecap', 'round');
  svg.setAttribute('stroke-linejoin', 'round');
  svg.setAttribute('aria-hidden', 'true');
  svg.innerHTML = CAMERA_ICONS[name] || ''; // constant markup from this file, never user input
  return svg;
}

function cameraTool(iconName, onClick) {
  const button = cameraElement('button', 'camera-tool');
  button.type = 'button';
  button.append(cameraIcon(iconName));
  button.dataset.icon = iconName;
  button.addEventListener('click', (event) => { event.stopPropagation(); onClick(event); });
  return button;
}

function cameraSetTool(button, iconName, label) {
  if (button.dataset.icon !== iconName) {
    button.replaceChildren(cameraIcon(iconName));
    button.dataset.icon = iconName;
  }
  button.setAttribute('aria-label', label);
  button.title = label;
}

function cameraStopStream(stream) {
  if (!stream) return;
  for (const track of stream.getTracks()) {
    track.onended = null;
    track.stop();
  }
}

// Opens the camera. A device that has disappeared (unplugged, or a saved id from another computer) falls back to the
// default camera instead of failing.
async function cameraOpenStream({ deviceId = '', facing = '' } = {}) {
  const request = (options) => navigator.mediaDevices.getUserMedia(cameraConstraints(options));
  let stream;
  try {
    stream = await request({ deviceId, facing });
  } catch (error) {
    if (!deviceId || !['NotFoundError', 'DevicesNotFoundError', 'OverconstrainedError', 'ConstraintNotSatisfiedError'].includes(error?.name)) throw error;
    stream = await request({ facing });
  }
  const track = stream.getVideoTracks()[0];
  if (!track) {
    cameraStopStream(stream);
    throw new Error('No video track was captured.');
  }
  try { track.contentHint = CAMERA_PROFILE.contentHint; } catch { /* contentHint is optional. */ }
  return stream;
}

function cameraTrackInfo(track, requestedFacing) {
  let settings = {};
  try { settings = track.getSettings(); } catch { /* Settings are optional. */ }
  return { settings, deviceId: settings.deviceId || '', facing: cameraActualFacing(settings, requestedFacing) };
}

async function cameraRefreshDevices() {
  try {
    cameraDevices = cameraListDevices(await navigator.mediaDevices.enumerateDevices());
  } catch { cameraDevices = []; }
}

// Can the person switch to another camera while it is on?
function cameraCanSwitch() {
  if (cameraLooksMobile()) return cameraDevices.length !== 1;
  return cameraDevices.length > 1;
}

// ---------- the "get ready" sheet ----------

function cameraSetPreviewState(state, message = '') {
  const showOverlay = state !== 'ready';
  cameraPreviewOverlay.hidden = !showOverlay;
  cameraPreviewSpinner.hidden = state !== 'loading';
  cameraPreviewOverlay.classList.toggle('is-error', state === 'error');
  cameraPreviewText.textContent = state === 'loading' ? t('Starting the camera…') : message;
  cameraSetupStart.disabled = state !== 'ready' || cameraBusy;
}

function cameraSyncSetupUi() {
  const mobile = cameraLooksMobile();
  cameraFacingRow.hidden = !mobile;
  for (const button of cameraFacingButtons) {
    const selected = button.dataset.cameraFacing === cameraSetup.facing;
    button.classList.toggle('selected', selected);
    button.setAttribute('aria-checked', String(selected));
  }
  const showDevices = !mobile && cameraDevices.length > 1;
  cameraDeviceRow.hidden = !showDevices;
  if (showDevices) {
    const current = cameraSetup.stream ? cameraTrackInfo(cameraSetup.stream.getVideoTracks()[0], cameraSetup.facing).deviceId : cameraSetup.deviceId;
    cameraDeviceSelect.replaceChildren();
    cameraDevices.forEach((device, index) => {
      const option = cameraElement('option', '', device.label || t('Camera {n}', { n: index + 1 }));
      option.value = device.deviceId;
      cameraDeviceSelect.append(option);
    });
    if (cameraDevices.some((device) => device.deviceId === current)) cameraDeviceSelect.value = current;
  }
  cameraMirrorBox.checked = cameraPrefs.mirror;
  cameraApplyMirror(cameraPreviewFrame, cameraShouldMirror({ facing: cameraSetup.facing, mirror: cameraPrefs.mirror }));
  cameraSetupStatus.textContent = cameraSetup.notice;
}

function cameraApplyMirror(element, mirrored) {
  element.classList.toggle('is-mirrored', mirrored);
}

// Resolves when the video has its first frame (or after the timeout, so a stubborn camera never blocks the sheet).
function cameraWaitForFrame(video, timeoutMs) {
  return new Promise((resolve) => {
    if (video.videoWidth > 0 && video.readyState >= 2) { resolve(); return; }
    const done = () => { clearTimeout(timer); video.removeEventListener('loadeddata', done); video.removeEventListener('playing', done); resolve(); };
    const timer = setTimeout(done, timeoutMs);
    video.addEventListener('loadeddata', done);
    video.addEventListener('playing', done);
  });
}

function cameraStopPreview() {
  cameraStopStream(cameraSetup.stream);
  cameraSetup.stream = null;
  cameraPreview.srcObject = null;
}

async function cameraStartPreview() {
  const token = ++cameraSetup.token;
  cameraStopPreview(); // a phone cannot open two cameras at once: release the old one first
  cameraSetPreviewState('loading');
  const asked = cameraSetup.facing;
  try {
    const stream = await cameraOpenStream({ deviceId: cameraSetup.deviceId, facing: cameraSetup.facing });
    if (token !== cameraSetup.token || !cameraSetup.open) { cameraStopStream(stream); return; }
    const track = stream.getVideoTracks()[0];
    const info = cameraTrackInfo(track, cameraSetup.facing);
    cameraSetup.stream = stream;
    cameraSetup.facing = info.facing;
    if (cameraSetup.deviceId && info.deviceId && info.deviceId !== cameraSetup.deviceId) cameraSetup.deviceId = ''; // fell back to the default camera
    cameraSetup.notice = !cameraSetup.deviceId && info.settings.facingMode && info.facing !== asked ? t(asked === 'environment' ? 'This device has no back camera.' : 'This device has no front camera.') : '';
    track.onended = () => {
      if (cameraSetup.stream !== stream) return;
      cameraStopPreview();
      cameraSetPreviewState('error', t('The camera stopped working.'));
    };
    cameraPreview.srcObject = stream;
    void cameraPreview.play().catch(() => {});
    await cameraRefreshDevices();
    await cameraWaitForFrame(cameraPreview, 4000); // "ready" means the person really sees themselves, not a black box
    if (token !== cameraSetup.token || !cameraSetup.open) return;
    cameraSetPreviewState('ready');
    cameraSyncSetupUi();
  } catch (error) {
    if (token !== cameraSetup.token || !cameraSetup.open) return;
    logPc(`camera preview failed error=${error?.name || ''} ${error?.message || ''}`);
    cameraSetup.notice = '';
    cameraSetPreviewState('error', t(cameraErrorKey(error)));
    await cameraRefreshDevices();
    cameraSyncSetupUi();
  }
}

function cameraOpenSetup() {
  if (cameraLocal || cameraSetup.open || cameraBusy || !roomCode || !localPeerId) return;
  if (cameraList.length >= cameraMax) { showRoomToast(t('Only {max} cameras can be on at the same time.', { max: cameraMax })); return; }
  cameraSetup.open = true;
  cameraSetup.facing = cameraPrefs.facing;
  cameraSetup.deviceId = cameraPrefs.deviceId;
  cameraSetup.notice = '';
  cameraSetupOverlay.hidden = false;
  cameraSetPreviewState('loading');
  cameraSyncSetupUi();
  // The safe choice has the focus: a stray Enter or Space cancels instead of going live.
  cameraSetupCancel.focus();
  void cameraStartPreview();
}

function cameraCloseSetup() {
  if (!cameraSetup.open) return;
  cameraSetup.open = false;
  cameraSetup.token += 1;
  cameraStopPreview();
  cameraSetupOverlay.hidden = true;
  // Кнопка камеры лежит в закрытом меню «Ещё»: тогда фокус возвращаем на «Ещё».
  (cameraButton && cameraButton.offsetParent ? cameraButton : document.querySelector('#more-button'))?.focus({ preventScroll: true });
}

function cameraChooseFacing(facing) {
  const next = cameraNormalizeFacing(facing);
  if (!cameraSetup.open || (next === cameraSetup.facing && cameraSetup.stream)) return;
  cameraSetup.facing = next;
  cameraSetup.deviceId = ''; // the front/back choice replaces a concrete device
  cameraSetup.notice = '';
  cameraSyncSetupUi();
  void cameraStartPreview();
}

function cameraChooseDevice(deviceId) {
  if (!cameraSetup.open || !deviceId) return;
  cameraSetup.deviceId = deviceId;
  cameraSetup.facing = 'user';
  cameraSetup.notice = '';
  void cameraStartPreview();
}

// The only way to go live: the button "Show me to everyone" in the sheet.
function cameraConfirmStart() {
  const stream = cameraSetup.stream;
  const track = stream?.getVideoTracks()[0];
  if (!cameraSetup.open || !track || track.readyState !== 'live') return;
  if (cameraLocal || !roomCode || !localPeerId) { cameraCloseSetup(); return; }
  const info = cameraTrackInfo(track, cameraSetup.facing);
  cameraLocal = { stream, track, facing: info.facing, deviceId: info.deviceId || cameraSetup.deviceId, startedAt: Date.now(), confirmed: false, viewers: 0, tile: null };
  cameraWatchers.clear();
  cameraSetup.stream = null; // the sheet gives the stream away: it is not stopped when the sheet closes
  cameraPrefs.facing = info.facing;
  cameraPrefs.deviceId = cameraLooksMobile() ? '' : cameraLocal.deviceId;
  cameraPersist(CAMERA_FACING_KEY, cameraPrefs.facing);
  cameraPersist(CAMERA_DEVICE_KEY, cameraPrefs.deviceId);
  cameraWatchTrack(cameraLocal);
  cameraCloseSetup();
  send({ type: 'camera-start' });
  logPc(`camera on facing=${cameraLocal.facing} label=${JSON.stringify(track.label || '')}`);
  renderParticipants();
  cameraRender();
}

// ---------- the owner's side ----------

function cameraWatchTrack(local) {
  local.track.onended = () => cameraOnTrackEnded(local.track);
}

function cameraOnTrackEnded(track) {
  if (!cameraLocal || cameraLocal.track !== track || cameraBusy) return;
  logPc('camera track ended by the system');
  cameraStop();
  showRoomToast(t('The camera stopped working.'));
}

function cameraStop({ notify = true } = {}) {
  const local = cameraLocal;
  if (!local) return;
  cameraLocal = null;
  cameraWatchers.clear();
  for (const connection of peerConnections.values()) {
    peerParts.get(connection)?.camera?.sender.replaceTrack(null).catch(() => {});
  }
  cameraStopStream(local.stream);
  if (local.tile) { local.tile.video.srcObject = null; local.tile.tile.remove(); }
  if (!cameraTilesEl.querySelector('.camera-tile.is-expanded')) document.body.classList.remove('camera-expanded');
  if (notify) send({ type: 'camera-stop' });
  logPc('camera off');
  renderParticipants();
  cameraRender();
}

// Front <-> back on a phone, next device on a computer. The new camera replaces the old one on every connection.
async function cameraSwitch({ facing = '', deviceId = '' } = {}) {
  const local = cameraLocal;
  if (!local || cameraBusy) return;
  cameraBusy = true;
  cameraRender();
  const previous = { facing: local.facing, deviceId: local.deviceId };
  const adopt = async (stream, requestedFacing) => {
    // The person turned the camera off (or left) while the new one was opening: do not leave it running.
    if (cameraLocal !== local) { cameraStopStream(stream); return null; }
    const track = stream.getVideoTracks()[0];
    const info = cameraTrackInfo(track, requestedFacing);
    local.stream = stream;
    local.track = track;
    local.facing = info.facing;
    local.deviceId = info.deviceId || '';
    cameraWatchTrack(local);
    if (local.tile) local.tile.video.srcObject = stream;
    await cameraApplyEncoding();
    return info;
  };
  try {
    // A phone cannot open two cameras at once: the old one is released first and brought back if the new one fails.
    cameraStopStream(local.stream);
    let info;
    try {
      info = await adopt(await cameraOpenStream({ facing, deviceId }), facing);
    } catch (error) {
      logPc(`camera switch failed error=${error?.name || ''} ${error?.message || ''}`);
      try {
        await adopt(await cameraOpenStream(previous), previous.facing);
        showRoomToast(t(cameraErrorKey(error)));
      } catch {
        cameraBusy = false;
        cameraStop();
        showRoomToast(t(cameraErrorKey(error)));
        return;
      }
    }
    if (cameraLocal !== local) return;
    if (info && cameraLooksMobile() && !deviceId && info.settings.facingMode && info.facing !== facing) {
      showRoomToast(t('This device has no other camera.'));
    }
    cameraPrefs.facing = local.facing;
    cameraPersist(CAMERA_FACING_KEY, local.facing);
    if (!cameraLooksMobile()) { cameraPrefs.deviceId = local.deviceId; cameraPersist(CAMERA_DEVICE_KEY, local.deviceId); }
    await cameraRefreshDevices();
  } finally {
    cameraBusy = false;
    cameraRender();
  }
}

function cameraFlip() {
  const local = cameraLocal;
  if (!local || cameraBusy) return;
  if (cameraLooksMobile()) { void cameraSwitch({ facing: cameraOtherFacing(local.facing) }); return; }
  if (cameraDevices.length < 2) return;
  const index = cameraDevices.findIndex((device) => device.deviceId === local.deviceId);
  const next = cameraDevices[(index + 1) % cameraDevices.length];
  void cameraSwitch({ deviceId: next.deviceId, facing: 'user' });
}

// What each viewer gets. Runs one at a time; a request that arrives meanwhile makes it run once more.
function cameraApplyEncoding() {
  if (cameraApplyRunning) { cameraApplyAgain = true; return Promise.resolve(); }
  cameraApplyRunning = true;
  return (async () => {
    do {
      cameraApplyAgain = false;
      try { await cameraApplyEncodingOnce(); }
      catch (error) { logPc(`camera encoding failed error=${error?.message || 'unknown error'}`); }
    } while (cameraApplyAgain);
  })().finally(() => { cameraApplyRunning = false; });
}

async function cameraApplyEncodingOnce() {
  const local = cameraLocal;
  if (!local) return;
  // The picture goes out only after the server has put this camera on the list, so a refused camera never leaks a frame.
  const listed = cameraList.some((entry) => entry.peerId === localPeerId);
  const targets = [];
  for (const [peerId, connection] of peerConnections) {
    const parts = peerParts.get(connection);
    if (parts?.camera) targets.push({ peerId, sender: parts.camera.sender, watching: cameraWatchers.get(peerId) !== false });
  }
  const watchers = listed ? targets.filter((target) => target.watching).length : 0;
  let settings = {};
  try { settings = local.track.getSettings(); } catch { /* Settings are optional. */ }
  const plan = planCameraEncoding({ watchers, sourceWidth: settings.width, sourceHeight: settings.height });
  for (const target of targets) {
    const wanted = listed && target.watching ? local.track : null;
    if (target.sender.track !== wanted) await target.sender.replaceTrack(wanted);
    if (wanted && plan) await cameraSetSenderParameters(target.sender, plan);
  }
  local.viewers = watchers;
  if (plan) logPc(`camera encoding watchers=${watchers} maxKbps=${Math.round(plan.maxBitrate / 1000)} fps=${plan.maxFramerate} scaleDown=${plan.scaleDown}`);
  cameraUpdateLocalTile();
}

async function cameraSetSenderParameters(sender, plan) {
  const apply = async (withPriority) => {
    const parameters = sender.getParameters();
    if (!parameters.encodings?.length) parameters.encodings = [{}];
    for (const encoding of parameters.encodings) {
      encoding.maxBitrate = plan.maxBitrate;
      encoding.maxFramerate = plan.maxFramerate;
      encoding.scaleResolutionDownBy = plan.scaleDown;
      // Voice and music come first when the upload is short.
      if (withPriority) { encoding.priority = 'low'; encoding.networkPriority = 'low'; }
      else { delete encoding.priority; delete encoding.networkPriority; }
    }
    await sender.setParameters(parameters);
  };
  try { await apply(true); }
  catch (error) {
    try { await apply(false); }
    catch (second) { logPc(`camera sender parameters failed error=${second?.message || error?.message || 'unavailable'}`); }
  }
}

// Called by app.js when a peer connection has its transceivers (also for people who join while the camera is on).
function cameraOnTransceiversReady() {
  if (cameraLocal) void cameraApplyEncoding();
}

// A person joined or left: the number of viewers changed, so the bitrate each of them gets changes too.
function cameraOnPeersChanged() {
  if (cameraLocal) void cameraApplyEncoding();
}

// A viewer asks to stop (or resume) getting the picture.
function cameraOnWatch(peerId, watching) {
  if (!cameraLocal || !peerId) return;
  if (watching) cameraWatchers.delete(peerId); else cameraWatchers.set(peerId, false);
  logPc(`camera watch peer=${cameraTag(peerId)} watching=${watching}`);
  void cameraApplyEncoding();
}

// The server refused this camera (too many cameras are on): take it down again.
function cameraOnLimit() {
  if (cameraLocal && !cameraList.some((entry) => entry.peerId === localPeerId)) cameraStop({ notify: false });
  cameraCloseSetup();
  cameraRender();
}

// ---------- the viewer's side ----------

// An incoming track of the camera transceiver.
function cameraHandleRemoteTrack(peerId, event) {
  cameraTracks.set(peerId, event.track);
  logPc(`camera remote track peer=${cameraTag(peerId)}`);
  const remote = cameraRemote.get(peerId);
  if (remote) cameraBindTrack(remote);
}

function cameraBindTrack(remote) {
  const track = cameraTracks.get(remote.peerId);
  const wanted = remote.watching && track && track.readyState === 'live' ? track : null;
  const key = wanted ? wanted.id : '';
  if (key === remote.boundKey) { cameraUpdateTile(remote); return; }
  remote.boundKey = key;
  remote.ready = false;
  remote.video.srcObject = wanted ? new MediaStream([wanted]) : null;
  if (wanted) void remote.video.play().catch(() => {});
  cameraUpdateTile(remote);
}

function cameraBuildTile(local) {
  const tile = cameraElement('figure', local ? 'camera-tile is-local' : 'camera-tile');
  const frame = cameraElement('div', 'camera-frame');
  const video = cameraElement('video', 'camera-video');
  video.autoplay = true;
  video.playsInline = true;
  video.setAttribute('playsinline', '');
  video.muted = true; // the camera has no sound; the voice comes through the microphone channel
  const overlay = cameraElement('div', 'camera-overlay');
  const overlayText = cameraElement('p', 'camera-overlay-text');
  const watchButton = cameraElement('button', 'small-action camera-overlay-action');
  watchButton.type = 'button';
  overlay.append(cameraElement('span', 'camera-spinner'), overlayText, watchButton);
  const bar = cameraElement('figcaption', 'camera-bar');
  const who = cameraElement('div', 'camera-who');
  const dot = cameraElement('span', 'camera-live-dot');
  const name = cameraElement('span', 'camera-name');
  who.append(dot, name);
  const stat = cameraElement('span', 'camera-stat');
  const actions = cameraElement('div', 'camera-actions');
  bar.append(who, stat, actions);
  frame.append(video, overlay, bar);
  tile.append(frame);
  return { tile, frame, video, overlay, overlayText, watchButton, name, stat, actions };
}

function cameraCreateTile(info) {
  const { peerId } = info;
  const remote = { peerId, info, watching: !cameraUnwatched.has(peerId), boundKey: '', ready: false, ...cameraBuildTile(false) };
  remote.tile.dataset.peer = peerId;
  remote.watchButton.addEventListener('click', (event) => { event.stopPropagation(); cameraSetWatching(peerId, true); });
  remote.watchToggle = cameraTool('eyeOff', () => cameraSetWatching(peerId, !remote.watching));
  remote.expandButton = cameraTool('expand', () => cameraToggleExpand(peerId));
  remote.actions.append(remote.watchToggle, remote.expandButton);
  remote.video.addEventListener('loadeddata', () => { remote.ready = true; cameraUpdateTile(remote); });
  remote.video.addEventListener('playing', () => { remote.ready = true; cameraUpdateTile(remote); });
  remote.video.addEventListener('resize', () => { remote.ready = true; cameraUpdateTile(remote); });
  remote.tile.addEventListener('click', () => cameraToggleExpand(peerId));
  cameraRemote.set(peerId, remote);
  cameraTilesEl.append(remote.tile);
  cameraBindTrack(remote);
  return remote;
}

function cameraUpdateTile(remote) {
  const name = cameraPeerName(remote.peerId);
  const expanded = remote.tile.classList.contains('is-expanded');
  remote.name.textContent = name;
  remote.frame.classList.toggle('is-waiting', !remote.watching);
  cameraSetTool(remote.watchToggle, remote.watching ? 'eyeOff' : 'eye', t(remote.watching ? 'Stop watching' : 'Watch'));
  cameraSetTool(remote.expandButton, expanded ? 'collapse' : 'expand', t(expanded ? 'Collapse' : 'Expand'));
  const showOverlay = !remote.watching || !remote.ready;
  remote.overlay.hidden = !showOverlay;
  remote.overlay.classList.toggle('is-paused', !remote.watching);
  remote.overlayText.textContent = remote.watching
    ? t('Connecting to {name}’s camera…', { name })
    : t('You stopped watching {name}’s camera.', { name });
  remote.watchButton.hidden = remote.watching;
  remote.watchButton.textContent = t('Watch');
  remote.tile.setAttribute('aria-label', t('{name}’s camera', { name }));
}

// The tile with my own picture (always the way I see myself in a mirror, if I want it).
function cameraEnsureLocalTile() {
  const local = cameraLocal;
  if (!local) return;
  if (!local.tile) {
    const parts = cameraBuildTile(true);
    parts.overlay.hidden = true;
    parts.watchButton.hidden = true;
    parts.flipButton = cameraTool('flip', () => cameraFlip());
    parts.stopButton = cameraTool('cameraOff', () => cameraStop());
    parts.stopButton.classList.add('is-stop');
    parts.expandButton = cameraTool('expand', () => cameraToggleExpand(localPeerId));
    parts.actions.append(parts.flipButton, parts.expandButton, parts.stopButton);
    parts.tile.dataset.peer = localPeerId || '';
    parts.tile.addEventListener('click', () => cameraToggleExpand(localPeerId));
    parts.video.srcObject = local.stream;
    void parts.video.play().catch(() => {});
    local.tile = parts;
    cameraTilesEl.prepend(parts.tile);
  }
}

function cameraUpdateLocalTile() {
  const local = cameraLocal;
  if (!local || !local.tile) return;
  const parts = local.tile;
  const expanded = parts.tile.classList.contains('is-expanded');
  const switchable = cameraCanSwitch();
  parts.name.textContent = t('You');
  parts.stat.textContent = local.viewers ? tn('viewers', local.viewers) : t('Nobody is watching');
  parts.tile.classList.toggle('is-switching', cameraBusy);
  cameraApplyMirror(parts.frame, cameraShouldMirror({ facing: local.facing, mirror: cameraPrefs.mirror }));
  parts.flipButton.hidden = !switchable;
  parts.flipButton.disabled = cameraBusy;
  cameraSetTool(parts.flipButton, 'flip', t('Switch camera'));
  cameraSetTool(parts.stopButton, 'cameraOff', t('Turn off camera'));
  cameraSetTool(parts.expandButton, expanded ? 'collapse' : 'expand', t(expanded ? 'Collapse' : 'Expand'));
  parts.tile.setAttribute('aria-label', t('Your camera'));
}

function cameraSetWatching(peerId, watching) {
  const remote = cameraRemote.get(peerId);
  if (!remote || remote.watching === watching) return;
  remote.watching = watching;
  if (watching) cameraUnwatched.delete(peerId); else cameraUnwatched.add(peerId);
  send({ type: 'camera-watch', target: peerId, watching });
  cameraBindTrack(remote);
}

// Enlarged view inside the window (a tap on a tile); Escape or another tap puts it back.
function cameraToggleExpand(peerId) {
  const tile = peerId === localPeerId ? cameraLocal?.tile?.tile : cameraRemote.get(peerId)?.tile;
  if (!tile) return;
  const expand = !tile.classList.contains('is-expanded');
  cameraCollapseAll();
  if (expand) {
    tile.classList.add('is-expanded');
    document.body.classList.add('camera-expanded');
  }
  cameraRender();
}

function cameraCollapseAll() {
  for (const tile of cameraTilesEl.querySelectorAll('.camera-tile.is-expanded')) tile.classList.remove('is-expanded');
  document.body.classList.remove('camera-expanded');
}

function cameraRemoveTile(peerId) {
  const remote = cameraRemote.get(peerId);
  if (!remote) return;
  cameraRemote.delete(peerId);
  cameraUnwatched.delete(peerId);
  try { remote.video.pause(); } catch { /* Element may be gone. */ }
  remote.video.srcObject = null;
  remote.tile.remove();
  if (!cameraTilesEl.querySelector('.camera-tile.is-expanded')) document.body.classList.remove('camera-expanded');
}

// A participant left the call: forget everything about their camera.
function cameraRemovePeer(peerId) {
  cameraTracks.delete(peerId);
  cameraWatchers.delete(peerId);
  cameraList = cameraList.filter((entry) => entry.peerId !== peerId);
  cameraRemoveTile(peerId);
  cameraRender();
  if (cameraLocal) void cameraApplyEncoding();
}

// The server's list of cameras changed (or this is the snapshot received on joining).
function cameraApplyCameras(list, max, initial) {
  if (Number.isFinite(max) && max > 0) cameraMax = max;
  const next = (Array.isArray(list) ? list : [])
    .filter((entry) => entry && typeof entry.peerId === 'string')
    .map((entry) => ({ peerId: entry.peerId, startedAt: Number(entry.startedAt) || 0 }));
  const before = cameraList.map((entry) => entry.peerId).join('|');
  cameraList = next;
  const ids = new Set(next.map((entry) => entry.peerId));
  for (const peerId of Array.from(cameraRemote.keys())) {
    if (!ids.has(peerId)) cameraRemoveTile(peerId);
  }
  for (const entry of next) {
    if (entry.peerId === localPeerId) continue;
    const remote = cameraRemote.get(entry.peerId);
    if (!remote) cameraCreateTile(entry);
    else remote.info = entry;
  }
  const listedMe = ids.has(localPeerId);
  if (cameraLocal) {
    if (listedMe) cameraLocal.confirmed = true;
    // After a reconnect the server may have forgotten my camera: tell it again. A refused start is answered with an
    // error (cameraOnLimit), never by resending, so this cannot loop.
    else if (initial) send({ type: 'camera-start' });
    else if (cameraLocal.confirmed) { cameraStop({ notify: false }); showRoomToast(t('The camera was turned off.')); }
  } else if (listedMe) send({ type: 'camera-stop' });
  if (cameraLocal) void cameraApplyEncoding();
  if (before !== next.map((entry) => entry.peerId).join('|')) {
    renderParticipants();
    if (typeof renderRoomSettingsPanel === 'function') renderRoomSettingsPanel(false);
  }
  cameraRender();
}

// ---------- rendering ----------

function cameraUpdateButton() {
  if (!cameraButton) return;
  const supported = cameraSupported();
  cameraButton.hidden = !supported;
  const on = Boolean(cameraLocal);
  cameraButton.setAttribute('aria-pressed', String(on));
  cameraButton.classList.toggle('is-on', on);
  cameraButton.disabled = cameraBusy;
  const label = t(on ? 'Turn off camera' : 'Turn on camera');
  cameraButton.setAttribute('aria-label', label);
  cameraButton.title = label;
  cameraButton.querySelector('.icon-camera')?.toggleAttribute('hidden', on);
  cameraButton.querySelector('.icon-camera-off')?.toggleAttribute('hidden', !on);
}

function cameraRender() {
  if (!cameraStage) return;
  cameraEnsureLocalTile();
  const remotes = Array.from(cameraRemote.values()).sort((a, b) => a.info.startedAt - b.info.startedAt);
  // CSS order, not DOM moves: moving a <video> in the document would pause it.
  remotes.forEach((remote, index) => { remote.tile.style.order = String(index + 1); cameraUpdateTile(remote); });
  if (cameraLocal?.tile) cameraLocal.tile.tile.style.order = '0';
  cameraUpdateLocalTile();
  const count = remotes.length + (cameraLocal ? 1 : 0);
  cameraStage.hidden = count === 0;
  cameraTilesEl.classList.toggle('is-single', count === 1);
  cameraTilesEl.classList.toggle('is-pair', count === 2);
  cameraUpdateButton();
  if (cameraSetup.open) cameraSyncSetupUi();
}

function cameraRefreshLanguage() {
  cameraRender();
  if (cameraSetup.open && cameraSetupStatus) cameraSyncSetupUi();
}

// ---------- call lifecycle ----------

// Leaving the call (or rejoining): turn the camera off, drop every tile and every remembered track.
function cameraResetForCall() {
  cameraCloseSetup();
  if (cameraLocal) cameraStop({ notify: false });
  for (const peerId of Array.from(cameraRemote.keys())) cameraRemoveTile(peerId);
  cameraTracks.clear();
  cameraWatchers.clear();
  cameraUnwatched.clear();
  cameraList = [];
  cameraBusy = false;
  cameraBackgroundStopped = false;
  document.body.classList.remove('camera-expanded');
  cameraRender();
}

// A phone or the Android app that goes to the background loses the camera anyway (and the person should not stay on
// the air without noticing): turn it off at once and say so when they come back.
function cameraOnVisibility() {
  if (document.visibilityState === 'hidden') {
    if (!cameraLooksMobile()) return;
    if (cameraSetup.open) cameraCloseSetup();
    if (cameraLocal) {
      cameraBackgroundStopped = true;
      cameraStop();
    }
  } else if (cameraBackgroundStopped) {
    cameraBackgroundStopped = false;
    showRoomToast(t('The camera was turned off because the app went to the background.'));
  }
}

// ---------- wiring ----------

if (cameraStage && cameraButton && cameraSetupOverlay) {
  cameraMirrorBox.checked = cameraPrefs.mirror;
  cameraUpdateButton();
  cameraButton.addEventListener('click', () => { if (cameraLocal) cameraStop(); else cameraOpenSetup(); });
  cameraSetupStart.addEventListener('click', () => cameraConfirmStart());
  cameraSetupCancel.addEventListener('click', () => cameraCloseSetup());
  cameraSetupClose.addEventListener('click', () => cameraCloseSetup());
  document.querySelectorAll('[data-close-camera-setup]').forEach((target) => target.addEventListener('click', () => cameraCloseSetup()));
  for (const button of cameraFacingButtons) button.addEventListener('click', () => cameraChooseFacing(button.dataset.cameraFacing));
  cameraDeviceSelect.addEventListener('change', () => cameraChooseDevice(cameraDeviceSelect.value));
  cameraMirrorBox.addEventListener('change', () => {
    cameraPrefs.mirror = cameraMirrorBox.checked;
    cameraPersist(CAMERA_MIRROR_KEY, cameraPrefs.mirror);
    cameraSyncSetupUi();
    cameraUpdateLocalTile();
  });
  document.addEventListener('keydown', (event) => {
    if (event.key !== 'Escape') return;
    if (cameraSetup.open) cameraCloseSetup();
    else if (document.body.classList.contains('camera-expanded')) { cameraCollapseAll(); cameraRender(); }
  });
  document.addEventListener('visibilitychange', cameraOnVisibility);
  window.addEventListener('socialka-room', () => cameraRender());
  if (navigator.mediaDevices?.addEventListener) {
    navigator.mediaDevices.addEventListener('devicechange', () => {
      void cameraRefreshDevices().then(() => { if (cameraSetup.open) cameraSyncSetupUi(); cameraUpdateLocalTile(); });
    });
  }
  cameraRender();
}
