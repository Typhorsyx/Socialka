// Stage 8b: shared room music queue.
//
// The room has ONE queue, kept by the server in memory while the room is alive. Everybody adds tracks
// from the audio files stored on their own device (IndexedDB). A track plays from the device of the
// person who added it: the server tells that device which local file to load, and the device plays it
// through Web Audio into a MediaStreamDestination. That stream is sent on a dedicated second audio
// transceiver of every peer connection (see createPeerConnection in app.js), so music never mixes into
// the microphone track. Every listener plays the incoming music track(s) through their own gain node,
// which is what the per-listener "Music volume" slider controls.
// Who may control playback (play/pause/next/seek/reorder/clear) is a room setting: only the host, or everybody.
//
// This is a classic script loaded after app.js and shares its globals (socket, participants,
// peerConnections, peerParts, audioContext, logPc, ...).
'use strict';

const MUSIC_DB_NAME = 'socialka-music';
const MUSIC_STATE_INTERVAL_MS = 4000;
const MUSIC_FILE_EXTENSIONS = /\.(mp3|m4a|aac|ogg|oga|opus|wav|flac|weba|webm|mp4)$/i;
const MUSIC_VOLUME_KEY = 'socialka-music-volume';
const MUSIC_SEND_LEVEL_KEY = 'socialka-music-send-level';

function musicById(id) { return document.getElementById(id); }

const musicPanel = musicById('music-panel');
const musicSummaryStatus = musicById('music-summary-status');
const musicInfoLine = musicById('music-info-line');
const musicControlRow = musicById('music-control-row');
const musicControlMode = musicById('music-control-mode');
const musicTapStart = musicById('music-tap-start');
const musicNow = musicById('music-now');
const musicTitle = musicById('music-title');
const musicMeta = musicById('music-meta');
const musicProgressFill = musicById('music-progress-fill');
const musicTime = musicById('music-time');
const musicVolumeInput = musicById('music-volume');
const musicControls = musicById('music-controls');
const musicPrevButton = musicById('music-prev');
const musicPlayButton = musicById('music-play');
const musicNextButton = musicById('music-next');
const musicSeek = musicById('music-seek');
const musicSendLevelInput = musicById('music-send-level');
const musicFxSelect = musicById('music-fx');
const musicQueueList = musicById('music-queue');
const musicClearQueueButton = musicById('music-clear-queue');
const musicAddButton = musicById('music-add-button');
const musicPcSection = musicById('music-pc-section');
const musicPcButton = musicById('music-pc-button');
const musicPcHint = musicById('music-pc-hint');
const musicFileInput = musicById('music-file-input');
const musicLibraryInfo = musicById('music-library-info');
const musicLibraryList = musicById('music-library');
const musicStatus = musicById('music-status');

function readMusicNumber(key, fallback) {
  try {
    const value = Number(localStorage.getItem(key));
    return localStorage.getItem(key) !== null && Number.isFinite(value) ? Math.min(1, Math.max(0, value)) : fallback;
  } catch { return fallback; }
}

function readMusicText(key) {
  try { return localStorage.getItem(key) || ''; } catch { return ''; }
}

let musicVolume = readMusicNumber(MUSIC_VOLUME_KEY, 0.7);
let musicSendLevel = readMusicNumber(MUSIC_SEND_LEVEL_KEY, 0.8);
let musicFxPreset = musicFxNormalize(readMusicText(MUSIC_FX_KEY));
let musicStatusTimer = null;

// What the room knows about the music (a copy of the server's snapshot).
const music = { controlMode: 'host', queue: [], currentId: null, playerId: null, playing: false, position: 0, duration: 0, receivedAt: 0 };
// Output <audio> elements fed by Web Audio; app.js applies the chosen speaker to them too.
const musicOutputElements = new Set();

// ---------- small helpers ----------

function musicNewId() {
  return window.crypto?.randomUUID?.() || `t-${Date.now().toString(36)}-${Math.random().toString(36).slice(2)}`;
}

// Squared curve: finer control at low volume.
function musicGainFromSlider(value) { return value * value; }

function musicFormatTime(seconds) {
  const total = Number.isFinite(seconds) && seconds > 0 ? Math.floor(seconds) : 0;
  const h = Math.floor(total / 3600);
  const m = Math.floor((total % 3600) / 60);
  const s = total % 60;
  return h ? `${h}:${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}` : `${m}:${String(s).padStart(2, '0')}`;
}

function musicFormatSize(bytes) {
  if (bytes >= 1048576) return `${(bytes / 1048576).toFixed(1)} ${t('MB')}`;
  return `${Math.max(1, Math.round(bytes / 1024))} ${t('KB')}`;
}

function musicSetStatus(text, isError = false) {
  if (!musicStatus) return;
  musicStatus.textContent = text;
  musicStatus.classList.toggle('is-error', Boolean(isError));
  clearTimeout(musicStatusTimer);
  if (text) musicStatusTimer = setTimeout(() => { musicStatus.textContent = ''; }, 7000);
}

function musicSendQuiet(message) {
  // The generic send() logs every message; state updates would flood the 100-line debug log.
  if (socket?.readyState !== WebSocket.OPEN) return;
  try { socket.send(JSON.stringify(message)); } catch { /* The reconnect logic handles broken sockets. */ }
}

// The participant whose device is playing the current track (shown as a badge in the participant list).
function musicIsPlayer(id) { return Boolean(id) && music.playerId === id && music.playing; }
function isLocalPlayer() { return Boolean(localPeerId) && music.playerId === localPeerId; }
function musicIsHost() { return Boolean(localPeerId) && roomSettings?.hostId === localPeerId; }
function musicCanControl() { return music.controlMode === 'all' || musicIsHost(); }
function musicCurrentItem() { return music.queue.find((item) => item.id === music.currentId) || null; }

// ---------- library (IndexedDB) ----------

let musicDbPromise = null;

function musicDb() {
  if (!musicDbPromise) {
    musicDbPromise = new Promise((resolve, reject) => {
      if (!('indexedDB' in window)) { reject(new Error(t('This browser cannot store music files.'))); return; }
      const request = indexedDB.open(MUSIC_DB_NAME, 1);
      request.onupgradeneeded = () => {
        const db = request.result;
        if (!db.objectStoreNames.contains('tracks')) db.createObjectStore('tracks', { keyPath: 'id' });
        if (!db.objectStoreNames.contains('blobs')) db.createObjectStore('blobs');
      };
      request.onsuccess = () => resolve(request.result);
      request.onerror = () => reject(request.error || new Error(t('Could not open the music library.')));
    }).catch((error) => { musicDbPromise = null; throw error; });
  }
  return musicDbPromise;
}

function idbRequest(request) {
  return new Promise((resolve, reject) => {
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error || new Error(t('Storage request failed.')));
  });
}

async function libraryList() {
  const db = await musicDb();
  const items = await idbRequest(db.transaction('tracks', 'readonly').objectStore('tracks').getAll());
  return items.sort((a, b) => a.addedAt - b.addedAt);
}

async function libraryGetBlob(id) {
  const db = await musicDb();
  return idbRequest(db.transaction('blobs', 'readonly').objectStore('blobs').get(id));
}

async function libraryAdd(file, duration) {
  const db = await musicDb();
  const meta = {
    id: musicNewId(),
    name: file.name.replace(/\.[^.]+$/, '').replace(/_/g, ' ').trim() || file.name,
    fileName: file.name,
    size: file.size,
    type: file.type,
    duration,
    addedAt: Date.now()
  };
  await new Promise((resolve, reject) => {
    const transaction = db.transaction(['tracks', 'blobs'], 'readwrite');
    transaction.objectStore('tracks').put(meta);
    transaction.objectStore('blobs').put(file, meta.id);
    transaction.oncomplete = () => resolve();
    transaction.onerror = () => reject(transaction.error || new Error(t('Could not save the file.')));
    transaction.onabort = () => reject(transaction.error || new Error(t('Not enough storage space.')));
  });
  return meta;
}

async function libraryRemove(id) {
  const db = await musicDb();
  await new Promise((resolve, reject) => {
    const transaction = db.transaction(['tracks', 'blobs'], 'readwrite');
    transaction.objectStore('tracks').delete(id);
    transaction.objectStore('blobs').delete(id);
    transaction.oncomplete = () => resolve();
    transaction.onerror = () => reject(transaction.error || new Error(t('Could not delete the file.')));
    transaction.onabort = () => reject(transaction.error || new Error(t('Could not delete the file.')));
  });
}

// Resolves with the duration in seconds, 0 when unknown, or -1 when the device cannot decode the file.
function probeAudioDuration(file) {
  return new Promise((resolve) => {
    const url = URL.createObjectURL(file);
    const probe = new Audio();
    let timer = null;
    const finish = (value) => {
      clearTimeout(timer);
      probe.removeAttribute('src');
      try { probe.load(); } catch { /* Best effort cleanup. */ }
      URL.revokeObjectURL(url);
      resolve(value);
    };
    timer = setTimeout(() => finish(0), 6000);
    probe.preload = 'metadata';
    probe.addEventListener('loadedmetadata', () => finish(Number.isFinite(probe.duration) ? probe.duration : 0), { once: true });
    probe.addEventListener('error', () => finish(-1), { once: true });
    probe.src = url;
  });
}

// ---------- output elements and remote music (every participant) ----------

function musicCreateOutput(stream, { muted = false } = {}) {
  const audio = document.createElement('audio');
  audio.autoplay = true;
  audio.muted = muted;
  audio.srcObject = stream;
  audio.setAttribute('aria-hidden', 'true');
  remoteAudioContainer.append(audio);
  if (!muted) {
    musicOutputElements.add(audio);
    if (typeof audio.setSinkId === 'function' && selectedSpeakerId) {
      Promise.resolve(audio.setSinkId(selectedSpeakerId)).catch((error) => logPc(`music speaker restore failed error=${error?.message || 'unavailable'}`));
    }
  }
  audio.play().catch(() => {});
  return audio;
}

function musicRemoveOutput(audio) {
  if (!audio) return;
  musicOutputElements.delete(audio);
  audio.pause();
  audio.srcObject = null;
  audio.remove();
}

const musicListen = { ctx: null, gain: null, fx: null, dest: null, el: null, sources: new Map() };

// Android app: Web Audio plays straight to the device. The detour "MediaStreamDestination -> <audio>" puts the music
// on a second audio clock, which on phones shows up as pitch changes and micro-pauses. Other platforms (and a chosen
// speaker, which only an <audio> element can target) keep the element path.
// Chrome-type browsers on a computer also use the direct path: through the <audio> element the music could sound
// "like over the phone" (only loud parts audible) while the microphone is open. The Windows app keeps the element path.
// To compare by hand: localStorage.setItem('socialka-music-output', 'element' | 'direct'), then reload (remove the key for the default).
function musicDirectOutput() {
  try {
    if (selectedSpeakerId) return false;
    let preference = '';
    try { preference = localStorage.getItem('socialka-music-output') || ''; } catch { /* Storage is optional. */ }
    if (preference === 'element') return false;
    if (preference === 'direct') return true;
    if (isNativeApp()) return /android/i.test(navigator.userAgent);
    return /Chrome\//.test(navigator.userAgent) && !window.socialkaDesktop;
  } catch { return false; }
}

function musicDestroyListenGraph() {
  for (const peerId of Array.from(musicListen.sources.keys())) musicRemoveRemote(peerId);
  try { musicListen.gain?.disconnect(); } catch { /* Already disconnected. */ }
  musicListen.fx?.destroy();
  musicRemoveOutput(musicListen.el);
  musicListen.ctx = null;
  musicListen.gain = null;
  musicListen.fx = null;
  musicListen.dest = null;
  musicListen.el = null;
}

function musicEnsureListenGraph() {
  const ctx = audioContext;
  if (!ctx || ctx.state === 'closed') return null;
  if (musicListen.ctx === ctx && musicListen.gain) return musicListen;
  musicDestroyListenGraph();
  const gain = ctx.createGain();
  gain.gain.value = musicGainFromSlider(musicVolume);
  const direct = musicDirectOutput();
  const dest = direct ? null : ctx.createMediaStreamDestination();
  gain.connect(direct ? ctx.destination : dest);
  // Remote music goes through the listener's own effect first, then the volume.
  const fx = createMusicFx(ctx);
  fx.output.connect(gain);
  fx.setPreset(musicFxPreset);
  musicListen.ctx = ctx;
  musicListen.gain = gain;
  musicListen.fx = fx;
  musicListen.dest = dest;
  musicListen.el = direct ? null : musicCreateOutput(dest.stream);
  logPc(`music listen output=${direct ? 'direct' : 'element'}`);
  return musicListen;
}

// Called from createPeerConnection's ontrack for the music transceiver of a peer.
function musicHandleRemoteTrack(peerId, event) {
  musicRemoveRemote(peerId);
  const tag = String(peerId).slice(0, 12);
  try {
    void resumeSharedAudioContext();
    const listen = musicEnsureListenGraph();
    if (!listen) { logPc(`music remote track ignored peer=${tag} reason=no audio context`); return; }
    const stream = new MediaStream([event.track]);
    // Chrome only delivers remote WebRTC audio into Web Audio when the stream is also attached to a media element.
    const keepAlive = musicCreateOutput(stream, { muted: true });
    const node = audioContext.createMediaStreamSource(stream);
    node.connect(listen.fx.input);
    musicListen.sources.set(peerId, { node, keepAlive });
    event.track.addEventListener('mute', () => logPc(`music track mute peer=${tag}`));
    event.track.addEventListener('unmute', () => logPc(`music track unmute peer=${tag}`));
    logPc(`music remote track ready peer=${tag} mid=${event.transceiver?.mid ?? '?'}`);
  } catch (error) {
    logPc(`music remote track failed peer=${tag} error=${error?.message || 'unknown error'}`);
  }
}

function musicRemoveRemote(peerId) {
  const source = musicListen.sources.get(peerId);
  if (!source) return;
  musicListen.sources.delete(peerId);
  try { source.node.disconnect(); } catch { /* Already disconnected. */ }
  musicRemoveOutput(source.keepAlive);
}

function musicClearAllRemote() {
  for (const peerId of Array.from(musicListen.sources.keys())) musicRemoveRemote(peerId);
}

function musicApplyVolume() {
  const value = musicGainFromSlider(musicVolume);
  for (const [gain, ctx] of [[musicListen.gain, musicListen.ctx], [playerState.graph?.monitorGain, playerState.graph?.ctx]]) {
    if (gain && ctx) gain.gain.setTargetAtTime(value, ctx.currentTime, 0.02);
  }
}

function musicApplyFx() {
  musicListen.fx?.setPreset(musicFxPreset);
  playerState.graph?.monitorFx?.setPreset(musicFxPreset);
}

function musicApplySendLevel() {
  const graph = playerState.graph;
  if (graph) graph.sendGain.gain.setTargetAtTime(musicGainFromSlider(musicSendLevel), graph.ctx.currentTime, 0.02);
}

function musicOnPageResume() {
  for (const audio of musicOutputElements) audio.play().catch(() => {});
}

// Voice diagnostics must not be polluted by the music transceiver, so stats for the music
// sender/receiver are removed from the report that app.js reads.
async function getVoiceStats(connection) {
  const report = await connection.getStats();
  const parts = peerParts.get(connection);
  if (!parts?.music) return report;
  const excluded = new Set();
  // The sound of a shared screen travels on its own audio transceiver and must not count as voice either.
  const targets = [parts.music.receiver, parts.music.sender, ...screenAudioStatsTargets(connection)];
  for (const target of targets) {
    try {
      const sub = await target.getStats();
      for (const [id, stat] of sub) if (/rtp$/.test(stat.type)) excluded.add(id);
    } catch { /* Stats are best effort. */ }
  }
  return excluded.size ? new Map(Array.from(report).filter(([id]) => !excluded.has(id))) : report;
}

const musicPreviousBytes = new Map();

// One debug line per peer while music flows, so music quality problems can be diagnosed like voice ones.
async function musicDiagnostics(peerId, connection) {
  const parts = peerParts.get(connection);
  if (!parts?.music) return;
  try {
    const fields = [];
    for (const [, stat] of await parts.music.receiver.getStats()) {
      if (stat.type !== 'inbound-rtp' || !(stat.packetsReceived > 0)) continue;
      const bufferMs = stat.jitterBufferEmittedCount > 0 ? stat.jitterBufferDelay / stat.jitterBufferEmittedCount * 1000 : undefined;
      const concealed = stat.totalSamplesReceived > 0 ? stat.concealedSamples / stat.totalSamplesReceived * 100 : undefined;
      fields.push(`inbound{lost=${stat.packetsLost ?? '?'} jitterMs=${Number.isFinite(stat.jitter) ? (stat.jitter * 1000).toFixed(1) : '?'} bufferMs=${Number.isFinite(bufferMs) ? bufferMs.toFixed(0) : '?'} concealedPct=${Number.isFinite(concealed) ? concealed.toFixed(1) : '?'}}`);
    }
    for (const [, stat] of await parts.music.sender.getStats()) {
      if (stat.type !== 'outbound-rtp' || !(stat.bytesSent > 0)) continue;
      const key = `${peerId}:${stat.id}`;
      const previous = musicPreviousBytes.get(key);
      musicPreviousBytes.set(key, { bytes: stat.bytesSent, at: stat.timestamp });
      const kbps = previous && stat.timestamp > previous.at ? ((stat.bytesSent - previous.bytes) * 8) / (stat.timestamp - previous.at) : undefined;
      fields.push(`outbound{bitrateKbps=${Number.isFinite(kbps) ? kbps.toFixed(0) : '?'}}`);
    }
    if (fields.length) logPc(`music diagnostics peer=${String(peerId).slice(0, 12)} ${fields.join(' ')}`);
  } catch { /* Stats are best effort. */ }
}

// ---------- player side: this device plays the tracks it owns ----------

// Tiny silent clip used to "unlock" the audio element with a tap (iOS needs a user gesture once per element).
const MUSIC_SILENT_WAV = 'data:audio/wav;base64,UklGRiQAAABXQVZFZm10IBAAAAABAAEARKwAAIhYAQACABAAZGF0YQAAAAA=';

const playerState = {
  active: false,      // this device holds the current track and its audio is attached to the peer connections
  graph: null,
  itemId: '',         // queue item id currently loaded in the element
  library: new Map(), // this device's files (trackId -> meta)
  loadToken: 0,
  broadcastTimer: null,
  seeking: false,
  kind: 'file',       // 'file' (a track from this device's library) or 'pc' (live computer sound)
  pc: null,           // captured computer/tab sound: { stream, track, source, connected, pendingUntil }
  needsTap: false,    // the browser blocked playback without a tap
  primed: false,
  priming: false
};

function playerEnsureGraph() {
  const ctx = audioContext;
  if (!ctx || ctx.state === 'closed') throw new Error(t('The audio engine is not ready yet. Try again in a moment.'));
  const existing = playerState.graph;
  if (existing && existing.ctx === ctx) return existing;
  if (existing) playerDestroyGraph();
  const el = new Audio();
  el.preload = 'auto';
  const source = ctx.createMediaElementSource(el);
  const sendGain = ctx.createGain();
  sendGain.gain.value = musicGainFromSlider(musicSendLevel);
  const sendDest = ctx.createMediaStreamDestination();
  const monitorGain = ctx.createGain();
  monitorGain.gain.value = musicGainFromSlider(musicVolume);
  const directMonitor = musicDirectOutput();
  const monitorDest = directMonitor ? null : ctx.createMediaStreamDestination();
  source.connect(sendGain);
  sendGain.connect(sendDest);
  // The person hears their own track through the same effect as everybody else hears it; the send path stays clean.
  const monitorFx = createMusicFx(ctx);
  monitorFx.setPreset(musicFxPreset);
  source.connect(monitorFx.input);
  monitorFx.output.connect(monitorGain);
  monitorGain.connect(directMonitor ? ctx.destination : monitorDest);
  const monitorEl = directMonitor ? null : musicCreateOutput(monitorDest.stream);
  const track = sendDest.stream.getAudioTracks()[0];
  try { track.contentHint = 'music'; } catch { /* contentHint is optional. */ }
  const graph = { ctx, el, source, sendGain, sendDest, monitorGain, monitorFx, monitorDest, monitorEl, track, objectUrl: '' };
  playerState.graph = graph;
  playerBindElement(el);
  if (playerState.active) playerAttachAll();
  return graph;
}

function playerDestroyGraph() {
  const graph = playerState.graph;
  if (!graph) return;
  playerState.graph = null;
  try { graph.el.pause(); } catch { /* Element may be gone. */ }
  graph.el.removeAttribute('src');
  try { graph.el.load(); } catch { /* Best effort cleanup. */ }
  if (graph.objectUrl) URL.revokeObjectURL(graph.objectUrl);
  for (const node of [graph.source, graph.sendGain, graph.sendDest, graph.monitorGain, graph.monitorDest].filter(Boolean)) {
    try { node.disconnect(); } catch { /* Already disconnected. */ }
  }
  graph.monitorFx?.destroy();
  try { graph.track.stop(); } catch { /* Already stopped. */ }
  musicRemoveOutput(graph.monitorEl);
}

function playerSetSenderTrack(connection, track) {
  const parts = peerParts.get(connection);
  if (!parts?.music) return;
  parts.music.sender.replaceTrack(track)
    .then(() => { if (track) void applyAudioBitrate(connection); })
    .catch((error) => logPc(`music sender replaceTrack failed error=${error?.message || 'unknown error'}`));
}

function playerAttachAll(track = playerState.graph?.track || null) {
  for (const connection of peerConnections.values()) playerSetSenderTrack(connection, track);
}

// Called once a peer connection has its music transceiver, so peers that join (or reconnect) later get the music track too.
function musicOnTransceiversReady(connection) {
  if (playerState.active && playerState.graph) playerSetSenderTrack(connection, playerState.graph.track);
}

// ---------- computer sound (kind 'pc'): Electron loopback on Windows, or "share tab audio" in Chrome/Edge ----------

function pcSupported() {
  if (typeof isNativeApp === 'function' && isNativeApp()) return false;
  if (/Android|iPhone|iPad|iPod/i.test(navigator.userAgent)) return false;
  return Boolean(navigator.mediaDevices?.getDisplayMedia);
}

function pcInDesktopApp() { return typeof isDesktopApp === 'function' && isDesktopApp(); }

function pcConnect(graph = playerState.graph) {
  const pc = playerState.pc;
  if (!pc || !graph || pc.track.readyState !== 'live') return;
  if (pc.connected && pc.source && pc.source.context === graph.ctx) return;
  pcDisconnect();
  try {
    pc.source = graph.ctx.createMediaStreamSource(new MediaStream([pc.track]));
    // Only to the send path: the person already hears this sound from their own computer.
    pc.source.connect(graph.sendGain);
    pc.connected = true;
  } catch (error) {
    pc.source = null;
    pc.connected = false;
    logPc(`music pc connect failed error=${error?.message || 'unknown error'}`);
  }
}

function pcDisconnect() {
  const pc = playerState.pc;
  if (!pc) return;
  if (pc.source) { try { pc.source.disconnect(); } catch { /* Already disconnected. */ } }
  pc.source = null;
  pc.connected = false;
}

function pcRelease() {
  const pc = playerState.pc;
  if (!pc) return;
  pcDisconnect();
  playerState.pc = null;
  for (const track of pc.stream.getTracks()) {
    track.onended = null;
    try { track.stop(); } catch { /* Already stopped. */ }
  }
}

// The capture can end by itself (the browser's "Stop sharing" button): drop the queue entries that depended on it.
function pcOnEnded() {
  if (!playerState.pc) return;
  logPc('music pc capture ended');
  pcRelease();
  if (playerState.kind === 'pc') { playerState.itemId = ''; playerState.kind = 'file'; }
  for (const item of music.queue) {
    if (item.kind === 'pc' && item.ownerId && item.ownerId === localPeerId) musicSendQuiet({ type: 'music-cmd', action: 'remove', itemId: item.id });
  }
  musicSetStatus(t('Computer sound sharing stopped.'), true);
  renderMusic();
}

function pcVersionWarning() {
  if (!pcInDesktopApp() || !window.socialkaDesktop.getInfo) return;
  window.socialkaDesktop.getInfo().then((info) => {
    const [major, minor] = String(info?.electron || '').split('.').map(Number);
    logPc(`desktop electron=${info?.electron || '?'}`);
    if (major < 43 || (major === 43 && minor < 4)) {
      musicSetStatus(t('This app uses Electron {v}. Older than 43.4 cannot exclude the call from the shared sound, so others may hear their own voices back. Update Electron.', { v: info.electron }), true);
    }
  }).catch(() => {});
}

async function pcCapture() {
  if (playerState.pc && playerState.pc.track.readyState === 'live') return playerState.pc;
  if (playerState.pc) pcRelease();
  const devices = navigator.mediaDevices;
  let stream;
  const wanted = { video: { frameRate: { max: 1 }, width: { max: 320 }, height: { max: 240 } }, audio: { restrictOwnAudio: true, echoCancellation: false, noiseSuppression: false, autoGainControl: false } };
  try {
    stream = await devices.getDisplayMedia(wanted);
  } catch (error) {
    if (error?.name === 'NotAllowedError' || error?.name === 'AbortError') return null;
    if (error?.name !== 'TypeError' && error?.name !== 'OverconstrainedError') throw error;
    try { stream = await devices.getDisplayMedia({ video: true, audio: true }); } catch (second) {
      if (second?.name === 'NotAllowedError' || second?.name === 'AbortError') return null;
      throw second;
    }
  }
  const track = stream.getAudioTracks()[0];
  if (!track) {
    for (const each of stream.getTracks()) each.stop();
    throw new Error(t('No sound was shared. Pick a tab and tick “Share tab audio”.'));
  }
  try { track.contentHint = 'music'; } catch { /* contentHint is optional. */ }
  const pc = { stream, track, source: null, connected: false, pendingUntil: 0 };
  track.onended = pcOnEnded;
  playerState.pc = pc;
  logPc(`music pc capture started label=${JSON.stringify(track.label || '')}`);
  return pc;
}

async function musicAddPcSound() {
  if (!roomCode) return;
  if (music.queue.some((item) => item.kind === 'pc' && item.ownerId === localPeerId)) {
    musicSetStatus(t('Your computer sound is already in the queue.'), true);
    return;
  }
  if (pcInDesktopApp() && window.socialkaDesktop.platform !== 'win32') {
    musicSetStatus(t('Computer sound capture works only in the Windows app.'), true);
    return;
  }
  musicPcButton.disabled = true;
  try {
    await resumeSharedAudioContext();
    const pc = await pcCapture();
    if (!pc) { musicSetStatus(t('Sharing was cancelled.')); return; }
    pc.pendingUntil = Date.now() + 8000;
    musicSendQuiet({ type: 'music-add', kind: 'pc', title: t('Computer sound'), duration: 0, playNow: musicCanControl() && !music.currentId });
    pcVersionWarning();
  } catch (error) {
    musicSetStatus(error?.message || t('Could not capture the computer sound.'), true);
    logPc(`music pc capture failed error=${error?.name || ''} ${error?.message || ''}`);
  } finally {
    musicPcButton.disabled = false;
  }
}

// The server asked this device to play its computer sound (music-load with kind 'pc').
function musicLoadPc(message, graph) {
  const itemId = message.itemId;
  const pc = playerState.pc;
  if (!pc || pc.track.readyState !== 'live') {
    musicSetStatus(t('Computer sound is not being shared on this device.'), true);
    musicSendQuiet({ type: 'music-error', itemId });
    return;
  }
  const el = graph.el;
  playerState.loadToken += 1;
  try { el.pause(); } catch { /* Element may be gone. */ }
  el.removeAttribute('src');
  try { el.load(); } catch { /* Best effort cleanup. */ }
  if (graph.objectUrl) { URL.revokeObjectURL(graph.objectUrl); graph.objectUrl = ''; }
  playerState.itemId = itemId;
  playerState.kind = 'pc';
  playerState.needsTap = false;
  if (!message.resume) { if (message.autoplay === true) pcConnect(graph); else pcDisconnect(); }
  logPc(`music pc loaded item=${itemId.slice(0, 8)} autoplay=${message.autoplay === true}`);
  renderMusic();
  playerBroadcastNow();
}

function playerBindElement(el) {
  const changed = () => { if (!playerState.itemId) return; renderMusic(); playerScheduleBroadcast(); };
  el.addEventListener('play', changed);
  el.addEventListener('pause', changed);
  el.addEventListener('seeked', changed);
  el.addEventListener('loadedmetadata', changed);
  el.addEventListener('durationchange', () => { if (playerState.itemId) renderMusic(); });
  el.addEventListener('timeupdate', () => renderMusicProgress());
  el.addEventListener('ended', () => {
    if (!playerState.itemId || playerState.priming) return;
    musicSendQuiet({ type: 'music-ended', itemId: playerState.itemId });
  });
  el.addEventListener('error', () => {
    if (!playerState.itemId || (!el.currentSrc && !el.getAttribute('src'))) return;
    const title = musicCurrentItem()?.title || t('This file');
    musicSetStatus(t('{name} could not be played on this device.', { name: title }), true);
    logPc(`music element error code=${el.error?.code ?? '?'} message=${JSON.stringify(el.error?.message || '')}`);
    musicSendQuiet({ type: 'music-error', itemId: playerState.itemId });
  });
}

// Called from a tap inside the music panel: unlocks the (single, reused) audio element for later remote-started playback.
function playerPrime() {
  if (playerState.primed || playerState.itemId || !playerState.library.size) return;
  let graph;
  try { graph = playerEnsureGraph(); } catch { return; }
  playerState.primed = true;
  playerState.priming = true;
  const el = graph.el;
  const finish = () => {
    playerState.priming = false;
    if (!playerState.itemId) {
      el.removeAttribute('src');
      try { el.load(); } catch { /* Best effort cleanup. */ }
    }
  };
  el.src = MUSIC_SILENT_WAV;
  el.play().then(finish, finish);
}

function playerBuildState() {
  if (playerState.kind === 'pc') return { itemId: playerState.itemId, playing: Boolean(playerState.pc?.connected), position: 0, duration: 0 };
  const el = playerState.graph?.el;
  return {
    itemId: playerState.itemId,
    playing: Boolean(el && !el.paused && !el.ended),
    position: el ? el.currentTime || 0 : 0,
    duration: el && Number.isFinite(el.duration) ? el.duration : 0
  };
}

function playerBroadcastNow() {
  clearTimeout(playerState.broadcastTimer);
  if (!playerState.active || !playerState.itemId) return;
  musicSendQuiet({ type: 'music-state', ...playerBuildState() });
}

// Coalesce bursts of events (load, play, seeked) into one trailing update.
function playerScheduleBroadcast() {
  if (!playerState.active || !playerState.itemId) return;
  clearTimeout(playerState.broadcastTimer);
  playerState.broadcastTimer = setTimeout(playerBroadcastNow, 200);
}

async function playerPlay() {
  const el = playerState.graph?.el;
  if (!el || !playerState.itemId) return;
  await resumeSharedAudioContext();
  try {
    await el.play();
    playerState.needsTap = false;
  } catch (error) {
    if (error?.name === 'AbortError') return;
    playerState.needsTap = true;
    musicSetStatus(t('Your device needs a tap to start the music.'), true);
  }
  renderMusic();
}

// The server asked this device to load one of its tracks (music-load).
async function musicOnLoad(message) {
  const itemId = typeof message.itemId === 'string' ? message.itemId : '';
  const trackId = typeof message.trackId === 'string' ? message.trackId : '';
  if (!itemId || !trackId) return;
  let graph;
  try {
    playerState.active = true;
    graph = playerEnsureGraph();
    playerAttachAll();
  } catch (error) {
    musicSetStatus(error.message || t('Could not start the music engine.'), true);
    logPc(`music engine failed error=${error?.message || 'unknown error'}`);
    musicSendQuiet({ type: 'music-error', itemId });
    return;
  }
  if (message.kind === 'pc') { musicLoadPc(message, graph); return; }
  pcDisconnect();
  playerState.kind = 'file';
  const el = graph.el;
  // Same track already loaded (the signaling connection was only restored): keep playing, just report.
  if (message.resume && playerState.itemId === itemId && el.getAttribute('src')) {
    if (el.ended) musicSendQuiet({ type: 'music-ended', itemId });
    else playerBroadcastNow();
    return;
  }
  const token = ++playerState.loadToken;
  let blob = null;
  try { blob = await libraryGetBlob(trackId); } catch (error) {
    musicSetStatus(error.message || t('Could not read the file.'), true);
  }
  if (token !== playerState.loadToken || !playerState.active) return;
  if (!blob) {
    const title = music.queue.find((item) => item.id === itemId)?.title || t('This file');
    musicSetStatus(t('{name} is missing from the library.', { name: title }), true);
    musicSendQuiet({ type: 'music-error', itemId });
    return;
  }
  playerState.priming = false;
  if (graph.objectUrl) URL.revokeObjectURL(graph.objectUrl);
  graph.objectUrl = URL.createObjectURL(blob);
  playerState.itemId = itemId;
  playerState.needsTap = false;
  const startAt = Number(message.position) > 0 ? Number(message.position) : 0;
  if (startAt > 0) el.addEventListener('loadedmetadata', () => { try { el.currentTime = startAt; } catch { /* Seeking is best effort. */ } }, { once: true });
  el.src = graph.objectUrl;
  logPc(`music track loaded item=${itemId.slice(0, 8)} autoplay=${message.autoplay === true}`);
  renderMusic();
  if (message.autoplay === true) await playerPlay();
  playerScheduleBroadcast();
}

// Release the music track (the queue moved on to another owner's track, or the queue was cleared).
function playerStop() {
  playerState.active = false;
  playerState.loadToken += 1;
  clearTimeout(playerState.broadcastTimer);
  playerState.needsTap = false;
  playerState.seeking = false;
  playerAttachAll(null);
  pcDisconnect();
  playerState.kind = 'file';
  const graph = playerState.graph;
  if (graph) {
    try { graph.el.pause(); } catch { /* Element may be gone. */ }
    graph.el.removeAttribute('src');
    try { graph.el.load(); } catch { /* Best effort cleanup. */ }
    if (graph.objectUrl) URL.revokeObjectURL(graph.objectUrl);
    graph.objectUrl = '';
  }
  playerState.itemId = '';
}

function musicOnStop() {
  if (!playerState.active && !playerState.itemId) return;
  logPc('music stop');
  playerStop();
  renderMusic();
}

async function musicOnControl(message) {
  const el = playerState.graph?.el;
  if (!playerState.active || !el || !playerState.itemId) return;
  if (playerState.kind === 'pc') {
    if (message.op === 'pause') pcDisconnect();
    else if (message.op === 'resume') { await resumeSharedAudioContext(); pcConnect(); }
    playerBroadcastNow();
    renderMusic();
    return;
  }
  if (message.op === 'pause') el.pause();
  else if (message.op === 'resume') {
    if (el.ended) el.currentTime = 0;
    await playerPlay();
  } else if (message.op === 'seek' && Number.isFinite(message.position)) {
    el.currentTime = Math.max(0, message.position);
  }
}

function musicOnNotice(message) {
  if (message.code === 'track-failed') {
    const text = t('{title} could not be played and was skipped.', message.params || { title: t('This file') });
    musicSetStatus(text, true);
    if (typeof showRoomToast === 'function') showRoomToast(text);
  }
}

// ---------- my files (IndexedDB library on this device) ----------

async function playerRefreshLibrary() {
  try {
    const items = await libraryList();
    playerState.library = new Map(items.map((item) => [item.id, item]));
  } catch (error) {
    musicSetStatus(error.message || t('Could not open the music library.'), true);
  }
  renderLibrary();
}

async function playerDeleteFromLibrary(id) {
  try {
    await libraryRemove(id);
  } catch (error) {
    musicSetStatus(error.message || t('Could not delete the file.'), true);
    return;
  }
  playerState.library.delete(id);
  for (const item of music.queue) {
    if (item.trackId === id && item.ownerId && item.ownerId === localPeerId) musicSendQuiet({ type: 'music-cmd', action: 'remove', itemId: item.id });
  }
  renderLibrary();
}

async function playerAddFiles(fileList) {
  const files = Array.from(fileList || []);
  if (!files.length) return;
  musicAddButton.disabled = true;
  let added = 0;
  const problems = [];
  try {
    try { await navigator.storage?.persist?.(); } catch { /* Persistence is a best-effort hint. */ }
    for (let i = 0; i < files.length; i += 1) {
      const file = files[i];
      musicSetStatus(t('Adding {i} of {n}: {name}', { i: i + 1, n: files.length, name: file.name }));
      if (!(file.type.startsWith('audio/') || MUSIC_FILE_EXTENSIONS.test(file.name))) { problems.push(`${file.name}: ${t('not an audio file')}`); continue; }
      const duration = await probeAudioDuration(file);
      if (duration < 0) { problems.push(`${file.name}: ${t('this device cannot play this format')}`); continue; }
      try {
        const meta = await libraryAdd(file, duration);
        playerState.library.set(meta.id, meta);
        added += 1;
        renderLibrary();
      } catch (error) {
        problems.push(`${file.name}: ${error?.name === 'QuotaExceededError' ? t('not enough storage space') : (error?.message || t('could not be saved'))}`);
      }
    }
  } finally {
    musicAddButton.disabled = false;
    musicFileInput.value = '';
  }
  const summary = t('Files added: {added} of {n}.', { added, n: files.length });
  musicSetStatus(problems.length ? `${summary} ${problems.join('; ')}` : summary, problems.length > 0);
}

// ---------- commands (anyone may add; controllers do the rest) ----------

function musicEnqueue(meta, playNow = false) {
  playerPrime();
  musicSendQuiet({ type: 'music-add', trackId: meta.id, title: meta.name, duration: meta.duration > 0 ? meta.duration : 0, playNow: playNow && musicCanControl() });
}

function musicCommand(action, extra = {}) {
  playerPrime();
  musicSendQuiet({ type: 'music-cmd', action, ...extra });
}

// ---------- room state (every participant) ----------

function musicApplyRoomMusic(info) {
  const next = info && typeof info === 'object' ? info : {};
  const wasPlayerBadge = music.playerId + String(music.playing);
  music.controlMode = next.controlMode === 'all' ? 'all' : 'host';
  music.queue = Array.isArray(next.queue) ? next.queue : [];
  music.currentId = next.currentId || null;
  music.playerId = next.playerId || null;
  music.playing = next.playing === true;
  music.position = Number(next.position) || 0;
  music.duration = Number(next.duration) || 0;
  music.receivedAt = performance.now();
  // The server moved the music to somebody else (or cleared it): let go of our copy.
  if (playerState.active && (!music.currentId || music.playerId !== localPeerId)) playerStop();
  // Computer sound is only captured while one of my entries for it is in the queue.
  if (playerState.pc && Date.now() > playerState.pc.pendingUntil && !music.queue.some((item) => item.kind === 'pc' && item.ownerId === localPeerId)) pcRelease();
  renderMusic();
  renderQueue();
  if (wasPlayerBadge !== music.playerId + String(music.playing)) renderParticipants();
}

// Position/playing updates relayed from the device that plays the current track.
function musicApplyState(state) {
  if (!state || typeof state !== 'object' || isLocalPlayer() || state.itemId !== music.currentId) return;
  const badgeChanged = music.playing !== (state.playing === true);
  music.playing = state.playing === true;
  music.position = Number(state.position) || 0;
  if (Number(state.duration) > 0) music.duration = Number(state.duration);
  music.receivedAt = performance.now();
  renderMusic();
  if (badgeChanged) renderParticipants();
}

function musicResetForCall() {
  playerStop();
  pcRelease();
  playerDestroyGraph();
  playerState.primed = false;
  playerState.priming = false;
  musicClearAllRemote();
  music.controlMode = 'host';
  music.queue = [];
  music.currentId = null;
  music.playerId = null;
  music.playing = false;
  music.position = 0;
  music.duration = 0;
  musicPreviousBytes.clear();
  renderMusic();
  renderQueue();
}

function musicCurrentState() {
  const item = musicCurrentItem();
  if (!item) return null;
  let playing = music.playing;
  let position = music.position || 0;
  let duration = music.duration || item.duration || 0;
  const el = playerState.graph?.el;
  if (item.kind === 'pc') {
    if (isLocalPlayer() && playerState.itemId === item.id) playing = Boolean(playerState.pc?.connected);
    return { item, playing, position: 0, duration: 0, live: true };
  }
  if (isLocalPlayer() && el && playerState.itemId === item.id) {
    // The playing device knows its own position best.
    playing = !el.paused && !el.ended;
    position = el.currentTime || 0;
    if (Number.isFinite(el.duration) && el.duration > 0) duration = el.duration;
  } else if (playing) position += (performance.now() - music.receivedAt) / 1000;
  if (duration > 0) position = Math.min(position, duration);
  return { item, playing, position, duration };
}

// ---------- rendering ----------

function renderMusicProgress() {
  if (!musicPanel || !roomCode || document.hidden || !musicPanel.open) return;
  const state = musicCurrentState();
  const duration = state?.duration || 0;
  const position = state?.position || 0;
  if (state?.live) {
    musicProgressFill.style.width = state.playing ? '100%' : '0%';
    musicTime.textContent = t('Live');
    if (!playerState.seeking) { musicSeek.max = '0'; musicSeek.value = '0'; paintRange(musicSeek); }
    return;
  }
  musicProgressFill.style.width = duration > 0 ? `${Math.min(100, position / duration * 100)}%` : '0%';
  musicTime.textContent = `${musicFormatTime(position)} / ${duration > 0 ? musicFormatTime(duration) : '--:--'}`;
  if (!playerState.seeking) {
    musicSeek.max = String(Math.max(0, Math.floor(duration)));
    musicSeek.value = String(Math.floor(position));
    paintRange(musicSeek);
  }
}

function renderMusic() {
  if (!musicPanel) return;
  const controller = musicCanControl();
  const state = musicCurrentState();
  const item = state?.item || null;

  if (music.controlMode === 'all') musicInfoLine.textContent = t('Everyone can control the music. Everyone adds tracks from their own device.');
  else if (musicIsHost()) musicInfoLine.textContent = t('You control the music. Everyone adds tracks from their own device.');
  else musicInfoLine.textContent = t('The host controls the music. You can add tracks from your own device.');

  musicControlRow.hidden = !musicIsHost();
  musicControlMode.value = music.controlMode;
  musicControls.hidden = !controller;
  musicTapStart.hidden = !(playerState.needsTap && playerState.active);

  if (musicPcSection) {
    musicPcSection.hidden = !pcSupported();
    musicPcHint.hidden = musicPcSection.hidden;
    musicPcHint.textContent = pcInDesktopApp()
      ? t('Plays everything this computer plays, except the call itself. Everyone hears it through the music track.')
      : t('Pick a tab and tick “Share tab audio” (Chrome or Edge on a computer). Everyone hears it through the music track.');
  }

  musicNow.hidden = !item;
  if (item) {
    musicTitle.textContent = item.title;
    const bits = [t(state.playing ? 'Playing' : 'Paused')];
    if (music.queue.length > 1) bits.push(t('track {a} of {b}', { a: music.queue.indexOf(item) + 1, b: music.queue.length }));
    bits.push(t('from {name}', { name: item.ownerName || t('Someone') }));
    if (!item.available) bits.push(t('Not available right now'));
    musicMeta.textContent = bits.join(' · ');
  }

  if (!music.queue.length) musicSummaryStatus.textContent = t('Queue is empty');
  else if (item) musicSummaryStatus.textContent = t(state.playing ? 'Playing: {title}' : 'Paused: {title}', { title: item.title });
  else musicSummaryStatus.textContent = t('Queue: {tracks}', { tracks: tn('tracks', music.queue.length) });

  if (controller) {
    musicPlayButton.textContent = t(state?.playing ? 'Pause' : 'Play');
    musicSeek.disabled = !item || !(state.duration > 0) || !item.available;
    musicClearQueueButton.hidden = music.queue.length === 0;
  } else musicClearQueueButton.hidden = true;
  renderMusicProgress();
}

function musicButton(label, className, onClick, ariaLabel) {
  const button = document.createElement('button');
  button.type = 'button';
  button.className = className;
  button.textContent = label;
  if (ariaLabel) button.setAttribute('aria-label', ariaLabel);
  button.addEventListener('click', onClick);
  return button;
}

function renderQueue() {
  if (!musicQueueList) return;
  musicQueueList.replaceChildren();
  if (!music.queue.length) {
    const empty = document.createElement('li');
    empty.className = 'music-empty';
    empty.textContent = t('The queue is empty. Add your own tracks from "My files" below.');
    musicQueueList.append(empty);
    return;
  }
  const controller = musicCanControl();
  music.queue.forEach((entry, position) => {
    const row = document.createElement('li');
    row.className = `music-row${entry.id === music.currentId ? ' is-current' : ''}${entry.available ? '' : ' is-unavailable'}`;
    const info = document.createElement('span');
    info.className = 'music-row-info';
    const name = document.createElement('span');
    name.className = 'music-row-name';
    name.textContent = `${position + 1}. ${entry.title}`;
    const detail = document.createElement('small');
    const bits = [t('from {name}', { name: entry.ownerName || t('Someone') })];
    if (entry.kind === 'pc') bits.push(t('Live'));
    else if (entry.duration > 0) bits.push(musicFormatTime(entry.duration));
    if (!entry.available) bits.push(t('Not available right now'));
    detail.textContent = bits.join(' · ');
    info.append(name, detail);
    const actions = document.createElement('span');
    actions.className = 'music-row-actions';
    if (controller) {
      if (entry.available) actions.append(musicButton('▶', 'music-row-action', () => musicCommand('play', { itemId: entry.id }), t('Play {name} now', { name: entry.title })));
      if (position > 0) actions.append(musicButton('▲', 'music-row-action', () => musicCommand('move', { itemId: entry.id, delta: -1 }), t('Move {name} up', { name: entry.title })));
      if (position < music.queue.length - 1) actions.append(musicButton('▼', 'music-row-action', () => musicCommand('move', { itemId: entry.id, delta: 1 }), t('Move {name} down', { name: entry.title })));
    }
    if (controller || (entry.ownerId && entry.ownerId === localPeerId)) {
      actions.append(musicButton('✕', 'music-row-action', () => musicCommand('remove', { itemId: entry.id }), t('Remove {name} from the queue', { name: entry.title })));
    }
    row.append(info, actions);
    musicQueueList.append(row);
  });
}

function renderLibrary() {
  if (!musicLibraryList) return;
  musicLibraryList.replaceChildren();
  const items = Array.from(playerState.library.values()).sort((a, b) => a.addedAt - b.addedAt);
  const total = items.reduce((sum, item) => sum + (item.size || 0), 0);
  musicLibraryInfo.textContent = items.length ? t('{files} · {size} stored on this device', { files: tn('files', items.length), size: musicFormatSize(total) }) : t('No files yet. Files stay on this device.');
  const controller = musicCanControl();
  for (const meta of items) {
    const item = document.createElement('div');
    item.className = 'music-row';
    const info = document.createElement('span');
    info.className = 'music-row-info';
    const name = document.createElement('span');
    name.className = 'music-row-name';
    name.textContent = meta.name;
    const detail = document.createElement('small');
    detail.textContent = `${meta.duration > 0 ? `${musicFormatTime(meta.duration)} · ` : ''}${musicFormatSize(meta.size || 0)}`;
    info.append(name, detail);
    const actions = document.createElement('span');
    actions.className = 'music-row-actions';
    if (controller) actions.append(musicButton(t('Play now'), 'music-row-action', () => musicEnqueue(meta, true), t('Play {name} now', { name: meta.name })));
    actions.append(
      musicButton(t('+ Queue'), 'music-row-action', () => musicEnqueue(meta, false), t('Add {name} to the queue', { name: meta.name })),
      musicButton(t('Delete'), 'music-row-action danger', () => { void playerDeleteFromLibrary(meta.id); }, t('Delete {name} from the library', { name: meta.name }))
    );
    item.append(info, actions);
    musicLibraryList.append(item);
  }
}

// ---------- wiring ----------

if (musicPanel) {
  musicVolumeInput.value = String(musicVolume);
  musicSendLevelInput.value = String(musicSendLevel);
  musicFxSelect.value = musicFxPreset;
  paintRange(musicVolumeInput);
  paintRange(musicSendLevelInput);

  // Any tap in the panel unlocks audio playback on this device for later, remotely started tracks.
  musicPanel.addEventListener('click', () => { void resumeSharedAudioContext(); playerPrime(); }, true);
  musicVolumeInput.addEventListener('input', () => {
    musicVolume = Number(musicVolumeInput.value);
    try { localStorage.setItem(MUSIC_VOLUME_KEY, String(musicVolume)); } catch { /* Storage is optional. */ }
    musicApplyVolume();
  });
  musicFxSelect.addEventListener('change', () => {
    musicFxPreset = musicFxNormalize(musicFxSelect.value);
    try { localStorage.setItem(MUSIC_FX_KEY, musicFxPreset); } catch { /* Storage is optional. */ }
    musicApplyFx();
  });
  musicSendLevelInput.addEventListener('input', () => {
    musicSendLevel = Number(musicSendLevelInput.value);
    try { localStorage.setItem(MUSIC_SEND_LEVEL_KEY, String(musicSendLevel)); } catch { /* Storage is optional. */ }
    musicApplySendLevel();
  });
  musicControlMode.addEventListener('change', () => musicSendQuiet({ type: 'music-control-mode', mode: musicControlMode.value }));
  musicTapStart.addEventListener('click', () => { void playerPlay(); });
  musicPlayButton.addEventListener('click', () => musicCommand(musicCurrentState()?.playing ? 'pause' : 'resume'));
  musicPrevButton.addEventListener('click', () => musicCommand('prev'));
  musicNextButton.addEventListener('click', () => musicCommand('next'));
  musicSeek.addEventListener('input', () => {
    playerState.seeking = true;
    musicTime.textContent = `${musicFormatTime(Number(musicSeek.value))} / ${musicFormatTime(Number(musicSeek.max))}`;
  });
  musicSeek.addEventListener('change', () => {
    musicCommand('seek', { position: Number(musicSeek.value) });
    playerState.seeking = false;
  });
  musicClearQueueButton.addEventListener('click', () => musicCommand('clear'));
  musicAddButton.addEventListener('click', () => musicFileInput.click());
  if (musicPcButton) musicPcButton.addEventListener('click', () => { void musicAddPcSound(); });
  musicFileInput.addEventListener('change', () => { void playerAddFiles(musicFileInput.files); });
  // Listeners see the position move between updates; the playing device reports its state regularly.
  setInterval(renderMusicProgress, 500);
  setInterval(playerBroadcastNow, MUSIC_STATE_INTERVAL_MS);
  renderMusic();
  renderQueue();
  void playerRefreshLibrary();
}
