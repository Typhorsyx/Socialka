// Stage 8a: background music player.
//
// One participant is the DJ. The DJ plays local files (stored in IndexedDB) through Web Audio
// into a MediaStreamDestination. That stream is sent on a dedicated second audio transceiver of
// every peer connection (see createPeerConnection in app.js), so music never mixes into the
// microphone track. Every listener plays that track through their own gain node, which is what
// the per-listener "Music volume" slider controls.
//
// This is a classic script loaded after app.js and shares its globals (socket, participants,
// peerConnections, peerParts, audioContext, logPc, ...).
'use strict';

const MUSIC_DB_NAME = 'socialka-music';
const MUSIC_STATE_INTERVAL_MS = 4000;
const MUSIC_FILE_EXTENSIONS = /\.(mp3|m4a|aac|ogg|oga|opus|wav|flac|weba|webm|mp4)$/i;
const MUSIC_QUEUE_KEY = 'socialka-music-queue';
const MUSIC_VOLUME_KEY = 'socialka-music-volume';
const MUSIC_SEND_LEVEL_KEY = 'socialka-music-send-level';

function musicById(id) { return document.getElementById(id); }

const musicPanel = musicById('music-panel');
const musicSummaryStatus = musicById('music-summary-status');
const musicDjLine = musicById('music-dj-line');
const musicClaimButton = musicById('music-claim-button');
const musicReleaseButton = musicById('music-release-button');
const musicNow = musicById('music-now');
const musicTitle = musicById('music-title');
const musicMeta = musicById('music-meta');
const musicProgressFill = musicById('music-progress-fill');
const musicTime = musicById('music-time');
const musicVolumeInput = musicById('music-volume');
const musicDjControls = musicById('music-dj-controls');
const musicPrevButton = musicById('music-prev');
const musicPlayButton = musicById('music-play');
const musicNextButton = musicById('music-next');
const musicSeek = musicById('music-seek');
const musicSendLevelInput = musicById('music-send-level');
const musicQueueList = musicById('music-queue');
const musicClearQueueButton = musicById('music-clear-queue');
const musicAddButton = musicById('music-add-button');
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

let musicVolume = readMusicNumber(MUSIC_VOLUME_KEY, 0.7);
let musicSendLevel = readMusicNumber(MUSIC_SEND_LEVEL_KEY, 0.8);
let musicStatusTimer = null;

// What the room knows about the music: who is DJ and the DJ's last reported playback state.
const music = { djId: null, djName: '', state: null, stateReceivedAt: 0 };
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

function musicIsDj(id) { return Boolean(id) && music.djId === id; }
function isLocalDj() { return Boolean(localPeerId) && music.djId === localPeerId; }
function musicIsHost() { return Boolean(localPeerId) && roomSettings?.hostId === localPeerId; }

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

const musicListen = { ctx: null, gain: null, dest: null, el: null, sources: new Map() };

function musicDestroyListenGraph() {
  for (const peerId of Array.from(musicListen.sources.keys())) musicRemoveRemote(peerId);
  try { musicListen.gain?.disconnect(); } catch { /* Already disconnected. */ }
  musicRemoveOutput(musicListen.el);
  musicListen.ctx = null;
  musicListen.gain = null;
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
  const dest = ctx.createMediaStreamDestination();
  gain.connect(dest);
  musicListen.ctx = ctx;
  musicListen.gain = gain;
  musicListen.dest = dest;
  musicListen.el = musicCreateOutput(dest.stream);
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
    node.connect(listen.gain);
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
  for (const [gain, ctx] of [[musicListen.gain, musicListen.ctx], [djState.graph?.monitorGain, djState.graph?.ctx]]) {
    if (gain && ctx) gain.gain.setTargetAtTime(value, ctx.currentTime, 0.02);
  }
}

function musicApplySendLevel() {
  const graph = djState.graph;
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
  for (const target of [parts.music.receiver, parts.music.sender]) {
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

// ---------- DJ side ----------

const djState = {
  active: false,
  graph: null,
  queue: [],
  index: -1,
  currentId: '',
  library: new Map(),
  loadToken: 0,
  broadcastTimer: null,
  intervalTimer: null,
  seeking: false
};

function djSaveQueue() {
  try { localStorage.setItem(MUSIC_QUEUE_KEY, JSON.stringify(djState.queue)); } catch { /* Storage is optional. */ }
}

function djLoadSavedQueue() {
  try {
    const saved = JSON.parse(localStorage.getItem(MUSIC_QUEUE_KEY) || '[]');
    return Array.isArray(saved) ? saved.filter((id) => typeof id === 'string') : [];
  } catch { return []; }
}

function djEnsureGraph() {
  const ctx = audioContext;
  if (!ctx || ctx.state === 'closed') throw new Error(t('The audio engine is not ready yet. Try again in a moment.'));
  const existing = djState.graph;
  if (existing && existing.ctx === ctx) return existing;
  if (existing) djDestroyGraph();
  const el = new Audio();
  el.preload = 'auto';
  const source = ctx.createMediaElementSource(el);
  const sendGain = ctx.createGain();
  sendGain.gain.value = musicGainFromSlider(musicSendLevel);
  const sendDest = ctx.createMediaStreamDestination();
  const monitorGain = ctx.createGain();
  monitorGain.gain.value = musicGainFromSlider(musicVolume);
  const monitorDest = ctx.createMediaStreamDestination();
  source.connect(sendGain);
  sendGain.connect(sendDest);
  source.connect(monitorGain);
  monitorGain.connect(monitorDest);
  const monitorEl = musicCreateOutput(monitorDest.stream);
  const track = sendDest.stream.getAudioTracks()[0];
  try { track.contentHint = 'music'; } catch { /* contentHint is optional. */ }
  const graph = { ctx, el, source, sendGain, sendDest, monitorGain, monitorDest, monitorEl, track, objectUrl: '' };
  djState.graph = graph;
  djBindElement(el);
  if (djState.active) djAttachAll();
  return graph;
}

function djDestroyGraph() {
  const graph = djState.graph;
  if (!graph) return;
  djState.graph = null;
  try { graph.el.pause(); } catch { /* Element may be gone. */ }
  graph.el.removeAttribute('src');
  try { graph.el.load(); } catch { /* Best effort cleanup. */ }
  if (graph.objectUrl) URL.revokeObjectURL(graph.objectUrl);
  for (const node of [graph.source, graph.sendGain, graph.sendDest, graph.monitorGain, graph.monitorDest]) {
    try { node.disconnect(); } catch { /* Already disconnected. */ }
  }
  try { graph.track.stop(); } catch { /* Already stopped. */ }
  musicRemoveOutput(graph.monitorEl);
}

function djSetSenderTrack(connection, track) {
  const parts = peerParts.get(connection);
  if (!parts?.music) return;
  parts.music.sender.replaceTrack(track)
    .then(() => { if (track) void applyAudioBitrate(connection); })
    .catch((error) => logPc(`music sender replaceTrack failed error=${error?.message || 'unknown error'}`));
}

function djAttachAll(track = djState.graph?.track || null) {
  for (const connection of peerConnections.values()) djSetSenderTrack(connection, track);
}

// Called once a peer connection has its music transceiver, so peers that join (or reconnect) later get the music track too.
function musicOnTransceiversReady(connection) {
  if (djState.active && djState.graph) djSetSenderTrack(connection, djState.graph.track);
}

function djBindElement(el) {
  const changed = () => { renderMusic(); djScheduleBroadcast(); };
  el.addEventListener('play', changed);
  el.addEventListener('pause', changed);
  el.addEventListener('seeked', changed);
  el.addEventListener('loadedmetadata', changed);
  el.addEventListener('durationchange', () => renderMusic());
  el.addEventListener('timeupdate', () => renderMusicProgress());
  el.addEventListener('ended', () => { void djAdvance(); });
  el.addEventListener('error', () => {
    if (!el.currentSrc && !el.getAttribute('src')) return;
    const title = djState.library.get(djState.currentId)?.name || t('This file');
    musicSetStatus(t('{name} could not be played on this device.', { name: title }), true);
    logPc(`music element error code=${el.error?.code ?? '?'} message=${JSON.stringify(el.error?.message || '')}`);
  });
}

async function djStart() {
  if (djState.active) return;
  djState.active = true;
  logPc('music dj start');
  try {
    djEnsureGraph();
    djAttachAll();
  } catch (error) {
    musicSetStatus(error.message || t('Could not start the music engine.'), true);
    logPc(`music engine failed error=${error?.message || 'unknown error'}`);
  }
  djState.queue = djLoadSavedQueue();
  djState.index = -1;
  djState.currentId = '';
  clearInterval(djState.intervalTimer);
  djState.intervalTimer = setInterval(djBroadcastNow, MUSIC_STATE_INTERVAL_MS);
  if (musicPanel) musicPanel.open = true;
  await djRefreshLibrary();
  renderMusic();
}

function djStop() {
  if (!djState.active && !djState.graph) return;
  logPc('music dj stop');
  djState.active = false;
  djState.loadToken += 1;
  clearTimeout(djState.broadcastTimer);
  clearInterval(djState.intervalTimer);
  djState.intervalTimer = null;
  djAttachAll(null);
  djDestroyGraph();
  djState.index = -1;
  djState.currentId = '';
  djState.seeking = false;
}

async function djRefreshLibrary() {
  try {
    const items = await libraryList();
    djState.library = new Map(items.map((item) => [item.id, item]));
    const before = djState.queue.length;
    djState.queue = djState.queue.filter((id) => djState.library.has(id));
    if (djState.queue.length !== before) djSaveQueue();
  } catch (error) {
    musicSetStatus(error.message || t('Could not open the music library.'), true);
  }
  renderDjLibrary();
  renderDjQueue();
}

function djBuildState() {
  const el = djState.graph?.el;
  const meta = djState.library.get(djState.currentId);
  const duration = el && Number.isFinite(el.duration) ? el.duration : (meta?.duration || 0);
  return {
    title: meta?.name || '',
    nextTitle: djState.library.get(djState.queue[djState.index + 1])?.name || '',
    playing: Boolean(el && djState.currentId && !el.paused && !el.ended),
    position: el ? el.currentTime || 0 : 0,
    duration,
    index: Math.max(0, djState.index),
    queueCount: djState.queue.length
  };
}

function djBroadcastNow() {
  clearTimeout(djState.broadcastTimer);
  if (!djState.active) return;
  musicSendQuiet({ type: 'music-state', state: djBuildState() });
}

// Coalesce bursts of events (load, play, seeked) into one trailing update.
function djScheduleBroadcast() {
  if (!djState.active) return;
  clearTimeout(djState.broadcastTimer);
  djState.broadcastTimer = setTimeout(djBroadcastNow, 200);
}

async function djLoadIndex(index, { autoplay = false } = {}) {
  const id = djState.queue[index];
  const meta = djState.library.get(id);
  if (!id || !meta) return false;
  const token = ++djState.loadToken;
  let blob;
  try { blob = await libraryGetBlob(id); } catch (error) {
    musicSetStatus(error.message || t('Could not read the file.'), true);
    return false;
  }
  if (token !== djState.loadToken || !djState.active) return false;
  if (!blob) {
    musicSetStatus(t('{name} is missing from the library.', { name: meta.name }), true);
    return false;
  }
  let graph;
  try { graph = djEnsureGraph(); } catch (error) {
    musicSetStatus(error.message, true);
    return false;
  }
  if (graph.objectUrl) URL.revokeObjectURL(graph.objectUrl);
  graph.objectUrl = URL.createObjectURL(blob);
  graph.el.src = graph.objectUrl;
  djState.index = index;
  djState.currentId = id;
  logPc(`music track loaded title=${JSON.stringify(meta.name)} index=${index}`);
  renderMusic();
  renderDjQueue();
  if (autoplay) {
    try {
      await resumeSharedAudioContext();
      await graph.el.play();
    } catch (error) {
      if (error?.name !== 'AbortError') musicSetStatus(t('Tap Play to start the music.'), true);
    }
  }
  djScheduleBroadcast();
  return true;
}

async function djTogglePlay() {
  if (!djState.active) return;
  await resumeSharedAudioContext();
  if (!djState.currentId) {
    if (!djState.queue.length) { musicSetStatus(t('Add a track to the queue first.')); return; }
    await djLoadIndex(0, { autoplay: true });
    return;
  }
  const el = djState.graph?.el;
  if (!el) return;
  if (el.paused || el.ended) {
    if (el.ended) el.currentTime = 0;
    try { await el.play(); } catch (error) { if (error?.name !== 'AbortError') musicSetStatus(t('Could not start playback.'), true); }
  } else el.pause();
}

async function djNext() {
  if (!djState.active) return;
  if (djState.index + 1 < djState.queue.length) await djLoadIndex(djState.index + 1, { autoplay: true });
  else musicSetStatus(t('This is the last track in the queue.'));
}

async function djPrevious() {
  if (!djState.active) return;
  const el = djState.graph?.el;
  if (el && el.currentTime > 3) el.currentTime = 0;
  else if (djState.index > 0) await djLoadIndex(djState.index - 1, { autoplay: true });
  else if (el) el.currentTime = 0;
}

// Track ended: go on with the queue, or stay on the last track when it is over.
async function djAdvance() {
  if (!djState.active) return;
  if (djState.index + 1 < djState.queue.length) await djLoadIndex(djState.index + 1, { autoplay: true });
  else {
    const el = djState.graph?.el;
    if (el) el.currentTime = 0;
    renderMusic();
    djScheduleBroadcast();
  }
}

function djSeek(seconds) {
  const el = djState.graph?.el;
  if (!el || !djState.currentId || !Number.isFinite(seconds)) return;
  el.currentTime = Math.max(0, seconds);
}

async function djPlayNow(id) {
  if (!djState.active) return;
  let index = djState.queue.indexOf(id);
  if (index < 0) {
    index = djState.index + 1;
    djState.queue.splice(index, 0, id);
    djSaveQueue();
  }
  await djLoadIndex(index, { autoplay: true });
}

function djEnqueue(id) {
  if (!djState.active || !djState.library.has(id)) return;
  djState.queue.push(id);
  djSaveQueue();
  renderDjQueue();
  renderMusic();
  djScheduleBroadcast();
}

async function djRemoveFromQueue(position) {
  if (!djState.active || position < 0 || position >= djState.queue.length) return;
  const el = djState.graph?.el;
  const wasPlaying = Boolean(el && !el.paused && !el.ended);
  djState.queue.splice(position, 1);
  djSaveQueue();
  if (position < djState.index) {
    djState.index -= 1;
  } else if (position === djState.index) {
    djState.loadToken += 1;
    if (el) {
      el.pause();
      el.removeAttribute('src');
      try { el.load(); } catch { /* Best effort cleanup. */ }
      if (djState.graph.objectUrl) URL.revokeObjectURL(djState.graph.objectUrl);
      djState.graph.objectUrl = '';
    }
    djState.currentId = '';
    djState.index = -1;
    if (wasPlaying && djState.queue[position]) await djLoadIndex(position, { autoplay: true });
  }
  renderDjQueue();
  renderMusic();
  djScheduleBroadcast();
}

function djClearQueue() {
  if (!djState.active) return;
  djState.loadToken += 1;
  const graph = djState.graph;
  if (graph) {
    graph.el.pause();
    graph.el.removeAttribute('src');
    try { graph.el.load(); } catch { /* Best effort cleanup. */ }
    if (graph.objectUrl) URL.revokeObjectURL(graph.objectUrl);
    graph.objectUrl = '';
  }
  djState.queue = [];
  djState.index = -1;
  djState.currentId = '';
  djSaveQueue();
  renderDjQueue();
  renderMusic();
  djScheduleBroadcast();
}

async function djDeleteFromLibrary(id) {
  try {
    await libraryRemove(id);
  } catch (error) {
    musicSetStatus(error.message || t('Could not delete the file.'), true);
    return;
  }
  djState.library.delete(id);
  for (let position = djState.queue.length - 1; position >= 0; position -= 1) {
    if (djState.queue[position] === id) await djRemoveFromQueue(position);
  }
  renderDjLibrary();
}

async function djAddFiles(fileList) {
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
        djState.library.set(meta.id, meta);
        added += 1;
        renderDjLibrary();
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

// ---------- room state (every participant) ----------

function musicApplyRoomMusic(info) {
  const next = info && typeof info === 'object' ? info : {};
  music.djId = next.djId || null;
  music.djName = next.djName || '';
  music.state = next.state || null;
  music.stateReceivedAt = performance.now();
  if (music.djId && music.djId === localPeerId) void djStart();
  else if (djState.active) djStop();
  renderMusic();
  renderParticipants();
}

function musicApplyState(state) {
  if (!state || typeof state !== 'object' || !music.djId || isLocalDj()) return;
  music.state = state;
  music.stateReceivedAt = performance.now();
  renderMusic();
}

// A DJ whose signaling connection dropped may come back; until then show their music as paused.
function musicOnPeerLeft(peerId, reason) {
  if (peerId !== music.djId || !music.state || reason === 'leave' || reason === 'kick') return;
  music.state = { ...musicCurrentState(), playing: false };
  music.stateReceivedAt = performance.now();
  renderMusic();
}

function musicResetForCall() {
  djStop();
  musicClearAllRemote();
  music.djId = null;
  music.djName = '';
  music.state = null;
  musicPreviousBytes.clear();
  renderMusic();
}

function musicCurrentState() {
  if (isLocalDj() && djState.active) return djBuildState();
  const state = music.state;
  if (!state) return null;
  let position = state.position || 0;
  if (state.playing) position += (performance.now() - music.stateReceivedAt) / 1000;
  if (state.duration > 0) position = Math.min(position, state.duration);
  return { ...state, position };
}

// ---------- rendering ----------

function renderMusicProgress() {
  if (!musicPanel || !roomCode) return;
  const state = musicCurrentState();
  const duration = state?.duration || 0;
  const position = state?.position || 0;
  musicProgressFill.style.width = duration > 0 ? `${Math.min(100, position / duration * 100)}%` : '0%';
  musicTime.textContent = `${musicFormatTime(position)} / ${duration > 0 ? musicFormatTime(duration) : '--:--'}`;
  if (isLocalDj() && !djState.seeking) {
    musicSeek.max = String(Math.max(0, Math.floor(duration)));
    musicSeek.value = String(Math.floor(position));
  }
}

function renderMusic() {
  if (!musicPanel) return;
  const local = isLocalDj();
  const djName = music.djId ? (participants.get(music.djId)?.name || music.djName || t('Someone')) : '';
  const state = musicCurrentState();
  const hasTrack = Boolean(state?.title);

  if (!music.djId) musicDjLine.textContent = t('Nobody is the DJ. Become the DJ to play music for everyone.');
  else if (local) musicDjLine.textContent = t('You are the DJ. Everyone hears your music on a separate track from your voice.');
  else musicDjLine.textContent = t('{name} is the DJ.', { name: djName });

  musicClaimButton.hidden = local || Boolean(music.djId && !musicIsHost());
  musicClaimButton.textContent = t(music.djId ? 'Take over as DJ (host)' : 'Become DJ');
  musicReleaseButton.hidden = !local;
  musicDjControls.hidden = !local;

  musicNow.hidden = !hasTrack;
  if (hasTrack) {
    musicTitle.textContent = state.title;
    const bits = [t(state.playing ? 'Playing' : 'Paused')];
    if (state.queueCount > 1) bits.push(t('track {a} of {b}', { a: state.index + 1, b: state.queueCount }));
    if (state.nextTitle) bits.push(t('next: {title}', { title: state.nextTitle }));
    musicMeta.textContent = bits.join(' · ');
  }

  if (!music.djId) musicSummaryStatus.textContent = t('No DJ');
  else if (hasTrack) musicSummaryStatus.textContent = t(state.playing ? 'Playing: {title}' : 'Paused: {title}', { title: state.title });
  else musicSummaryStatus.textContent = local ? t('You are the DJ') : t('DJ: {name}', { name: djName });

  if (local) {
    const playing = Boolean(state?.playing);
    musicPlayButton.textContent = t(playing ? 'Pause' : 'Play');
    musicSeek.disabled = !hasTrack || !(state.duration > 0);
  }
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

function renderDjQueue() {
  if (!musicQueueList) return;
  musicQueueList.replaceChildren();
  musicClearQueueButton.hidden = djState.queue.length === 0;
  if (!djState.queue.length) {
    const empty = document.createElement('li');
    empty.className = 'music-empty';
    empty.textContent = t('The queue is empty. Add tracks from the library below.');
    musicQueueList.append(empty);
    return;
  }
  djState.queue.forEach((id, position) => {
    const meta = djState.library.get(id);
    const item = document.createElement('li');
    item.className = `music-row${position === djState.index ? ' is-current' : ''}`;
    const title = musicButton(`${position + 1}. ${meta?.name || t('Missing file')}`, 'music-row-title', () => { void djLoadIndex(position, { autoplay: true }); });
    const remove = musicButton('✕', 'music-row-action', () => { void djRemoveFromQueue(position); }, t('Remove {name} from the queue', { name: meta?.name || t('track') }));
    item.append(title, remove);
    musicQueueList.append(item);
  });
}

function renderDjLibrary() {
  if (!musicLibraryList) return;
  musicLibraryList.replaceChildren();
  const items = Array.from(djState.library.values());
  const total = items.reduce((sum, item) => sum + (item.size || 0), 0);
  musicLibraryInfo.textContent = items.length ? t('{files} · {size} stored on this device', { files: tn('files', items.length), size: musicFormatSize(total) }) : t('No files yet. Files stay on this device.');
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
    actions.append(
      musicButton(t('Play'), 'music-row-action', () => { void djPlayNow(meta.id); }, t('Play {name} now', { name: meta.name })),
      musicButton(t('+ Queue'), 'music-row-action', () => djEnqueue(meta.id), t('Add {name} to the queue', { name: meta.name })),
      musicButton(t('Delete'), 'music-row-action danger', () => { void djDeleteFromLibrary(meta.id); }, t('Delete {name} from the library', { name: meta.name }))
    );
    item.append(info, actions);
    musicLibraryList.append(item);
  }
}

// ---------- wiring ----------

if (musicPanel) {
  musicVolumeInput.value = String(musicVolume);
  musicSendLevelInput.value = String(musicSendLevel);

  musicClaimButton.addEventListener('click', () => {
    void resumeSharedAudioContext();
    musicSendQuiet({ type: 'music-claim' });
  });
  musicReleaseButton.addEventListener('click', () => {
    djStop();
    musicSendQuiet({ type: 'music-release' });
  });
  musicVolumeInput.addEventListener('input', () => {
    musicVolume = Number(musicVolumeInput.value);
    try { localStorage.setItem(MUSIC_VOLUME_KEY, String(musicVolume)); } catch { /* Storage is optional. */ }
    musicApplyVolume();
  });
  musicSendLevelInput.addEventListener('input', () => {
    musicSendLevel = Number(musicSendLevelInput.value);
    try { localStorage.setItem(MUSIC_SEND_LEVEL_KEY, String(musicSendLevel)); } catch { /* Storage is optional. */ }
    musicApplySendLevel();
  });
  musicPlayButton.addEventListener('click', () => { void djTogglePlay(); });
  musicPrevButton.addEventListener('click', () => { void djPrevious(); });
  musicNextButton.addEventListener('click', () => { void djNext(); });
  musicSeek.addEventListener('input', () => {
    djState.seeking = true;
    musicTime.textContent = `${musicFormatTime(Number(musicSeek.value))} / ${musicFormatTime(Number(musicSeek.max))}`;
  });
  musicSeek.addEventListener('change', () => {
    djSeek(Number(musicSeek.value));
    djState.seeking = false;
  });
  musicClearQueueButton.addEventListener('click', djClearQueue);
  musicAddButton.addEventListener('click', () => musicFileInput.click());
  musicFileInput.addEventListener('change', () => { void djAddFiles(musicFileInput.files); });
  // Listeners see the DJ's position move between the DJ's updates.
  setInterval(renderMusicProgress, 500);
  renderMusic();
  renderDjQueue();
  renderDjLibrary();
}
