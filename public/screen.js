// Screen sharing: every participant can show their screen (and the sound of the computer) to the room.
//
// How it fits the full mesh: each peer connection already has, from its very first offer, a screen VIDEO and a screen
// AUDIO transceiver (see ensureMusicTransceiver in app.js). They are sendrecv and carry no track until somebody shares,
// so starting or stopping a share is just replaceTrack() on every connection: no renegotiation, no glare, and several
// people can share at the same time. The server only keeps the list "who is sharing" (message `screens`) and relays a
// viewer's "do not send me the picture" (`screen-watch`), after which the sharer's browser stops sending to that viewer.
//
// This is a classic script loaded after app.js and music.js and shares their globals (peerConnections, peerParts,
// participants, localPeerId, send, logPc, t, showRoomToast, ...). The pure parts live in screen-core.js.
'use strict';

const SCREEN_MODE_KEY = 'socialka-screen-mode';
const SCREEN_AUDIO_KEY = 'socialka-screen-audio';
const SCREEN_TICK_MS = 2000;
const SCREEN_STALL_MS = 5000;

function screenById(id) { return document.getElementById(id); }

const screenShell = document.querySelector('.app-shell');
const screenStage = screenById('screen-stage');
const screenTilesEl = screenById('screen-tiles');
const screenShareButton = screenById('screen-share-button');
const screenLocalCard = screenById('screen-local');
const screenLocalPreview = screenById('screen-local-preview');
const screenLocalStats = screenById('screen-local-stats');
const screenLocalWarning = screenById('screen-local-warning');
const screenChangeButton = screenById('screen-change');
const screenStopButton = screenById('screen-stop');
const screenSettingsGroup = screenById('settings-screen-group');
const screenAudioDefault = screenById('screen-audio-default');
const screenAudioHint = screenById('screen-audio-hint');
const screenModeButtons = Array.from(document.querySelectorAll('[data-screen-mode]'));
const screenPickerOverlay = screenById('screen-picker');
const screenPickerGrid = screenById('screen-picker-grid');
const screenPickerAudio = screenById('screen-picker-audio');
const screenPickerHint = screenById('screen-picker-hint');
const screenPickerStart = screenById('screen-picker-start');
const screenPickerTabs = Array.from(document.querySelectorAll('[data-screen-tab]'));

function screenReadPrefs() {
  const prefs = { mode: SCREEN_DEFAULT_MODE, audio: true };
  try {
    prefs.mode = screenNormalizeMode(localStorage.getItem(SCREEN_MODE_KEY));
    prefs.audio = localStorage.getItem(SCREEN_AUDIO_KEY) !== 'false';
  } catch { /* Storage is optional. */ }
  return prefs;
}

const screenPrefs = screenReadPrefs();
let screenLocal = null;          // what this device shares: { stream, video, audio, mode, startedAt, lastHeight, bytes }
let screenStarting = false;      // the picker or the capture is open
let screenMax = 4;               // how many people may share at once (the server's limit)
let screenList = [];             // the server's list of sharers: { peerId, audio, startedAt }
let screenFocusId = '';
let screenTickTimer = null;
let screenApplyRunning = false;
let screenApplyAgain = false;
const screenWatchers = new Map();    // sharer side: viewer peerId -> false when that viewer does not want the picture
const screenUnwatched = new Set();   // viewer side: sharers whose picture I switched off
const screenRemote = new Map();      // viewer side: sharer peerId -> tile state
const screenTracks = new Map();      // peerId -> { video, audio } receiver tracks of that peer's screen transceivers
const screenVolumes = new Map();     // sharer peerId -> volume of the shared sound (only for me)
const screenOutputElements = new Set(); // <video> elements that play sound; app.js applies the chosen speaker to them

// ---------- small helpers ----------

function screenCanShare() {
  if (typeof isNativeApp === 'function' && isNativeApp()) return false;
  if (typeof isDesktopApp === 'function' && isDesktopApp()) return true;
  if (/Android|iPhone|iPod/i.test(navigator.userAgent)) return false;
  return Boolean(navigator.mediaDevices?.getDisplayMedia);
}

function screenIsSharing(peerId) {
  if (!peerId) return false;
  if (peerId === localPeerId && screenLocal) return true;
  return screenList.some((entry) => entry.peerId === peerId);
}

function screenPeerName(peerId) {
  return participants.get(peerId)?.name || t('Guest');
}

function screenTag(peerId) { return String(peerId).slice(0, 12); }

function screenPersist(key, value) {
  try { localStorage.setItem(key, String(value)); } catch { /* Storage is optional. */ }
}

const SCREEN_ICONS = {
  share: '<rect x="2.5" y="4" width="19" height="13" rx="2"/><path d="M8 21h8M12 17v4M12 13V8.5M9.6 10.8 12 8.4l2.4 2.4"/>',
  stop: '<rect x="2.5" y="4" width="19" height="13" rx="2"/><path d="M8 21h8M12 17v4"/><rect x="9.5" y="7.5" width="5" height="5" rx="1"/>',
  fullscreen: '<path d="M4 9V4h5M20 9V4h-5M4 15v5h5M20 15v5h-5"/>',
  expand: '<path d="M15 3h6v6M9 21H3v-6M21 3l-7 7M3 21l7-7"/>',
  collapse: '<path d="M21 3l-7 7M3 21l7-7M14 4v6h6M10 20v-6H4"/>',
  pip: '<rect x="3" y="5" width="18" height="14" rx="2"/><rect x="12" y="11" width="7" height="5" rx="1"/>',
  eye: '<path d="M2.5 12S6 5 12 5s9.5 7 9.5 7-3.5 7-9.5 7S2.5 12 2.5 12z"/><circle cx="12" cy="12" r="3"/>',
  eyeOff: '<path d="M3 3l18 18M10.6 5.1A10.9 10.9 0 0 1 12 5c6 0 9.5 7 9.5 7a17 17 0 0 1-3.2 4.1M6.6 6.6C3.9 8.3 2.5 12 2.5 12S6 19 12 19c1.6 0 3-.4 4.3-1M9.9 9.9a3 3 0 0 0 4.2 4.2"/>',
  volume: '<path d="M4 9v6h4l5 4V5L8 9H4z"/><path d="M16.5 8.5a5 5 0 0 1 0 7"/>',
  volumeOff: '<path d="M4 9v6h4l5 4V5L8 9H4z"/><path d="M17 9l5 6M22 9l-5 6"/>'
};

function screenIcon(name) {
  const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
  svg.setAttribute('viewBox', '0 0 24 24');
  svg.setAttribute('width', '20');
  svg.setAttribute('height', '20');
  svg.setAttribute('fill', 'none');
  svg.setAttribute('stroke', 'currentColor');
  svg.setAttribute('stroke-width', '1.8');
  svg.setAttribute('stroke-linecap', 'round');
  svg.setAttribute('stroke-linejoin', 'round');
  svg.setAttribute('aria-hidden', 'true');
  svg.innerHTML = SCREEN_ICONS[name] || ''; // constant markup from this file, never user input
  return svg;
}

function screenElement(tag, className, text) {
  const element = document.createElement(tag);
  if (className) element.className = className;
  if (text !== undefined) element.textContent = text;
  return element;
}

function screenTool(iconName, onClick) {
  const button = screenElement('button', 'screen-tool');
  button.type = 'button';
  button.append(screenIcon(iconName));
  button.addEventListener('click', (event) => { event.stopPropagation(); onClick(event); });
  return button;
}

function screenSetTool(button, iconName, label) {
  if (button.dataset.icon !== iconName) {
    button.replaceChildren(screenIcon(iconName));
    button.dataset.icon = iconName;
  }
  button.setAttribute('aria-label', label);
  button.title = label;
}

// ---------- codecs ----------

function screenSetCodecPreferences(transceiver) {
  try {
    if (typeof transceiver.setCodecPreferences !== 'function' || typeof RTCRtpReceiver === 'undefined') return;
    const capabilities = RTCRtpReceiver.getCapabilities?.('video');
    const ordered = orderVideoCodecs(capabilities?.codecs);
    if (ordered.length) transceiver.setCodecPreferences(ordered);
  } catch (error) { logPc(`screen codec preferences failed error=${error?.message || 'unavailable'}`); }
}

// ---------- sharing side ----------

function screenVideoConstraints(mode) {
  const capture = SCREEN_PROFILES[screenNormalizeMode(mode)].capture;
  // Only upper limits: the browser keeps the aspect ratio and never crops, a small window stays small.
  return { frameRate: { ideal: capture.fps, max: capture.fps }, width: { max: capture.width }, height: { max: capture.height } };
}

async function screenCapture() {
  let wantAudio = screenPrefs.audio;
  if (isDesktopApp()) {
    const api = window.socialkaDesktop;
    if (typeof api.getScreenSources !== 'function' || typeof api.selectScreenSource !== 'function') {
      showRoomToast(t('Update the Windows app to share your screen.'));
      return null;
    }
    const choice = await screenOpenPicker();
    if (!choice) return null;
    wantAudio = choice.audio;
    await api.selectScreenSource({ id: choice.id, audio: wantAudio });
  }
  const video = screenVideoConstraints(screenPrefs.mode);
  const audio = wantAudio ? { echoCancellation: false, noiseSuppression: false, autoGainControl: false, restrictOwnAudio: true } : false;
  const cancelled = (error) => error?.name === 'NotAllowedError' || error?.name === 'AbortError';
  const getDisplay = (options) => navigator.mediaDevices.getDisplayMedia(options);
  try {
    // selfBrowserSurface: do not offer this very tab (it would show the call inside the call).
    return await getDisplay({ video, audio, selfBrowserSurface: 'exclude', surfaceSwitching: 'include', systemAudio: 'include', monitorTypeSurfaces: 'include' });
  } catch (error) {
    if (cancelled(error)) return null;
    logPc(`screen capture retry error=${error?.name || ''} ${error?.message || ''}`);
  }
  // Older browsers reject some options: try again with the plain request.
  try {
    return await getDisplay({ video: { frameRate: video.frameRate }, audio: wantAudio });
  } catch (error) {
    if (cancelled(error)) return null;
    throw error;
  }
}

function screenPrepareTracks(stream, mode) {
  const video = stream.getVideoTracks()[0] || null;
  const audio = stream.getAudioTracks()[0] || null;
  if (!video) {
    stream.getTracks().forEach((track) => track.stop());
    throw new Error('No video track was captured.');
  }
  // contentHint decides what the encoder gives up first when the network is short: sharpness or smoothness.
  try { video.contentHint = SCREEN_PROFILES[screenNormalizeMode(mode)].contentHint; } catch { /* contentHint is optional. */ }
  if (audio) { try { audio.contentHint = 'music'; } catch { /* contentHint is optional. */ } }
  video.onended = () => screenOnCaptureEnded(video);
  if (audio) audio.onended = () => screenOnAudioEnded(audio);
  return { video, audio };
}

function screenOnCaptureEnded(track) {
  if (!screenLocal || screenLocal.video !== track) return;
  logPc('screen capture ended by the browser');
  screenStop();
  showRoomToast(t('Screen sharing stopped.'));
}

// The shared tab or window lost its sound: the picture goes on, the viewers are told there is no sound.
function screenOnAudioEnded(track) {
  if (!screenLocal || screenLocal.audio !== track) return;
  screenLocal.audio = null;
  void screenApplyEncoding();
  send({ type: 'screen-start', audio: false });
}

async function screenStart() {
  if (screenLocal || screenStarting || !roomCode || !localPeerId) return;
  if (screenRemote.size >= screenMax) { showRoomToast(t('Only {max} people can share their screen at the same time.', { max: screenMax })); return; }
  screenStarting = true;
  screenUpdateButton();
  try {
    const stream = await screenCapture();
    if (!stream) return;
    if (!roomCode || !localPeerId || screenLocal) { stream.getTracks().forEach((track) => track.stop()); return; }
    const { video, audio } = screenPrepareTracks(stream, screenPrefs.mode);
    screenLocal = { stream, video, audio, mode: screenPrefs.mode, startedAt: Date.now(), lastHeight: 0, bytes: null };
    screenWatchers.clear();
    screenLocalPreview.srcObject = new MediaStream([video]);
    void screenLocalPreview.play().catch(() => {});
    send({ type: 'screen-start', audio: Boolean(audio) });
    logPc(`screen share started audio=${Boolean(audio)} mode=${screenLocal.mode} label=${JSON.stringify(video.label || '')}`);
    void screenApplyEncoding();
    renderParticipants();
  } catch (error) {
    logPc(`screen share failed error=${error?.name || ''} ${error?.message || ''}`);
    showRoomToast(t('Could not start screen sharing.'));
  } finally {
    screenStarting = false;
    screenRender();
  }
}

function screenStop({ notify = true } = {}) {
  const local = screenLocal;
  if (!local) return;
  screenLocal = null;
  screenWatchers.clear();
  local.video.onended = null;
  if (local.audio) local.audio.onended = null;
  for (const connection of peerConnections.values()) {
    const parts = peerParts.get(connection);
    parts?.screenVideo?.sender.replaceTrack(null).catch(() => {});
    parts?.screenAudio?.sender.replaceTrack(null).catch(() => {});
  }
  local.stream.getTracks().forEach((track) => track.stop());
  screenLocalPreview.srcObject = null;
  if (notify) send({ type: 'screen-stop' });
  logPc('screen share stopped');
  renderParticipants();
  screenRender();
}

async function screenChangeSource() {
  if (!screenLocal || screenStarting) return;
  screenStarting = true;
  screenUpdateButton();
  try {
    const stream = await screenCapture();
    if (!stream) return;
    const local = screenLocal;
    if (!local) { stream.getTracks().forEach((track) => track.stop()); return; }
    const next = screenPrepareTracks(stream, local.mode);
    const previous = { stream: local.stream, video: local.video, audio: local.audio };
    previous.video.onended = null;
    if (previous.audio) previous.audio.onended = null;
    local.stream = stream;
    local.video = next.video;
    local.audio = next.audio;
    local.lastHeight = 0;
    screenLocalPreview.srcObject = new MediaStream([next.video]);
    void screenLocalPreview.play().catch(() => {});
    await screenApplyEncoding();
    previous.stream.getTracks().forEach((track) => track.stop());
    if (Boolean(previous.audio) !== Boolean(next.audio)) send({ type: 'screen-start', audio: Boolean(next.audio) });
    logPc(`screen share source changed audio=${Boolean(next.audio)}`);
  } catch (error) {
    logPc(`screen source change failed error=${error?.name || ''} ${error?.message || ''}`);
    showRoomToast(t('Could not start screen sharing.'));
  } finally {
    screenStarting = false;
    screenRender();
  }
}

// What each viewer gets. Runs one at a time; a request that arrives meanwhile makes it run once more.
function screenApplyEncoding() {
  if (screenApplyRunning) { screenApplyAgain = true; return Promise.resolve(); }
  screenApplyRunning = true;
  return (async () => {
    do {
      screenApplyAgain = false;
      try { await screenApplyEncodingOnce(); }
      catch (error) { logPc(`screen encoding failed error=${error?.message || 'unknown error'}`); }
    } while (screenApplyAgain);
  })().finally(() => { screenApplyRunning = false; });
}

async function screenApplyEncodingOnce() {
  const local = screenLocal;
  if (!local) return;
  const targets = [];
  for (const [peerId, connection] of peerConnections) {
    const parts = peerParts.get(connection);
    if (parts?.screenVideo) targets.push({ peerId, parts, watching: screenWatchers.get(peerId) !== false });
  }
  const watchers = targets.filter((target) => target.watching).length;
  let sourceHeight = 0;
  try { sourceHeight = local.video.getSettings().height || 0; } catch { /* Settings are optional. */ }
  local.lastHeight = sourceHeight;
  const plan = planScreenEncoding({ mode: local.mode, watchers, sourceHeight });
  for (const target of targets) {
    const { sender } = target.parts.screenVideo;
    const wantVideo = target.watching ? local.video : null;
    if (sender.track !== wantVideo) await sender.replaceTrack(wantVideo);
    const audioSender = target.parts.screenAudio?.sender;
    const wantAudio = target.watching && local.audio ? local.audio : null;
    if (audioSender && audioSender.track !== wantAudio) await audioSender.replaceTrack(wantAudio);
    if (target.watching && plan) await screenSetSenderParameters(sender, plan);
  }
  if (plan) logPc(`screen encoding watchers=${watchers} maxKbps=${Math.round(plan.maxBitrate / 1000)} fps=${plan.maxFramerate} scaleDown=${plan.scaleDown}`);
}

async function screenSetSenderParameters(sender, plan) {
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
    catch (second) { logPc(`screen sender parameters failed error=${second?.message || error?.message || 'unavailable'}`); }
  }
}

// Called by app.js when a peer connection has its transceivers (also for people who join in the middle of a share).
function screenOnTransceiversReady() {
  if (screenLocal) void screenApplyEncoding();
}

// A person joined or left: the number of viewers changed, so the bitrate each of them gets changes too.
function screenOnPeersChanged() {
  if (screenLocal) void screenApplyEncoding();
}

// A viewer asks to stop (or resume) getting the picture.
function screenOnWatch(peerId, watching) {
  if (!screenLocal || !peerId) return;
  if (watching) screenWatchers.delete(peerId); else screenWatchers.set(peerId, false);
  logPc(`screen watch peer=${screenTag(peerId)} watching=${watching}`);
  void screenApplyEncoding();
}

function screenSetMode(mode) {
  const next = screenNormalizeMode(mode);
  screenPrefs.mode = next;
  screenPersist(SCREEN_MODE_KEY, next);
  const local = screenLocal;
  if (local && local.mode !== next) {
    local.mode = next;
    try { local.video.contentHint = SCREEN_PROFILES[next].contentHint; } catch { /* contentHint is optional. */ }
    // A lower capture rate saves the sharer's computer; width and height are repeated so the size does not jump.
    local.video.applyConstraints(screenVideoConstraints(next)).catch((error) => logPc(`screen constraints failed error=${error?.message || 'unavailable'}`));
    void screenApplyEncoding();
  }
  screenSyncPrefsUi();
}

function screenOnLimit() {
  if (screenLocal && !screenList.some((entry) => entry.peerId === localPeerId)) screenStop({ notify: false });
  screenRender();
}

// ---------- viewing side ----------

// An incoming track of the screen transceivers (video, or the sound of the shared computer).
function screenHandleRemoteTrack(peerId, event, kind) {
  const entry = screenTracks.get(peerId) || {};
  if (kind === 'screenVideo') entry.video = event.track; else entry.audio = event.track;
  screenTracks.set(peerId, entry);
  logPc(`screen remote track peer=${screenTag(peerId)} kind=${kind}`);
  const remote = screenRemote.get(peerId);
  if (remote) screenBindTracks(remote);
}

function screenBindTracks(remote) {
  const entry = screenTracks.get(remote.peerId) || {};
  const tracks = [];
  if (remote.watching && entry.video && entry.video.readyState === 'live') tracks.push(entry.video);
  if (tracks.length && remote.info.audio && entry.audio && entry.audio.readyState === 'live') tracks.push(entry.audio);
  const key = tracks.map((track) => track.id).join('|');
  if (key === remote.boundKey) { screenUpdateTile(remote); return; }
  remote.boundKey = key;
  remote.ready = false;
  remote.lastBytes = 0;
  remote.stalledSince = 0;
  remote.video.srcObject = tracks.length ? new MediaStream(tracks) : null;
  if (tracks.length) void screenPlay(remote);
  screenUpdateTile(remote);
}

async function screenPlay(remote) {
  const { video } = remote;
  if (!video.srcObject) return;
  try {
    await video.play();
  } catch (error) {
    if (error?.name === 'AbortError') return;
    // The browser blocks sound that nobody asked for: show the picture muted and let a tap switch the sound on.
    video.muted = true;
    remote.tapForSound = remote.info.audio;
    try { await video.play(); } catch { /* Still blocked: the viewer can press play in the browser. */ }
  }
  screenUpdateTile(remote);
}

function screenCreateTile(info) {
  const { peerId } = info;
  const remote = {
    peerId, info, watching: !screenUnwatched.has(peerId), boundKey: '', ready: false, tapForSound: false,
    actualSize: false, lastBytes: 0, lastAt: 0, stalledSince: 0, bytesPerSecond: 0, barTimer: null
  };
  const tile = screenElement('figure', 'screen-tile');
  tile.dataset.peer = peerId;
  const frame = screenElement('div', 'screen-frame');
  const video = screenElement('video', 'screen-video');
  video.autoplay = true;
  video.playsInline = true;
  video.setAttribute('playsinline', '');
  video.volume = screenVolumes.get(peerId) ?? 1;
  const overlay = screenElement('div', 'screen-overlay');
  const overlayText = screenElement('p', 'screen-overlay-text');
  const watchButton = screenElement('button', 'small-action screen-overlay-action');
  watchButton.type = 'button';
  watchButton.addEventListener('click', (event) => { event.stopPropagation(); screenSetWatching(peerId, true); });
  overlay.append(screenElement('span', 'screen-spinner'), overlayText, watchButton);
  const soundChip = screenElement('button', 'screen-sound-chip');
  soundChip.type = 'button';
  soundChip.addEventListener('click', (event) => {
    event.stopPropagation();
    video.muted = false;
    remote.tapForSound = false;
    void screenPlay(remote);
  });
  const bar = screenElement('figcaption', 'screen-bar');
  const who = screenElement('div', 'screen-who');
  const name = screenElement('span', 'screen-name');
  who.append(screenElement('span', 'screen-live-dot'), name);
  const stat = screenElement('span', 'screen-stat');
  const actions = screenElement('div', 'screen-actions');
  const volumeWrap = screenElement('div', 'screen-volume');
  const muteButton = screenTool('volume', () => {
    video.muted = !video.muted;
    remote.tapForSound = false;
    screenUpdateTile(remote);
  });
  const slider = screenElement('input');
  slider.type = 'range';
  slider.className = 'rng-screen';
  slider.min = '0';
  slider.max = '1';
  slider.step = '0.05';
  slider.value = String(video.volume);
  paintRange(slider);
  slider.addEventListener('input', () => {
    video.volume = Number(slider.value);
    screenVolumes.set(peerId, video.volume);
    if (video.muted && video.volume > 0) { video.muted = false; remote.tapForSound = false; }
    screenUpdateTile(remote);
  });
  slider.addEventListener('click', (event) => event.stopPropagation());
  volumeWrap.append(muteButton, slider);
  const sizeButton = screenElement('button', 'screen-tool screen-tool-text');
  sizeButton.type = 'button';
  sizeButton.addEventListener('click', (event) => { event.stopPropagation(); remote.actualSize = !remote.actualSize; screenUpdateTile(remote); });
  const pipButton = screenTool('pip', () => { void screenTogglePip(remote); });
  const theaterButton = screenTool('expand', () => screenToggleExpand(remote));
  const fullscreenButton = screenTool('fullscreen', () => { void screenToggleFullscreen(remote); });
  const watchToggle = screenTool('eyeOff', () => screenSetWatching(peerId, !remote.watching));
  actions.append(volumeWrap, sizeButton, pipButton, theaterButton, fullscreenButton, watchToggle);
  bar.append(who, stat, actions);
  frame.append(video, overlay, soundChip, bar);
  tile.append(frame);

  Object.assign(remote, { tile, frame, video, overlay, overlayText, watchButton, soundChip, name, stat, volumeWrap, muteButton, slider, sizeButton, pipButton, theaterButton, fullscreenButton, watchToggle });
  video.addEventListener('loadeddata', () => { remote.ready = true; screenUpdateTile(remote); });
  video.addEventListener('playing', () => { remote.ready = true; screenUpdateTile(remote); });
  video.addEventListener('resize', () => { remote.ready = true; screenUpdateTile(remote); });
  video.addEventListener('dblclick', () => { void screenToggleFullscreen(remote); });
  tile.addEventListener('click', () => { if (screenFocusId !== peerId) { screenFocusId = peerId; screenRender(); } });
  frame.addEventListener('pointermove', () => screenShowBar(remote));
  frame.addEventListener('pointerdown', () => screenShowBar(remote));
  screenOutputElements.add(video);
  if (typeof video.setSinkId === 'function' && selectedSpeakerId) {
    Promise.resolve(video.setSinkId(selectedSpeakerId)).catch((error) => logPc(`screen speaker restore failed error=${error?.message || 'unavailable'}`));
  }
  screenRemote.set(peerId, remote);
  screenTilesEl.append(tile);
  screenBindTracks(remote);
  return remote;
}

// In the enlarged view the toolbar hides itself while the pointer rests, like a video player's.
function screenShowBar(remote) {
  remote.frame.classList.remove('bar-idle');
  clearTimeout(remote.barTimer);
  if (!remote.tile.classList.contains('is-expanded') && document.fullscreenElement !== remote.frame) return;
  remote.barTimer = setTimeout(() => remote.frame.classList.add('bar-idle'), 2500);
}

function screenUpdateTile(remote) {
  const name = screenPeerName(remote.peerId);
  const video = remote.video;
  const expanded = remote.tile.classList.contains('is-expanded');
  const fullscreen = document.fullscreenElement === remote.frame;
  remote.name.textContent = name;
  remote.frame.classList.toggle('is-actual', remote.actualSize);
  remote.frame.classList.toggle('is-waiting', !remote.watching);
  remote.sizeButton.textContent = remote.actualSize ? t('Fit') : '1:1';
  remote.sizeButton.setAttribute('aria-label', t(remote.actualSize ? 'Fit to window' : 'Actual size'));
  remote.sizeButton.title = t(remote.actualSize ? 'Fit to window' : 'Actual size');
  const hasSound = remote.info.audio && remote.watching;
  remote.volumeWrap.hidden = !hasSound;
  screenSetTool(remote.muteButton, video.muted || video.volume === 0 ? 'volumeOff' : 'volume', t(video.muted ? 'Unmute sound' : 'Mute sound'));
  remote.slider.setAttribute('aria-label', t('Volume for {name}', { name }));
  remote.slider.value = String(video.volume);
  remote.pipButton.hidden = !(document.pictureInPictureEnabled && typeof video.requestPictureInPicture === 'function');
  screenSetTool(remote.pipButton, 'pip', t('Picture in picture'));
  screenSetTool(remote.theaterButton, expanded ? 'collapse' : 'expand', t(expanded ? 'Collapse' : 'Expand'));
  remote.fullscreenButton.hidden = !document.fullscreenEnabled;
  screenSetTool(remote.fullscreenButton, 'fullscreen', t(fullscreen ? 'Exit fullscreen' : 'Fullscreen'));
  screenSetTool(remote.watchToggle, remote.watching ? 'eyeOff' : 'eye', t(remote.watching ? 'Stop watching' : 'Watch'));
  remote.soundChip.hidden = !remote.tapForSound;
  remote.soundChip.textContent = t('Tap to hear the sound');
  const stalled = remote.watching && remote.ready && remote.stalledSince > 0 && Date.now() - remote.stalledSince > SCREEN_STALL_MS;
  const showOverlay = !remote.watching || !remote.ready || stalled;
  remote.overlay.hidden = !showOverlay;
  remote.overlay.classList.toggle('is-paused', !remote.watching);
  remote.overlayText.textContent = !remote.watching
    ? t('You stopped watching {name}’s screen.', { name })
    : t(stalled ? 'Waiting for {name}’s screen…' : 'Connecting to {name}’s screen…', { name });
  remote.watchButton.hidden = remote.watching;
  remote.watchButton.textContent = t('Watch');
  remote.stat.hidden = !remote.watching;
  remote.tile.setAttribute('aria-label', t('{name} is sharing their screen', { name }));
}

// Switch the picture from a sharer on or off for me alone; the sharer's browser stops sending it to this viewer.
function screenSetWatching(peerId, watching) {
  const remote = screenRemote.get(peerId);
  if (!remote || remote.watching === watching) return;
  remote.watching = watching;
  if (watching) screenUnwatched.delete(peerId); else screenUnwatched.add(peerId);
  send({ type: 'screen-watch', target: peerId, watching });
  screenBindTracks(remote);
}

async function screenTogglePip(remote) {
  try {
    if (document.pictureInPictureElement === remote.video) await document.exitPictureInPicture();
    else await remote.video.requestPictureInPicture();
  } catch (error) { logPc(`screen picture in picture failed error=${error?.message || 'unavailable'}`); }
}

function screenToggleExpand(remote) {
  const expanded = !remote.tile.classList.contains('is-expanded');
  for (const other of screenRemote.values()) other.tile.classList.remove('is-expanded');
  remote.tile.classList.toggle('is-expanded', expanded);
  document.body.classList.toggle('screen-expanded', expanded);
  if (expanded) screenFocusId = remote.peerId;
  screenRender();
  screenShowBar(remote);
}

function screenCollapseAll() {
  let changed = false;
  for (const remote of screenRemote.values()) {
    if (remote.tile.classList.contains('is-expanded')) { remote.tile.classList.remove('is-expanded'); changed = true; }
  }
  document.body.classList.remove('screen-expanded');
  if (changed) screenRender();
}

async function screenToggleFullscreen(remote) {
  try {
    if (document.fullscreenElement === remote.frame) await document.exitFullscreen();
    else {
      screenFocusId = remote.peerId;
      await remote.frame.requestFullscreen();
    }
  } catch (error) {
    // Where the Fullscreen API refuses (some phones), the in-page enlarged view is the fallback.
    logPc(`screen fullscreen failed error=${error?.message || 'unavailable'}`);
    screenToggleExpand(remote);
  }
}

function screenRemoveTile(peerId, announce) {
  const remote = screenRemote.get(peerId);
  if (!remote) return;
  screenRemote.delete(peerId);
  screenUnwatched.delete(peerId);
  clearTimeout(remote.barTimer);
  screenOutputElements.delete(remote.video);
  try { remote.video.pause(); } catch { /* Element may be gone. */ }
  remote.video.srcObject = null;
  if (document.fullscreenElement === remote.frame) document.exitFullscreen().catch(() => {});
  if (document.pictureInPictureElement === remote.video) document.exitPictureInPicture().catch(() => {});
  remote.tile.remove();
  if (!document.querySelector('.screen-tile.is-expanded')) document.body.classList.remove('screen-expanded');
  if (announce) showRoomToast(t('{name} stopped sharing their screen', { name: screenPeerName(peerId) }));
}

// A participant left the call: forget everything about their screen.
function screenRemovePeer(peerId) {
  screenTracks.delete(peerId);
  screenWatchers.delete(peerId);
  screenVolumes.delete(peerId);
  screenList = screenList.filter((entry) => entry.peerId !== peerId);
  screenRemoveTile(peerId, false);
  screenRender();
  if (screenLocal) void screenApplyEncoding();
}

// The server's list of sharers changed (or this is the snapshot received on joining).
function screenApplyScreens(list, max, initial) {
  if (Number.isFinite(max) && max > 0) screenMax = max;
  const next = (Array.isArray(list) ? list : [])
    .filter((entry) => entry && typeof entry.peerId === 'string')
    .map((entry) => ({ peerId: entry.peerId, audio: entry.audio === true, startedAt: Number(entry.startedAt) || 0 }));
  const before = screenList.map((entry) => entry.peerId).join('|');
  screenList = next;
  const ids = new Set(next.map((entry) => entry.peerId));
  for (const peerId of Array.from(screenRemote.keys())) {
    if (!ids.has(peerId)) screenRemoveTile(peerId, !initial);
  }
  for (const entry of next) {
    if (entry.peerId === localPeerId) continue;
    const remote = screenRemote.get(entry.peerId);
    if (!remote) {
      screenCreateTile(entry);
      if (!initial) showRoomToast(t('{name} started sharing their screen', { name: screenPeerName(entry.peerId) }));
    } else if (remote.info.audio !== entry.audio || remote.info.startedAt !== entry.startedAt) {
      remote.info = entry;
      screenBindTracks(remote);
    }
  }
  // The server and this device disagree about my own share (a reconnect, a restarted server): make them agree.
  const listedMe = ids.has(localPeerId);
  if (screenLocal && !listedMe && !screenStarting) send({ type: 'screen-start', audio: Boolean(screenLocal.audio) });
  else if (!screenLocal && listedMe) send({ type: 'screen-stop' });
  if (before !== next.map((entry) => entry.peerId).join('|')) { renderParticipants(); if (typeof renderRoomSettingsPanel === 'function') renderRoomSettingsPanel(false); }
  screenRender();
}

// ---------- rendering ----------

function screenUpdateButton() {
  if (!screenShareButton) return;
  const supported = screenCanShare();
  screenShareButton.hidden = !supported;
  const sharing = Boolean(screenLocal);
  screenShareButton.setAttribute('aria-pressed', String(sharing));
  screenShareButton.classList.toggle('is-sharing', sharing);
  screenShareButton.disabled = screenStarting;
  const label = t(sharing ? 'Stop sharing' : 'Share screen');
  screenShareButton.setAttribute('aria-label', label);
  screenShareButton.title = label;
  screenShareButton.querySelector('.icon-share')?.toggleAttribute('hidden', sharing);
  screenShareButton.querySelector('.icon-stop')?.toggleAttribute('hidden', !sharing);
  document.querySelector('.call-bar')?.classList.toggle('has-share', supported);
}

function screenSyncPrefsUi() {
  for (const button of screenModeButtons) {
    const selected = button.dataset.screenMode === screenPrefs.mode;
    button.classList.toggle('selected', selected);
    button.setAttribute('aria-checked', String(selected));
  }
  if (screenAudioDefault) screenAudioDefault.checked = screenPrefs.audio;
}

function screenRender() {
  if (!screenStage) return;
  const remotes = Array.from(screenRemote.values()).sort((a, b) => a.info.startedAt - b.info.startedAt);
  if (!remotes.some((remote) => remote.peerId === screenFocusId)) screenFocusId = remotes[0]?.peerId || '';
  screenStage.hidden = remotes.length === 0;
  screenShell?.classList.toggle('screen-active', remotes.length > 0);
  screenTilesEl.classList.toggle('is-multi', remotes.length > 1);
  for (const remote of remotes) {
    const focused = remote.peerId === screenFocusId;
    remote.tile.classList.toggle('is-focus', focused);
    // CSS order, not DOM moves: moving a <video> in the document would pause it.
    remote.tile.style.order = focused ? '0' : '1';
    screenUpdateTile(remote);
  }
  screenUpdateButton();
  if (screenSettingsGroup) screenSettingsGroup.hidden = !screenCanShare();
  if (screenAudioHint) screenAudioHint.textContent = isDesktopApp() ? t('Sound sharing works only in the Windows app.') : t('If the browser cannot keep the call out of the shared sound, others may hear themselves. Use headphones or share a single tab.');
  if (screenLocalCard) {
    screenLocalCard.hidden = !screenLocal;
    screenChangeButton.disabled = screenStarting;
  }
  screenSyncPrefsUi();
}

function screenRefreshLanguage() { screenRender(); screenTick(); }

// ---------- statistics (picture size, frame rate, bitrate) ----------

async function screenTick() {
  if (screenLocal) await screenTickLocal();
  for (const remote of Array.from(screenRemote.values())) await screenTickRemote(remote);
}

async function screenTickLocal() {
  const local = screenLocal;
  if (!local) return;
  let sourceHeight = 0;
  try { sourceHeight = local.video.getSettings().height || 0; } catch { /* Settings are optional. */ }
  if (sourceHeight && local.lastHeight && Math.abs(sourceHeight - local.lastHeight) > 8) void screenApplyEncoding();
  let bytes = 0;
  let viewers = 0;
  let width = 0;
  let height = 0;
  let fps = 0;
  let reason = 'none';
  for (const connection of peerConnections.values()) {
    const sender = peerParts.get(connection)?.screenVideo?.sender;
    if (!sender?.track) continue;
    viewers += 1;
    try {
      for (const [, stat] of await sender.getStats()) {
        if (stat.type !== 'outbound-rtp' || stat.kind !== 'video') continue;
        bytes += stat.bytesSent || 0;
        width = Math.max(width, stat.frameWidth || 0);
        height = Math.max(height, stat.frameHeight || 0);
        fps = Math.max(fps, stat.framesPerSecond || 0);
        if (stat.qualityLimitationReason === 'cpu') reason = 'cpu';
        else if (stat.qualityLimitationReason === 'bandwidth' && reason !== 'cpu') reason = 'bandwidth';
      }
    } catch { /* Stats are best effort. */ }
  }
  const now = performance.now();
  let bitrate = 0;
  if (local.bytes && now > local.bytes.at && bytes >= local.bytes.value) bitrate = ((bytes - local.bytes.value) * 8) / ((now - local.bytes.at) / 1000);
  local.bytes = { value: bytes, at: now };
  if (screenLocal !== local) return;
  const parts = [];
  if (width && height) parts.push(`${width}×${height}`);
  if (fps) parts.push(`${Math.round(fps)} fps`);
  parts.push(viewers ? tn('viewers', viewers) : t('Nobody is watching'));
  if (viewers) parts.push(formatScreenBitrate(bitrate));
  screenLocalStats.textContent = parts.join(' · ');
  screenLocalWarning.textContent = reason === 'cpu' ? t('Your computer is too busy to keep the picture sharp.') : (reason === 'bandwidth' ? t('Your upload speed limits the picture quality.') : '');
  screenLocalWarning.hidden = reason === 'none';
}

async function screenTickRemote(remote) {
  if (!remote.watching) { remote.stat.textContent = ''; return; }
  const receiver = peerParts.get(peerConnections.get(remote.peerId))?.screenVideo?.receiver;
  if (!receiver) return;
  try {
    for (const [, stat] of await receiver.getStats()) {
      if (stat.type !== 'inbound-rtp' || stat.kind !== 'video') continue;
      const now = performance.now();
      const bytes = stat.bytesReceived || 0;
      if (remote.lastAt && now > remote.lastAt && bytes >= remote.lastBytes) remote.bytesPerSecond = ((bytes - remote.lastBytes) * 8) / ((now - remote.lastAt) / 1000);
      if (bytes > remote.lastBytes) remote.stalledSince = 0;
      else if (!remote.stalledSince && remote.ready) remote.stalledSince = Date.now();
      remote.lastBytes = bytes;
      remote.lastAt = now;
      const bits = [];
      if (stat.frameWidth && stat.frameHeight) bits.push(`${stat.frameWidth}×${stat.frameHeight}`);
      if (stat.framesPerSecond) bits.push(`${Math.round(stat.framesPerSecond)} fps`);
      bits.push(formatScreenBitrate(remote.bytesPerSecond));
      remote.stat.textContent = bits.join(' · ');
    }
  } catch { /* Stats are best effort. */ }
  screenUpdateTile(remote);
}

// Used by getVoiceStats (music.js): the sound of a shared screen is not part of the voice statistics.
function screenAudioStatsTargets(connection) {
  const audio = peerParts.get(connection)?.screenAudio;
  return audio && (screenLocal || screenRemote.size) ? [audio.receiver, audio.sender] : [];
}

// ---------- source picker for the Windows app (the browser has its own) ----------

const screenPicker = { resolve: null, tab: 'screen', selectedId: '', sources: [], timer: null };

function screenSourceLabel(source, index) {
  return source.kind === 'screen' ? t('Screen {n}', { n: index + 1 }) : (source.name || t('Window'));
}

function screenRenderPicker() {
  screenPickerGrid.replaceChildren();
  const visible = screenPicker.sources.filter((source) => source.kind === screenPicker.tab);
  visible.forEach((source, index) => {
    const item = screenElement('button', 'screen-source');
    item.type = 'button';
    item.setAttribute('aria-pressed', String(source.id === screenPicker.selectedId));
    const thumb = screenElement('span', 'screen-source-thumb');
    if (source.thumbnail) {
      const image = screenElement('img');
      image.alt = '';
      image.src = source.thumbnail;
      thumb.append(image);
    }
    const label = screenElement('span', 'screen-source-label');
    if (source.icon) {
      const icon = screenElement('img', 'screen-source-icon');
      icon.alt = '';
      icon.src = source.icon;
      label.append(icon);
    }
    label.append(screenElement('span', 'screen-source-name', screenSourceLabel(source, index)));
    item.append(thumb, label);
    item.addEventListener('click', () => { screenPicker.selectedId = source.id; screenRenderPicker(); });
    item.addEventListener('dblclick', () => screenFinishPicker(true));
    screenPickerGrid.append(item);
  });
  if (!visible.length) screenPickerGrid.append(screenElement('p', 'settings-hint', t(screenPicker.tab === 'screen' ? 'No screens found.' : 'No windows found.')));
  screenPickerStart.disabled = !screenPicker.sources.some((source) => source.id === screenPicker.selectedId);
  for (const tab of screenPickerTabs) {
    const selected = tab.dataset.screenTab === screenPicker.tab;
    tab.classList.toggle('selected', selected);
    tab.setAttribute('aria-checked', String(selected));
  }
}

async function screenLoadSources() {
  try {
    const sources = await window.socialkaDesktop.getScreenSources();
    if (!screenPicker.resolve) return;
    screenPicker.sources = Array.isArray(sources) ? sources : [];
    screenPickerHint.textContent = '';
    if (!screenPicker.sources.some((source) => source.id === screenPicker.selectedId)) screenPicker.selectedId = '';
    screenRenderPicker();
  } catch (error) {
    if (screenPicker.resolve) screenPickerHint.textContent = t('Could not list the screens. Try again.');
    logPc(`screen sources failed error=${error?.message || 'unavailable'}`);
  }
}

function screenOpenPicker() {
  return new Promise((resolve) => {
    if (screenPicker.resolve) { resolve(null); return; }
    screenPicker.resolve = resolve;
    screenPicker.tab = 'screen';
    screenPicker.selectedId = '';
    screenPicker.sources = [];
    const canSound = window.socialkaDesktop.platform === 'win32';
    screenPickerAudio.checked = canSound && screenPrefs.audio;
    screenPickerAudio.disabled = !canSound;
    screenPickerHint.textContent = canSound ? '' : t('Sound sharing works only in the Windows app.');
    screenRenderPicker();
    screenPickerOverlay.hidden = false;
    screenPickerStart.focus();
    void screenLoadSources();
    // Thumbnails are live: refresh them while the window is open.
    screenPicker.timer = setInterval(() => { void screenLoadSources(); }, 3000);
  });
}

function screenFinishPicker(confirmed) {
  const resolve = screenPicker.resolve;
  if (!resolve) return;
  const choice = confirmed && screenPicker.selectedId ? { id: screenPicker.selectedId, audio: screenPickerAudio.checked && !screenPickerAudio.disabled } : null;
  if (choice) { screenPrefs.audio = choice.audio; screenPersist(SCREEN_AUDIO_KEY, choice.audio); screenSyncPrefsUi(); }
  clearInterval(screenPicker.timer);
  screenPicker.timer = null;
  screenPicker.resolve = null;
  screenPicker.sources = [];
  screenPickerOverlay.hidden = true;
  screenPickerGrid.replaceChildren();
  resolve(choice);
}

// ---------- call lifecycle ----------

// Leaving the call (or rejoining): stop sharing, drop every tile and every remembered track.
function screenResetForCall() {
  screenFinishPicker(false);
  if (screenLocal) screenStop({ notify: false });
  for (const peerId of Array.from(screenRemote.keys())) screenRemoveTile(peerId, false);
  screenTracks.clear();
  screenWatchers.clear();
  screenUnwatched.clear();
  screenVolumes.clear();
  screenList = [];
  screenFocusId = '';
  screenStarting = false;
  document.body.classList.remove('screen-expanded');
  screenRender();
}

// ---------- wiring ----------

if (screenStage) {
  screenSyncPrefsUi();
  screenUpdateButton();
  screenShareButton.addEventListener('click', () => { if (screenLocal) screenStop(); else void screenStart(); });
  screenStopButton.addEventListener('click', () => screenStop());
  screenChangeButton.addEventListener('click', () => { void screenChangeSource(); });
  for (const button of screenModeButtons) button.addEventListener('click', () => screenSetMode(button.dataset.screenMode));
  screenAudioDefault.addEventListener('change', () => {
    screenPrefs.audio = screenAudioDefault.checked;
    screenPersist(SCREEN_AUDIO_KEY, screenPrefs.audio);
  });
  for (const tab of screenPickerTabs) tab.addEventListener('click', () => { screenPicker.tab = tab.dataset.screenTab; screenRenderPicker(); });
  screenPickerStart.addEventListener('click', () => screenFinishPicker(true));
  screenById('screen-picker-close').addEventListener('click', () => screenFinishPicker(false));
  screenById('screen-picker-cancel').addEventListener('click', () => screenFinishPicker(false));
  document.querySelectorAll('[data-close-screen-picker]').forEach((target) => target.addEventListener('click', () => screenFinishPicker(false)));
  document.addEventListener('keydown', (event) => {
    if (event.key !== 'Escape') return;
    if (screenPicker.resolve) screenFinishPicker(false);
    else screenCollapseAll();
  });
  document.addEventListener('fullscreenchange', () => {
    for (const remote of screenRemote.values()) { screenUpdateTile(remote); screenShowBar(remote); }
  });
  window.addEventListener('socialka-room', () => screenRender());
  screenTickTimer = setInterval(() => { void screenTick(); }, SCREEN_TICK_MS);
  screenRender();
}
