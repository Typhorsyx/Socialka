// Tune capture constraints and target Opus bitrates here.
const AUDIO_MODES = {
  voice: {
    label: 'Voice',
    constraints: {
      echoCancellation: true,
      noiseSuppression: true,
      autoGainControl: true,
      channelCount: 1
    },
    contentHint: 'speech',
    maxBitrate: 32000
  },
  highQuality: {
    label: 'High quality',
    constraints: {
      echoCancellation: false,
      noiseSuppression: false,
      autoGainControl: false,
      channelCount: { ideal: 2 },
      sampleRate: { ideal: 48000 },
      latency: { ideal: 0 }
    },
    contentHint: 'music',
    maxBitrate: 128000
  }
};
// STUN always; TURN (relay) servers come from the server (/api/ice) when it has TURN keys configured.
let ICE_SERVERS = [{ urls: 'stun:stun.l.google.com:19302' }];
let iceServersReady = null;
let iceRelayAvailable = false; // the server has TURN keys, so relay-only calls can work
let hideIp = false;
try { hideIp = localStorage.getItem('socialka-hide-ip') === '1'; } catch { /* Storage is optional. */ }
function refreshIceServers() {
  iceServersReady = fetch('/api/ice', { cache: 'no-store' })
    .then((response) => (response.ok ? response.json() : null))
    .then((data) => {
      if (Array.isArray(data?.iceServers) && data.iceServers.length) ICE_SERVERS = data.iceServers;
      iceRelayAvailable = data?.relay === true;
      updateHideIpUI();
    })
    .catch(() => { /* Keep the STUN-only fallback. */ });
  return iceServersReady;
}
refreshIceServers();
setInterval(refreshIceServers, 30 * 60 * 1000);
const PLAYBACK_BUFFER_MS = { low: 0, balanced: 150, stable: 300 };
// Stage 8a music: a second audio transceiver per peer carries the DJ's music (stereo Opus).
const MUSIC_BITRATE = 128000;
// Music tolerates a deeper receive buffer: it keeps NetEq from speeding up / slowing down the sound on shaky mobile networks.
const MUSIC_JITTER_MS = 500;
// connection -> { mic, music, screenVideo, screenAudio, camera } transceivers.
// Order matters: the offerer creates them as mic, music, screen video, screen audio, camera video, and the answerer
// matches them by kind and position. They all exist from the first offer on and are fed with replaceTrack (null = nothing
// is sent), so music, screen sharing and the camera never need a new negotiation; the screen and camera ones are sendrecv,
// so everybody can share and show a camera at once.
const peerParts = new WeakMap();

// The offerer adds the extra transceivers; the answerer adopts the ones that arrived in the offer.
function ensureMusicTransceiver(connection, canCreate) {
  const parts = peerParts.get(connection);
  if (!parts) return null;
  if (parts.music) return parts.music;
  const others = connection.getTransceivers().filter((item) => item !== parts.mic);
  const audios = others.filter((item) => item.receiver.track?.kind === 'audio');
  const videos = others.filter((item) => item.receiver.track?.kind === 'video');
  const adopt = (transceiver, stream) => {
    if (!transceiver) return null;
    transceiver.direction = 'sendrecv';
    try { transceiver.sender.setStreams?.(stream); } catch { /* setStreams is optional. */ }
    return transceiver;
  };
  let music = null;
  if (audios.length) {
    music = adopt(audios[0], musicSignalStream);
    parts.screenAudio = adopt(audios[1], screenSignalStream);
    parts.screenVideo = adopt(videos[0], screenSignalStream);
    // A peer with an older version of the app has no camera transceiver: adopt() gives null and the camera is just unavailable with it.
    parts.camera = adopt(videos[1], cameraSignalStream);
  } else if (canCreate) {
    music = connection.addTransceiver('audio', { direction: 'sendrecv', streams: [musicSignalStream] });
    try {
      parts.screenVideo = connection.addTransceiver('video', { direction: 'sendrecv', streams: [screenSignalStream] });
      parts.screenAudio = connection.addTransceiver('audio', { direction: 'sendrecv', streams: [screenSignalStream] });
    } catch (error) {
      // No video support: calls and music keep working, only screen sharing is unavailable with this peer.
      logPc(`screen transceivers failed error=${error?.message || 'unknown error'}`);
      parts.screenVideo = null;
      parts.screenAudio = null;
    }
    if (parts.screenVideo) {
      try {
        parts.camera = connection.addTransceiver('video', { direction: 'sendrecv', streams: [cameraSignalStream] });
      } catch (error) {
        logPc(`camera transceiver failed error=${error?.message || 'unknown error'}`);
        parts.camera = null;
      }
    }
  }
  if (!music) return null;
  parts.music = music;
  if (parts.screenVideo) screenSetCodecPreferences(parts.screenVideo);
  musicOnTransceiversReady(connection);
  screenOnTransceiversReady(connection);
  cameraOnTransceiversReady(connection);
  return music;
}
const musicSignalStream = new MediaStream();
const screenSignalStream = new MediaStream();
const cameraSignalStream = new MediaStream();

// Which extra transceiver an incoming track belongs to. On the answering side ontrack can fire before
// ensureMusicTransceiver has stored them, so fall back to the same kind-and-position rule it uses.
function classifyExtraTransceiver(connection, transceiver) {
  const parts = peerParts.get(connection);
  if (!parts || !transceiver || transceiver === parts.mic) return null;
  if (transceiver === parts.music) return 'music';
  if (transceiver === parts.screenVideo) return 'screenVideo';
  if (transceiver === parts.screenAudio) return 'screenAudio';
  if (transceiver === parts.camera) return 'cameraVideo';
  const others = connection.getTransceivers().filter((item) => item !== parts.mic);
  if (transceiver.receiver.track?.kind === 'video') {
    const videoIndex = others.filter((item) => item.receiver.track?.kind === 'video').indexOf(transceiver);
    return videoIndex === 0 ? 'screenVideo' : (videoIndex === 1 ? 'cameraVideo' : null);
  }
  const index = others.filter((item) => item.receiver.track?.kind === 'audio').indexOf(transceiver);
  return index === 0 ? 'music' : (index === 1 ? 'screenAudio' : null);
}

const joinScreen = document.querySelector('#join-screen');
const callScreen = document.querySelector('#call-screen');
const joinForm = document.querySelector('#join-form');
const createForm = document.querySelector('#create-form');
const roomInput = document.querySelector('#room-code');
const joinPasswordField = document.querySelector('#join-password-field');
const joinPasswordInput = document.querySelector('#join-password');
const displayNameInput = document.querySelector('#display-name');
const joinButton = document.querySelector('#join-button');
const createButton = document.querySelector('#create-button');
const joinStatus = document.querySelector('#join-status');
const showJoinFormButton = document.querySelector('#show-join-form');
const showCreateFormButton = document.querySelector('#show-create-form');
const createRoomName = document.querySelector('#create-room-name');
const createRoomLimit = document.querySelector('#create-room-limit');
const createRoomPassword = document.querySelector('#create-room-password');
const createDefaultMode = document.querySelector('#create-default-mode');
const callStatus = document.querySelector('#call-status');
const statusDot = document.querySelector('.connection-status .status-dot');
const serverStatus = document.querySelector('#server-status');
const activeRoom = document.querySelector('#active-room');
const activeRoomName = document.querySelector('#active-room-name');
const participantCount = document.querySelector('#participant-count');
const copyRoomCodeButton = document.querySelector('#copy-room-code');
const copyInviteLinkButton = document.querySelector('#copy-invite-link');
const roomSettingsButton = document.querySelector('#room-settings-button');
const roomToast = document.querySelector('#room-toast');
const roomSettingsPanel = document.querySelector('#room-settings-panel');
const roomSettingsClose = document.querySelector('#room-settings-close');
const roomSettingsReadOnly = document.querySelector('#room-settings-readonly');
const hostRoomSettings = document.querySelector('#host-room-settings');
const roomSettingsName = document.querySelector('#room-settings-name');
const roomSettingsLimit = document.querySelector('#room-settings-limit');
const roomSettingsMode = document.querySelector('#room-settings-mode');
const roomSettingsPassword = document.querySelector('#room-settings-password');
const removeRoomPassword = document.querySelector('#remove-room-password');
const roomLockedInput = document.querySelector('#room-locked');
const saveRoomSettingsButton = document.querySelector('#save-room-settings');
const roomSettingsStatus = document.querySelector('#room-settings-status');
const roomSettingsMembers = document.querySelector('#room-settings-members');
const roomBansSection = document.querySelector('#room-bans-section');
const roomBansList = document.querySelector('#room-bans');
const participantsList = document.querySelector('#participants-list');
const peerDebugStats = document.querySelector('#peer-debug-stats');
// Sliders: the filled part and the percent label follow the value (CSS reads --fill). Programmatic changes call paintRange().
function paintRange(input) {
  if (!input) return;
  const min = Number(input.min) || 0;
  const max = Number(input.max);
  const span = (Number.isFinite(max) ? max : 1) - min;
  const percent = span > 0 ? Math.min(100, Math.max(0, ((Number(input.value) - min) / span) * 100)) : 0;
  input.style.setProperty('--fill', `${percent}%`);
  if (input.dataset.percent) {
    const out = input.parentElement?.querySelector('.range-value');
    if (out) out.textContent = `${Math.round(percent)}%`;
  }
}
document.addEventListener('input', (event) => { if (event.target?.matches?.('input[type="range"]')) paintRange(event.target); }, true);
document.querySelectorAll('input[type="range"]').forEach(paintRange);

const muteButton = document.querySelector('#mute-button');
const muteLabel = document.querySelector('#mute-label');
// The label is a span next to the icon; its i18n key follows the state so a language change keeps it right.
function setMuteLabel(muted) {
  const key = muted ? 'Unmute' : 'Mute';
  muteLabel.dataset.i18nKey = key;
  muteLabel.textContent = t(key);
}

function createMutedBadge() {
  const badge = document.createElement('span');
  badge.className = 'muted-icon';
  badge.setAttribute('role', 'img');
  badge.setAttribute('aria-label', t('Microphone muted'));
  badge.title = t('Microphone muted');
  const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
  for (const [name, value] of Object.entries({ viewBox: '0 0 24 24', width: '16', height: '16', fill: 'none', stroke: 'currentColor', 'stroke-width': '1.8', 'stroke-linecap': 'round', 'stroke-linejoin': 'round', 'aria-hidden': 'true' })) svg.setAttribute(name, value);
  for (const d of ['M12 3a3 3 0 0 0-3 3v6a3 3 0 0 0 6 0V6a3 3 0 0 0-3-3Z', 'M19 11a7 7 0 0 1-14 0M12 18v3', 'M4 4l16 16']) {
    const path = document.createElementNS('http://www.w3.org/2000/svg', 'path');
    path.setAttribute('d', d);
    svg.append(path);
  }
  badge.append(svg);
  return badge;
}
const leaveButton = document.querySelector('#leave-button');
const rejoinButton = document.querySelector('#rejoin-button');
const debugToggle = document.querySelector('#debug-toggle');
const debugPanel = document.querySelector('#debug-panel');
const debugLog = document.querySelector('#debug-log');
const copyDebugButton = document.querySelector('#copy-debug-log');
const debugCopyStatus = document.querySelector('#debug-copy-status');
const remoteAudioContainer = document.querySelector('#remote-audios');
// A future music player can be placed alongside the remote call audio controls.
const modeButtons = Array.from(document.querySelectorAll('[data-audio-mode]'));
const modeHints = Array.from(document.querySelectorAll('[data-mode-hint]'));
const modeError = document.querySelector('#mode-error');
const statsLine = document.querySelector('#audio-stats');
const dropoutStatsLine = document.querySelector('#dropout-stats');
const phoneCallHint = document.querySelector('#phone-call-hint');
const backgroundStatus = document.querySelector('#background-status');
const batteryHint = document.querySelector('#battery-hint');
const allowBackgroundButton = document.querySelector('#allow-background-button');
const dismissBatteryHintButton = document.querySelector('#dismiss-battery-hint');
const audioSettings = document.querySelector('#audio-settings');
const settingsClose = document.querySelector('#settings-close');
const microphoneSelect = document.querySelector('#microphone-select');
const speakerSelect = document.querySelector('#speaker-select');
const deviceHint = document.querySelector('#device-hint');
const speakerHint = document.querySelector('#speaker-hint');
const settingsStatus = document.querySelector('#audio-settings-status');
const playbackBufferPicker = document.querySelector('#playback-buffer-picker');
const playbackBufferButtons = Array.from(document.querySelectorAll('[data-playback-buffer]'));
const settingsOpenButtons = Array.from(document.querySelectorAll('[data-open-audio-settings]'));
const statusPill = document.querySelector('#status-pill');
const statusPillText = document.querySelector('#status-pill-text');
const settingsRoomGroup = document.querySelector('#settings-room-group');
const settingsCloseTargets = Array.from(document.querySelectorAll('[data-close-audio-settings]'));

function createClientId() {
  try {
    let value = sessionStorage.getItem('socialka-client-id');
    if (!value) {
      value = window.crypto?.randomUUID?.() || `tab-${Date.now().toString(36)}-${Math.random().toString(36).slice(2)}`;
      sessionStorage.setItem('socialka-client-id', value);
    }
    return value;
  } catch {
    return window.crypto?.randomUUID?.() || `tab-${Date.now().toString(36)}-${Math.random().toString(36).slice(2)}`;
  }
}

let clientId = createClientId();
// Returning to the last room reuses its id, so the server can recognise the same participant.
function adoptClientId(value) {
  clientId = value;
  try { sessionStorage.setItem('socialka-client-id', value); } catch { /* Storage is optional. */ }
}
const debugLines = [];

function readSavedDeviceId(key) {
  try { return localStorage.getItem(key) || ''; }
  catch { return ''; }
}

function readPlaybackBuffer() {
  try {
    const saved = localStorage.getItem('socialka-playback-buffer');
    return Object.prototype.hasOwnProperty.call(PLAYBACK_BUFFER_MS, saved) ? saved : 'low';
  } catch { return 'low'; }
}

function readSavedMode() {
  try {
    const saved = localStorage.getItem('socialka-audio-mode');
    return Object.prototype.hasOwnProperty.call(AUDIO_MODES, saved) ? saved : 'voice';
  } catch {
    return 'voice';
  }
}

let roomCode = '';
let roomSettings = null;
// Модерация: список удалённых (только у хозяина) и число жалоб на участников {peerId: n}.
let roomBans = [];
let roomReports = {};
let roomChatMutes = new Set();
const reportedByMe = new Set();
let currentRoomPassword = '';
let pendingRoomAction = null;
let joinLookupSequence = 0;
let roomToastTimer = null;
let selectedMode = readSavedMode();
let selectedMicrophoneId = readSavedDeviceId('socialka-microphone-id');
let selectedSpeakerId = readSavedDeviceId('socialka-speaker-id');
let selectedPlaybackBuffer = readPlaybackBuffer();
let localDisplayName = '';
let socket = null;
let localStream = null;
let localPeerId = null;
let roomFirstPeerId = null;
let reconnectTimer = null;
let manuallyLeaving = false;
let reconnectAttempt = 0;
let socketOpenedAt = 0;
let clientPingTimer = null;
let pongTimeoutTimer = null;
let lastServerMessageAt = 0;
let statsTimer = null;
let diagnosticStatsTimer = null;
let dropoutStatsTimer = null;
let modeErrorTimer = null;
let deviceMessageTimer = null;
let microphonePermissionGranted = false;
let recoveringMicrophone = false;
let microphoneRecoveryPromise = null;
let wakeLockSentinel = null;
let keepAliveAudio = null;
let keepAliveObjectUrl = '';
let mediaSessionActive = false;
let nativeServiceStarted = false;
let nativeServiceStarting = false;
let audioContext = null;
let speakingTimer = null;
let audioLost = false;
let settingsReturnFocus = null;
const peerConnections = new Map();
const offerInitiatedPeers = new Set();
const remoteVolumes = new Map();
// Full mesh uses one peer connection for each remote participant.
const pendingIceCandidates = new Map();
const previousAudioStats = new Map();
const previousDropoutStats = new Map();
const remoteAudioByPeer = new Map();
const participants = new Map();
const participantCards = new Map();
const analysers = new Map();
const peerRecoveryTimers = new Map();
const peerLeftTimers = new Map();
const iceRestartAttempts = new Set();

function isDesktopApp() {
  return Boolean(window.socialkaDesktop && window.socialkaDesktop.isDesktop);
}

// Desktop wrapper: tell it whether a call is on and whether the microphone is muted (tray menu, hotkey notice).
let desktopLastState = '';
function desktopReportState() {
  if (!isDesktopApp() || !window.socialkaDesktop.setState) return;
  const inCall = Boolean(localStream);
  const muted = inCall && localStream.getAudioTracks().some((track) => !track.enabled);
  const key = `${inCall}:${muted}`;
  if (key === desktopLastState) return;
  desktopLastState = key;
  window.socialkaDesktop.setState({ inCall, muted });
}

function isNativeApp() {
  return Boolean(window.Capacitor && window.Capacitor.isNativePlatform && window.Capacitor.isNativePlatform());
}

try { displayNameInput.value = sanitizeClientName(localStorage.getItem('socialka-display-name') || ''); }
catch { displayNameInput.value = ''; }

function updateModeUI() {
  for (const button of modeButtons) {
    const selected = button.dataset.audioMode === selectedMode;
    button.setAttribute('aria-checked', String(selected));
    button.classList.toggle('selected', selected);
  }
  for (const hint of modeHints) hint.hidden = selectedMode !== 'highQuality';
}

function saveMode(mode) {
  try { localStorage.setItem('socialka-audio-mode', mode); }
  catch { /* Storage may be unavailable in private browsing. */ }
}

function sanitizeClientName(value) {
  return String(value || '').replace(/[\u0000-\u001f\u007f-\u009f]/g, '').trim().slice(0, 20).trim();
}

function saveDisplayName() {
  const name = sanitizeClientName(displayNameInput.value);
  try { localStorage.setItem('socialka-display-name', name); }
  catch { /* Storage may be unavailable in private browsing. */ }
}

function guestName() {
  return `${t('Guest')} ${Math.floor(100 + Math.random() * 900)}`;
}

function setLocalDisplayName() {
  const name = sanitizeClientName(displayNameInput.value);
  displayNameInput.value = name;
  saveDisplayName();
  localDisplayName = name || guestName();
}

function showRoomToast(message) {
  if (!roomToast) return;
  roomToast.textContent = message;
  clearTimeout(roomToastTimer);
  roomToastTimer = setTimeout(() => { roomToast.textContent = ''; }, 3500);
}

// The server names rooms "Room CODE" by default; show that default in the chosen language.
function displayRoomName() {
  const name = roomSettings?.name;
  return !name || name === `Room ${roomCode}` ? t('Room {code}', { code: roomCode }) : name;
}

// Connection states arrive as raw browser values ("connected"); map them to translatable labels.
function connectionStateKey(state) {
  const known = { you: 'You', connected: 'Connected', connecting: 'Connecting', new: 'Connecting', failed: 'Failed', disconnected: 'Disconnected', closed: 'Disconnected', 'waiting for connection': 'Waiting for connection' };
  return known[String(state).toLowerCase()] || state;
}

function updateRoomHeading() {
  activeRoom.textContent = roomCode;
  activeRoomName.textContent = displayRoomName();
}

function renderRoomSettingsPanel(populateHostForm = false) {
  if (!roomSettings) return;
  const isHost = roomSettings.hostId === localPeerId;
  hostRoomSettings.hidden = !isHost;
  roomSettingsReadOnly.hidden = isHost;
  if (isHost && populateHostForm) {
    roomSettingsName.value = roomSettings.name || '';
    roomSettingsLimit.value = String(roomSettings.maxParticipants);
    roomSettingsMode.value = roomSettings.defaultMode;
    roomLockedInput.checked = Boolean(roomSettings.locked);
    roomSettingsPassword.value = '';
    removeRoomPassword.checked = false;
    roomSettingsStatus.textContent = '';
  } else if (!isHost) {
    roomSettingsReadOnly.replaceChildren();
    const rows = [
      [t('Room'), displayRoomName()],
      [t('Participant limit'), `${roomSettings.maxParticipants}`],
      [t('Access'), t(roomSettings.locked ? 'Locked to new participants' : 'Open to new participants')],
      [t('Password'), t(roomSettings.hasPassword ? 'Password protected' : 'No password')],
      [t('Host'), roomSettings.hostName || t('Host')]
    ];
    for (const [label, value] of rows) {
      const row = document.createElement('p');
      row.className = 'room-readonly-row';
      const strong = document.createElement('strong');
      strong.textContent = `${label}: `;
      row.append(strong, document.createTextNode(value));
      roomSettingsReadOnly.append(row);
    }
  }
  roomSettingsMembers.replaceChildren();
  for (const [peerId, participant] of participants) {
    const row = document.createElement('div');
    row.className = 'room-member-row';
    const label = document.createElement('span');
    const host = peerId === roomSettings.hostId ? ` · ${t('Host')}` : '';
    const reports = isHost && roomReports[peerId] ? ` · ${t('Reports: {n}', { n: roomReports[peerId] })}` : '';
    label.textContent = `${participant.name}${participant.isLocal ? ` (${t('You')})` : ''}${host}${reports}`;
    row.append(label);
    if (!isHost && !participant.isLocal && peerId !== roomSettings.hostId) {
      const report = document.createElement('button');
      report.type = 'button';
      report.className = 'kick-button';
      report.textContent = t('Report');
      report.disabled = reportedByMe.has(peerId);
      report.setAttribute('aria-label', t('Report {name}', { name: participant.name }));
      report.addEventListener('click', () => {
        send({ type: 'report', target: peerId });
        report.disabled = true;
      });
      row.append(report);
    }
    if (isHost && peerId !== localPeerId) {
      const chatMuted = roomChatMutes.has(peerId);
      const muteChat = document.createElement('button');
      muteChat.type = 'button';
      muteChat.className = 'kick-button';
      muteChat.textContent = t(chatMuted ? 'Unmute chat' : 'Mute chat');
      muteChat.setAttribute('aria-label', t(chatMuted ? 'Unmute chat of {name}' : 'Mute chat of {name}', { name: participant.name }));
      muteChat.addEventListener('click', () => {
        send({ type: 'chat-mute', target: peerId, muted: !chatMuted });
        muteChat.disabled = true;
      });
      row.append(muteChat);
    }
    if (isHost && peerId !== localPeerId && screenIsSharing(peerId)) {
      const stopScreen = document.createElement('button');
      stopScreen.type = 'button';
      stopScreen.className = 'kick-button';
      stopScreen.textContent = t('Stop screen');
      stopScreen.setAttribute('aria-label', t('Stop screen of {name}', { name: participant.name }));
      stopScreen.addEventListener('click', () => {
        send({ type: 'screen-kick', target: peerId });
        stopScreen.disabled = true;
      });
      row.append(stopScreen);
    }
    if (isHost && peerId !== localPeerId && cameraIsOn(peerId)) {
      const stopCamera = document.createElement('button');
      stopCamera.type = 'button';
      stopCamera.className = 'kick-button';
      stopCamera.textContent = t('Turn off camera');
      stopCamera.setAttribute('aria-label', t('Turn off camera of {name}', { name: participant.name }));
      stopCamera.addEventListener('click', () => {
        send({ type: 'camera-kick', target: peerId });
        stopCamera.disabled = true;
      });
      row.append(stopCamera);
    }
    if (isHost && peerId !== localPeerId) {
      const kick = document.createElement('button');
      kick.type = 'button';
      kick.className = 'kick-button';
      kick.textContent = t('Remove');
      kick.setAttribute('aria-label', t('Remove {name}', { name: participant.name }));
      kick.addEventListener('click', () => {
        send({ type: 'kick', target: peerId });
        roomSettingsStatus.textContent = t('Removing {name}…', { name: participant.name });
      });
      row.append(kick);
    }
    roomSettingsMembers.append(row);
  }
  renderRoomBans(isHost);
}

// Удалённые хозяином не могут вернуться, пока хозяин не разрешит.
function renderRoomBans(isHost) {
  if (!roomBansSection) return;
  roomBansList.replaceChildren();
  roomBansSection.hidden = !isHost || roomBans.length === 0;
  if (roomBansSection.hidden) return;
  for (const ban of roomBans) {
    const row = document.createElement('div');
    row.className = 'room-member-row';
    const label = document.createElement('span');
    label.textContent = ban.name || t('Guest');
    const allow = document.createElement('button');
    allow.type = 'button';
    allow.className = 'kick-button';
    allow.textContent = t('Allow back');
    allow.setAttribute('aria-label', t('Allow {name} back', { name: ban.name || t('Guest') }));
    allow.addEventListener('click', () => send({ type: 'unban', id: ban.id }));
    row.append(label, allow);
    roomBansList.append(row);
  }
}

async function copyRoomText(value, button, success) {
  try {
    if (navigator.clipboard?.writeText) await navigator.clipboard.writeText(value);
    else {
      const input = document.createElement('textarea');
      input.value = value;
      input.style.position = 'fixed';
      input.style.opacity = '0';
      document.body.append(input);
      input.select();
      if (!document.execCommand('copy')) throw new Error('Copy failed');
      input.remove();
    }
    showRoomToast(success);
  } catch {
    showRoomToast(t('Could not copy. Please copy it manually.'));
  }
}

function inviteUrl() {
  const url = new URL('/', location.href);
  url.searchParams.set('room', roomCode);
  return url.toString();
}

async function lookupRoom(code) {
  const sequence = ++joinLookupSequence;
  const normalized = String(code || '').trim().toUpperCase();
  if (!normalized) {
    joinPasswordField.hidden = true;
    joinPasswordInput.value = '';
    return null;
  }
  try {
    const response = await fetch(`/api/rooms/${encodeURIComponent(normalized)}`, { cache: 'no-store' });
    const result = await response.json();
    if (sequence !== joinLookupSequence || roomInput.value.trim().toUpperCase() !== normalized) return null;
    if (!response.ok) {
      joinPasswordField.hidden = true;
      joinPasswordInput.value = '';
      return null;
    }
    joinPasswordField.hidden = !result.settings?.hasPassword;
    if (!result.settings?.hasPassword) joinPasswordInput.value = '';
    return result;
  } catch {
    joinPasswordField.hidden = true;
    return null;
  }
}

// Фото участника комнаты (картинка или гифка); без фото остаётся первая буква имени.
function fillParticipantAvatar(node, peerId, participant) {
  if (!window.SocialkaAvatar) return;
  const src = participant.avatar && roomCode ? window.SocialkaAvatar.roomUrl(roomCode, peerId, participant.avatar) : '';
  window.SocialkaAvatar.fillSrc(node, src, participant.name);
}

// После входа в комнату вошедший пользователь присылает токен: сервер проверит его и разошлёт всем номер версии его фото.
async function sendIdentify() {
  try {
    const account = window.SocialkaAccount;
    if (!account?.profile?.()?.uid) return;
    const token = await account.getToken();
    if (token) send({ type: 'identify', token });
  } catch { /* гость или нет сети: остаётся буква */ }
}

function renderParticipants() {
  participantsList.replaceChildren();
  participantCards.clear();
  const entries = Array.from(participants.entries());
  participantCount.textContent = tn('participants', entries.length);

  for (const [id, participant] of entries) {
    const card = document.createElement('article');
    card.className = 'participant-card';
    const avatar = document.createElement('span');
    avatar.className = 'participant-avatar';
    avatar.setAttribute('aria-hidden', 'true');
    avatar.textContent = (Array.from(participant.name.trim())[0] || '?').toLocaleUpperCase();
    fillParticipantAvatar(avatar, id, participant);
    const content = document.createElement('div');
    content.className = 'participant-content';
    const details = document.createElement('div');
    details.className = 'participant-details';
    const name = document.createElement('span');
    name.className = 'participant-name';
    name.textContent = participant.name;
    details.append(name);
    if (roomSettings && id === roomSettings.hostId) {
      const hostBadge = document.createElement('span');
      hostBadge.className = 'participant-host';
      hostBadge.textContent = t('Host');
      details.append(hostBadge);
    }
    if (musicIsPlayer(id)) {
      const djBadge = document.createElement('span');
      djBadge.className = 'participant-dj';
      djBadge.textContent = '♪';
      details.append(djBadge);
    }
    if (screenIsSharing(id)) {
      const screenBadge = document.createElement('span');
      screenBadge.className = 'participant-screen';
      screenBadge.textContent = '🖥';
      screenBadge.setAttribute('role', 'img');
      screenBadge.setAttribute('aria-label', t('Sharing their screen'));
      screenBadge.title = t('Sharing their screen');
      details.append(screenBadge);
    }
    if (cameraIsOn(id)) {
      const cameraBadge = document.createElement('span');
      cameraBadge.className = 'participant-camera';
      cameraBadge.textContent = '📷';
      cameraBadge.setAttribute('role', 'img');
      cameraBadge.setAttribute('aria-label', t('Camera is on'));
      cameraBadge.title = t('Camera is on');
      details.append(cameraBadge);
    }
    if (participant.hand) {
      const handBadge = document.createElement('span');
      handBadge.className = 'participant-hand';
      handBadge.textContent = '✋';
      handBadge.setAttribute('role', 'img');
      handBadge.setAttribute('aria-label', t('Hand raised'));
      handBadge.title = t('Hand raised');
      details.append(handBadge);
      card.classList.add('has-hand');
    }
    if (participant.isLocal) {
      const you = document.createElement('span');
      you.className = 'participant-you';
      you.textContent = t('You');
      details.append(you);
    }
    if (participant.muted) details.append(createMutedBadge());
    const state = document.createElement('small');
    state.className = 'participant-state';
    const connectionState = connectionStateKey(participant.isLocal ? 'You' : (participant.connectionState || 'Waiting for connection'));
    state.textContent = t(connectionState);
    state.dataset.state = connectionState.toLowerCase().replace(/\s+/g, '-');
    if (participant.isLocal) content.append(details); // «Ви» уже есть значком рядом с именем
    else content.append(details, state);

    let volume = null;
    if (!participant.isLocal) {
      const volumeControl = document.createElement('label');
      volumeControl.className = 'participant-volume';
      const volumeName = document.createElement('span');
      volumeName.textContent = t('Volume');
      volume = document.createElement('input');
      volume.type = 'range';
      volume.className = 'rng-voice';
      volume.dataset.percent = '1';
      volume.min = '0';
      volume.max = '1';
      volume.step = '0.05';
      volume.value = String(remoteVolumes.get(id) ?? 1);
      volume.setAttribute('aria-label', t('Volume for {name}', { name: participant.name }));
      volume.addEventListener('input', () => {
        const value = Number(volume.value);
        remoteVolumes.set(id, value);
        const audio = remoteAudioByPeer.get(id);
        if (audio) audio.volume = value;
      });
      const volumeValue = document.createElement('output');
      volumeValue.className = 'range-value';
      volumeControl.append(volumeName, volume, volumeValue);
      paintRange(volume);
      content.append(volumeControl);
    }
    card.append(avatar, content);
    participantsList.append(card);
    participantCards.set(id, { card, avatar, state });
    if (participant.speaking && !(participant.isLocal && participant.muted)) avatar.classList.add('is-speaking');
  }
  updateMediaSessionMetadata();
  renderRoomSettingsPanel();
  if (typeof handRender === 'function') handRender();
}

function updatePeerParticipantState(peerId, state) {
  const participant = participants.get(peerId);
  if (!participant) return;
  participant.connectionState = state;
  const stateElement = participantCards.get(peerId)?.state;
  if (stateElement) {
    stateElement.textContent = t(connectionStateKey(state));
    stateElement.dataset.state = String(state).toLowerCase().replace(/\s+/g, '-');
  }
}

function updateBackgroundStatus() {
  if (!backgroundStatus) return;
  const sessionOn = Boolean(mediaSessionActive && 'mediaSession' in navigator);
  const keepAliveOn = Boolean(keepAliveAudio && !keepAliveAudio.paused && !keepAliveAudio.ended);
  backgroundStatus.textContent = `Background: Media Session ${sessionOn ? 'on' : 'off'} · keep-alive ${keepAliveOn ? 'on' : 'off'}`;
}

function updateMediaSessionMetadata() {
  if (!roomCode || !('mediaSession' in navigator)) return;
  try {
    if (typeof MediaMetadata !== 'function') return;
    const session = navigator.mediaSession;
    session.metadata = new MediaMetadata({
      title: t('Socialka call'),
      artist: `${roomCode} · ${participants.size || 1} participants`,
      artwork: [
        { src: '/icons/icon-192.png', sizes: '192x192', type: 'image/png' },
        { src: '/icons/icon-512.png', sizes: '512x512', type: 'image/png' }
      ]
    });
    session.playbackState = 'playing';
    mediaSessionActive = true;
  } catch (error) {
    mediaSessionActive = false;
    logPc(`media session metadata failed error=${error?.message || 'unavailable'}`);
  }
  registerMediaSessionActions();
  updateBackgroundStatus();
}

function registerMediaSessionActions() {
  if (!('mediaSession' in navigator)) return;
  const session = navigator.mediaSession;
  try { session.setActionHandler('pause', () => setMicrophoneMuted(true)); } catch { /* Action support varies by browser. */ }
  try { session.setActionHandler('play', () => setMicrophoneMuted(false)); } catch { /* Action support varies by browser. */ }
  try { session.setActionHandler('hangup', () => { void finishCall(); }); } catch { /* Action support varies by browser. */ }
}

function clearMediaSession() {
  mediaSessionActive = false;
  if ('mediaSession' in navigator) {
    try {
      navigator.mediaSession.metadata = null;
      navigator.mediaSession.playbackState = 'none';
    } catch { /* Media Session may be partially implemented. */ }
    for (const action of ['pause', 'play', 'hangup']) {
      try { navigator.mediaSession.setActionHandler(action, null); } catch { /* Some browsers reject unsupported handlers. */ }
    }
  }
  updateBackgroundStatus();
}

function makeSilentWavUrl() {
  const sampleRate = 48000;
  const sampleCount = sampleRate;
  const dataSize = sampleCount * 2;
  const buffer = new ArrayBuffer(44 + dataSize);
  const view = new DataView(buffer);
  const write = (offset, value) => { for (let i = 0; i < value.length; i += 1) view.setUint8(offset + i, value.charCodeAt(i)); };
  write(0, 'RIFF'); view.setUint32(4, 36 + dataSize, true); write(8, 'WAVE');
  write(12, 'fmt '); view.setUint32(16, 16, true); view.setUint16(20, 1, true);
  view.setUint16(22, 1, true); view.setUint32(24, sampleRate, true);
  view.setUint32(28, sampleRate * 2, true); view.setUint16(32, 2, true); view.setUint16(34, 16, true);
  write(36, 'data'); view.setUint32(40, dataSize, true);
  return URL.createObjectURL(new Blob([buffer], { type: 'audio/wav' }));
}

function startKeepAliveAudio() {
  if (!keepAliveAudio) {
    try {
      keepAliveObjectUrl = makeSilentWavUrl();
      keepAliveAudio = document.createElement('audio');
      keepAliveAudio.src = keepAliveObjectUrl;
      keepAliveAudio.loop = true;
      keepAliveAudio.preload = 'auto';
      keepAliveAudio.playsInline = true;
      keepAliveAudio.setAttribute('aria-hidden', 'true');
      keepAliveAudio.style.display = 'none';
      keepAliveAudio.addEventListener('play', updateBackgroundStatus);
      keepAliveAudio.addEventListener('pause', updateBackgroundStatus);
      document.body.append(keepAliveAudio);
    } catch (error) {
      logPc(`keep-alive setup failed error=${error?.message || 'unavailable'}`);
      stopKeepAliveAudio();
      return;
    }
  }
  try {
    const result = keepAliveAudio.play();
    if (result?.catch) result.catch((error) => {
      logPc(`keep-alive play failed error=${error?.message || 'unavailable'}`);
      updateBackgroundStatus();
    });
    updateBackgroundStatus();
    logPc('keep-alive audio play requested');
  } catch (error) {
    logPc(`keep-alive play failed error=${error?.message || 'unavailable'}`);
    updateBackgroundStatus();
  }
}

function stopKeepAliveAudio() {
  if (keepAliveAudio) {
    try { keepAliveAudio.pause(); keepAliveAudio.removeAttribute('src'); keepAliveAudio.load(); } catch { /* Cleanup is best effort. */ }
    keepAliveAudio.remove();
    keepAliveAudio = null;
  }
  if (keepAliveObjectUrl) {
    try { URL.revokeObjectURL(keepAliveObjectUrl); } catch { /* Object URL cleanup is best effort. */ }
    keepAliveObjectUrl = '';
  }
  updateBackgroundStatus();
}

function updateParticipantCountAndSpeaking(id, speaking) {
  const participant = participants.get(id);
  if (!participant) return;
  const isSpeaking = Boolean(speaking && !(participant.isLocal && participant.muted));
  if (participant.speaking === isSpeaking) return;
  participant.speaking = isSpeaking;
  participantCards.get(id)?.avatar.classList.toggle('is-speaking', isSpeaking);
}

function updateLocalParticipant() {
  const entry = Array.from(participants.entries()).find(([, participant]) => participant.isLocal);
  if (!entry) return;
  const [id, participant] = entry;
  participant.name = localDisplayName || participant.name;
  participant.muted = Boolean(localStream?.getAudioTracks().some((track) => !track.enabled));
  desktopReportState();
  if (participant.muted) participant.speaking = false;
  renderParticipants();
  if (participant.muted) updateParticipantCountAndSpeaking(id, false);
}

function setMicrophoneMuted(muted) {
  if (!localStream) return;
  localStream.getAudioTracks().forEach((track) => { track.enabled = !muted; });
  muteButton.setAttribute('aria-pressed', String(muted));
  setMuteLabel(muted);
  send({ type: 'mute', muted });
  updateLocalParticipant();
  const localEntry = Array.from(participants.entries()).find(([, participant]) => participant.isLocal);
  if (localEntry && !muted) updateParticipantCountAndSpeaking(localEntry[0], false);
}

function toggleMicrophoneMute() {
  if (!localStream) return;
  const muted = localStream.getAudioTracks().every((track) => !track.enabled);
  setMicrophoneMuted(!muted);
}

// Android can suspend the shared AudioContext (audio focus change, notification, call). The music path runs
// through it, so it is resumed again right away instead of waiting for the next page resume event.
function onSharedAudioContextState() {
  const ctx = audioContext;
  if (!ctx) return;
  logPc(`audio context state=${ctx.state}`);
  if (ctx.state !== 'suspended' && ctx.state !== 'interrupted') return;
  if (!roomCode || manuallyLeaving) return;
  setTimeout(() => {
    if (audioContext === ctx && ctx.state !== 'running' && ctx.state !== 'closed') ctx.resume().catch(() => {});
  }, 500);
}

async function resumeSharedAudioContext() {
  const AudioContextClass = window.AudioContext || window.webkitAudioContext;
  if (!AudioContextClass) return;
  try {
    if (!audioContext || audioContext.state === 'closed') {
      // 'playback' gives Web Audio a larger output buffer: fewer crackles on phones, and nothing here needs low latency.
      try { audioContext = new AudioContextClass({ latencyHint: 'playback' }); }
      catch { audioContext = new AudioContextClass(); }
      audioContext.addEventListener('statechange', onSharedAudioContextState);
    }
    if (audioContext.state === 'suspended') await audioContext.resume();
  } catch { /* Speaking indicators are optional if Web Audio is unavailable. */ }
}

function disconnectAnalyser(key) {
  const state = analysers.get(key);
  if (!state) return;
  try { state.source.disconnect(); } catch { /* The source may already be disconnected. */ }
  try { state.analyser.disconnect(); } catch { /* The analyser may already be disconnected. */ }
  analysers.delete(key);
  if (key !== 'local') updateParticipantCountAndSpeaking(key, false);
}

function createAnalyser(key, stream) {
  disconnectAnalyser(key);
  if (!audioContext || !stream) return;
  try {
    const source = audioContext.createMediaStreamSource(stream);
    const analyser = audioContext.createAnalyser();
    analyser.fftSize = 512;
    source.connect(analyser);
    analysers.set(key, { source, analyser, data: new Float32Array(analyser.fftSize), lastLoudAt: 0 });
  } catch { /* Device or browser restrictions must not interrupt the call. */ }
}

function startSpeakingMonitor() {
  clearInterval(speakingTimer);
  speakingTimer = setInterval(() => {
    if (document.hidden) return; // nobody sees the speaking rings: save the battery
    const now = performance.now();
    for (const [key, state] of analysers) {
      const participantId = key === 'local'
        ? Array.from(participants.entries()).find(([, participant]) => participant.isLocal)?.[0]
        : key;
      if (!participantId) continue;
      const participant = participants.get(participantId);
      if (!participant) continue;
      let speaking = false;
      if (!(participant.isLocal && participant.muted)) {
        try {
          state.analyser.getFloatTimeDomainData(state.data);
          let sum = 0;
          for (const sample of state.data) sum += sample * sample;
          const rms = Math.sqrt(sum / state.data.length);
          if (rms > 0.025) state.lastLoudAt = now;
          speaking = state.lastLoudAt > 0 && now - state.lastLoudAt < 300;
        } catch { /* Skip a sample if the browser cannot read it. */ }
      } else state.lastLoudAt = 0;
      updateParticipantCountAndSpeaking(participantId, speaking);
    }
  }, 150);
}

function clearParticipants() {
  participants.clear();
  participantCards.clear();
  participantsList.replaceChildren();
  participantCount.textContent = tn('participants', 0);
}

function saveDeviceIds() {
  try {
    localStorage.setItem('socialka-microphone-id', selectedMicrophoneId);
    localStorage.setItem('socialka-speaker-id', selectedSpeakerId);
  } catch { /* Storage may be unavailable in private browsing. */ }
}

function deviceLabel(device, index, kind) {
  if (device.label) return device.label;
  return `${t(kind)} ${index + 1}`;
}

function fillDeviceSelect(select, devices, kind, selectedId) {
  select.replaceChildren(new Option(t('System default'), ''));
  devices.filter((device) => device.deviceId && device.deviceId !== 'default').forEach((device, index) => {
    select.add(new Option(deviceLabel(device, index, kind), device.deviceId));
  });
  select.value = devices.some((device) => device.deviceId === selectedId) ? selectedId : '';
}

function speakerSelectionSupported() {
  return (typeof HTMLMediaElement !== 'undefined' && typeof HTMLMediaElement.prototype.setSinkId === 'function') ||
    Array.from(remoteAudioByPeer.values()).some((audio) => typeof audio.setSinkId === 'function');
}

async function applySpeakerOutput(deviceId = selectedSpeakerId) {
  if (!speakerSelectionSupported()) return;
  const targets = new Set([...remoteAudioByPeer.values(), ...(typeof musicOutputElements !== 'undefined' ? musicOutputElements : []), ...(typeof screenOutputElements !== 'undefined' ? screenOutputElements : [])]);
  await Promise.all(Array.from(targets, (audio) => audio.setSinkId(deviceId || '')));
}

function createRemoteAudioElement(peerId) {
  let audio = remoteAudioByPeer.get(peerId);
  if (audio) return audio;
  audio = document.createElement('audio');
  audio.autoplay = true;
  audio.playsInline = true;
  audio.dataset.peerId = peerId;
  audio.setAttribute('aria-label', `Audio from ${participants.get(peerId)?.name || 'participant'}`);
  remoteAudioContainer.append(audio);
  remoteAudioByPeer.set(peerId, audio);
  audio.volume = remoteVolumes.get(peerId) ?? 1;
  if (typeof audio.setSinkId === 'function' && selectedSpeakerId) {
    try {
      Promise.resolve(audio.setSinkId(selectedSpeakerId)).catch((error) => logPc(`speaker restore failed peer=${String(peerId).slice(0, 12)} error=${error?.message || 'unavailable'}`));
    } catch (error) { logPc(`speaker restore failed peer=${String(peerId).slice(0, 12)} error=${error?.message || 'unavailable'}`); }
  }
  return audio;
}

function removeRemoteAudioElement(peerId) {
  const audio = remoteAudioByPeer.get(peerId);
  if (!audio) return;
  audio.pause();
  audio.srcObject = null;
  audio.remove();
  remoteAudioByPeer.delete(peerId);
}

async function refreshAudioDevices() {
  const mediaDevices = navigator.mediaDevices;
  if (!mediaDevices?.enumerateDevices) {
    microphoneSelect.disabled = true;
    speakerSelect.disabled = true;
    deviceHint.textContent = t('Audio device selection is not available in this browser.');
    speakerHint.hidden = false;
    speakerHint.textContent = t('Speaker selection is not supported in this browser. Use the system sound settings.');
    return;
  }

  try {
    const devices = await mediaDevices.enumerateDevices();
    const inputs = devices.filter((device) => device.kind === 'audioinput');
    const outputs = devices.filter((device) => device.kind === 'audiooutput');
    const inputIds = new Set(inputs.map((device) => device.deviceId));
    const outputIds = new Set(outputs.map((device) => device.deviceId));

    if (microphonePermissionGranted && selectedMicrophoneId && !inputIds.has(selectedMicrophoneId)) {
      selectedMicrophoneId = '';
      saveDeviceIds();
    }
    if (microphonePermissionGranted && selectedSpeakerId && !outputIds.has(selectedSpeakerId)) {
      selectedSpeakerId = '';
      saveDeviceIds();
      try { await applySpeakerOutput(''); } catch { /* A removed output falls back to the system default. */ }
    }

    fillDeviceSelect(microphoneSelect, inputs, 'Microphone', selectedMicrophoneId);
    microphoneSelect.disabled = inputs.length === 0;
    if (!inputs.length) deviceHint.textContent = t('No microphone devices are available.');
    else if (!microphonePermissionGranted && inputs.every((device) => !device.label)) {
      deviceHint.textContent = t('Microphone names appear after microphone permission is granted.');
    } else deviceHint.textContent = '';

    fillDeviceSelect(speakerSelect, outputs, 'Speaker', selectedSpeakerId);
    speakerSelect.disabled = !speakerSelectionSupported() || outputs.length === 0;
    speakerHint.hidden = speakerSelectionSupported();
    speakerHint.textContent = speakerSelectionSupported()
      ? (outputs.length ? '' : t('No speaker devices are available; using the system default.'))
      : t('Speaker selection is not supported in this browser. Use the system sound settings.');
    if (speakerSelectionSupported() && !selectedSpeakerId && outputs.length === 0) speakerHint.hidden = false;

    if (speakerSelectionSupported() && (!selectedSpeakerId || outputIds.has(selectedSpeakerId))) {
      try {
        await applySpeakerOutput(selectedSpeakerId);
      } catch {
        if (selectedSpeakerId) {
          showDeviceMessage(t('Could not restore the saved speaker. Using the system output.'));
        }
      }
    }
  } catch {
    deviceHint.textContent = t('Could not list audio devices. Check browser permissions and try again.');
  }
}

async function captureAudio(mode, deviceId = selectedMicrophoneId, allowDefaultFallback = false) {
  const makeStream = (selectedId) => navigator.mediaDevices.getUserMedia({
    audio: {
      ...AUDIO_MODES[mode].constraints,
      ...(selectedId ? { deviceId: { exact: selectedId } } : {})
    },
    video: false
  });
  let stream;
  let usedDeviceId = deviceId;
  try {
    stream = await makeStream(deviceId);
  } catch (error) {
    if (!deviceId || !allowDefaultFallback || !['NotFoundError', 'DevicesNotFoundError', 'OverconstrainedError'].includes(error.name)) throw error;
    stream = await makeStream('');
    usedDeviceId = '';
  }
  for (const track of stream.getAudioTracks()) {
    try { track.contentHint = AUDIO_MODES[mode].contentHint; } catch { /* contentHint is optional. */ }
  }
  microphonePermissionGranted = true;
  await refreshAudioDevices();
  return { stream, deviceId: usedDeviceId };
}

function watchMicrophoneTrack(track) {
  const logTrackEvent = (eventName) => {
    if (localStream?.getAudioTracks()[0] !== track || manuallyLeaving) return;
    logPc(`local microphone ${eventName} readyState=${track.readyState} muted=${track.muted}`);
    void checkLocalTrackHealth(`track ${eventName}`, track);
  };
  track.addEventListener('ended', () => logTrackEvent('ended'));
  track.addEventListener('mute', () => logTrackEvent('mute'));
  track.addEventListener('unmute', () => logTrackEvent('unmute'));
}

function logLocalTrackSettings(reason) {
  const track = localStream?.getAudioTracks()[0];
  if (!track) { logPc(`local track settings unavailable reason=${reason}`); return; }
  let settings = {};
  try { settings = track.getSettings(); } catch { /* Settings are diagnostic only. */ }
  const fields = {
    deviceId: settings.deviceId,
    label: track.label,
    channelCount: settings.channelCount,
    sampleRate: settings.sampleRate,
    echoCancellation: settings.echoCancellation,
    noiseSuppression: settings.noiseSuppression,
    autoGainControl: settings.autoGainControl,
    latency: settings.latency
  };
  logPc(`local track settings reason=${reason} ${Object.entries(fields).filter(([, value]) => value !== undefined && value !== '').map(([key, value]) => `${key}=${key === 'label' ? JSON.stringify(value) : value}`).join(' ')}`);
}

async function recoverLocalMicrophone(reason) {
  if (microphoneRecoveryPromise) return microphoneRecoveryPromise;
  if (!localStream || manuallyLeaving) return false;
  recoveringMicrophone = true;
  microphoneRecoveryPromise = (async () => {
    const oldTrack = localStream?.getAudioTracks()[0];
    logPc(`local microphone recovery start reason=${reason} deviceId=${selectedMicrophoneId || 'default'}`);
    try {
      const capture = await captureAudio(selectedMode, selectedMicrophoneId, true);
      await replaceLocalStream(capture.stream);
      selectedMicrophoneId = capture.deviceId;
      saveDeviceIds();
      microphoneSelect.value = selectedMicrophoneId;
      logLocalTrackSettings(`recovery: ${reason}`);
      logPc(`local microphone recovery complete reason=${reason}`);
      if (oldTrack && oldTrack.readyState !== 'ended') oldTrack.stop();
      return true;
    } catch (error) {
      logPc(`local microphone recovery failed reason=${reason} error=${error?.message || 'unavailable'}`);
      showDeviceMessage(t('Microphone recovery failed. Check microphone permission and device settings.'));
      return false;
    }
  })();
  try { return await microphoneRecoveryPromise; }
  finally { microphoneRecoveryPromise = null; recoveringMicrophone = false; }
}

async function checkLocalTrackHealth(reason, expectedTrack = null) {
  const track = localStream?.getAudioTracks()[0];
  if (expectedTrack && track !== expectedTrack) return;
  const healthy = Boolean(track && track.readyState === 'live' && !track.muted);
  logPc(`local microphone health reason=${reason} live=${Boolean(track && track.readyState === 'live')} systemMuted=${Boolean(track?.muted)}`);
  if (!healthy) await recoverLocalMicrophone(reason);
}

async function replaceLocalStream(nextStream) {
  const nextTrack = nextStream.getAudioTracks()[0];
  if (!nextTrack) {
    nextStream.getTracks().forEach((track) => track.stop());
    throw new Error('No audio track was captured.');
  }
  const oldStream = localStream;
  const oldTrack = oldStream?.getAudioTracks()[0] || null;
  nextTrack.enabled = oldTrack ? oldTrack.enabled : true;
  const replaced = [];
  try {
    for (const connection of peerConnections.values()) {
      const parts = peerParts.get(connection);
      const senders = parts ? [parts.mic.sender] : connection.getSenders().filter((item) => item.track?.kind === 'audio');
      for (const sender of senders) {
        await sender.replaceTrack(nextTrack);
        replaced.push(sender);
      }
    }
  } catch (error) {
    for (const sender of replaced) {
      try { await sender.replaceTrack(oldTrack); } catch { /* Keep the existing stream if rollback is unavailable. */ }
    }
    nextStream.getTracks().forEach((track) => track.stop());
    throw error;
  }

  localStream = nextStream;
  watchMicrophoneTrack(nextTrack);
  if (audioContext) createAnalyser('local', nextStream);
  updateLocalParticipant();
  oldStream?.getTracks().forEach((track) => track.stop());
}

function showDeviceMessage(message) {
  settingsStatus.textContent = message;
  joinStatus.textContent = message;
  modeError.textContent = message;
  clearTimeout(deviceMessageTimer);
  deviceMessageTimer = setTimeout(() => {
    settingsStatus.textContent = '';
    joinStatus.textContent = '';
    modeError.textContent = '';
  }, 5000);
}

function openAudioSettings(button) {
  settingsReturnFocus = button;
  const inCall = !callScreen.hidden;
  settingsRoomGroup.hidden = !inCall;
  for (const element of audioSettings.querySelectorAll('[data-call-only]')) element.hidden = !inCall;
  audioSettings.hidden = false;
  settingsClose.focus();
  void refreshAudioDevices();
  updatePlaybackBufferUI();
}

function closeAudioSettings() {
  audioSettings.hidden = true;
  settingsReturnFocus?.focus();
}

async function changeMicrophone(deviceId, { showError = true } = {}) {
  try {
    const capture = await captureAudio(selectedMode, deviceId, false);
    await replaceLocalStream(capture.stream);
    selectedMicrophoneId = capture.deviceId;
    saveDeviceIds();
    await refreshAudioDevices();
    logLocalTrackSettings('microphone change');
    return true;
  } catch (error) {
    microphoneSelect.value = selectedMicrophoneId;
    if (showError) showDeviceMessage(t('Could not switch microphone. The current microphone is still in use.'));
    return false;
  }
}

function mungeOpusSdp(sdp) {
  // These fmtp values say what we want to RECEIVE: the other side's encoder follows them.
  // So stereo is always requested, even in Voice mode. Our own bitrate is limited by applyAudioBitrate().
  if (!sdp) return sdp;
  const lines = sdp.split('\r\n');
  const starts = [];
  lines.forEach((line, index) => { if (line.startsWith('m=')) starts.push(index); });
  const result = lines.slice(0, starts[0] ?? lines.length);
  let audioLineIndex = 0;
  starts.forEach((startIndex, position) => {
    const section = lines.slice(startIndex, starts[position + 1] ?? lines.length);
    if (section[0].startsWith('m=audio')) {
      // The first audio m-line is the microphone; later ones are music and screen sound (they must never be cut by DTX).
      result.push(...mungeOpusSection(section, { dtx: audioLineIndex === 0 && voiceDtxWanted() }));
      audioLineIndex += 1;
    }
    else if (section[0].startsWith('m=video')) result.push(...mungeVideoSection(section, { startKbps: 1000 }));
    else result.push(...section);
  });
  return result.join('\r\n');
}

// Opus DTX: while a person is silent or muted, almost no packets are sent (instead of 50 per second per listener).
// It is the biggest saver of CPU, radio and battery in a room where most people are quiet most of the time.
// Only in Voice mode; set localStorage 'socialka-dtx' to '0' to switch it off.
function voiceDtxWanted() {
  try { if (localStorage.getItem('socialka-dtx') === '0') return false; } catch { /* Storage is optional. */ }
  return selectedMode === 'voice';
}

function mungeOpusSection(lines, { dtx = false } = {}) {
  // Change only the requested Opus fmtp keys within one audio m-line.
  lines = lines.slice();
  const opus = lines.find((line) => /^a=rtpmap:\d+ opus\/48000(?:\/\d+)?$/i.test(line));
  if (!opus) return lines;
  const payload = opus.match(/^a=rtpmap:(\d+)/i)[1];
  const fmtpIndex = lines.findIndex((line) => line.startsWith(`a=fmtp:${payload} `) || line === `a=fmtp:${payload}`);
  const values = { useinbandfec: '1', usedtx: dtx ? '1' : '0', stereo: '1', 'sprop-stereo': '1', maxaveragebitrate: '128000' };
  if (fmtpIndex < 0) {
    const opusIndex = lines.indexOf(opus);
    lines.splice(opusIndex + 1, 0, `a=fmtp:${payload} ${Object.entries(values).map(([key, value]) => `${key}=${value}`).join(';')}`);
  } else {
    const prefix = `a=fmtp:${payload}`;
    const suffix = lines[fmtpIndex].slice(prefix.length);
    const leading = suffix.match(/^\s*/)[0];
    const params = suffix.slice(leading.length).split(';').filter((part) => part.trim());
    const updates = { ...values };
    const found = new Set();
    const changed = params.flatMap((part) => {
      const match = part.match(/^(\s*)([^=\s]+)(\s*=\s*)(.*)$/);
      if (!match || !Object.prototype.hasOwnProperty.call(updates, match[2].toLowerCase())) return [part];
      const key = match[2].toLowerCase();
      found.add(key);
      return [`${match[1]}${match[2]}${match[3]}${updates[key]}`];
    });
    for (const [key, value] of Object.entries(updates)) {
      if (!found.has(key)) changed.push(`${key}=${value}`);
    }
    lines[fmtpIndex] = `${prefix}${leading}${changed.join(';')}`;
  }
  return lines;
}

// Music bitrate per listener shrinks as the room grows: every extra person means one more copy of the stream to upload.
function musicBitrateForRoom() {
  const peers = peerConnections.size;
  if (peers >= 6) return 64000;
  if (peers >= 4) return 96000;
  return MUSIC_BITRATE;
}

function refreshAudioBitrates(except = null) {
  for (const connection of peerConnections.values()) if (connection !== except) void applyAudioBitrate(connection);
  // The number of people in the room is also what splits the screen-sharing bitrate.
  screenOnPeersChanged();
  cameraOnPeersChanged();
}

async function applyAudioBitrate(connection, mode = selectedMode) {
  try {
    const parts = peerParts.get(connection);
    // Voice is always sent with high priority and music with low priority, so when the upload is tight, voice is served first.
    const targets = parts
      ? [[parts.mic.sender, AUDIO_MODES[mode].maxBitrate, 'high'], ...(parts.music ? [[parts.music.sender, musicBitrateForRoom(), 'low']] : [])]
      : connection.getSenders().filter((sender) => sender.track?.kind === 'audio').map((sender) => [sender, AUDIO_MODES[mode].maxBitrate, 'high']);
    for (const [sender, bitrate, priority] of targets) {
      const parameters = sender.getParameters();
      if (!parameters.encodings?.length) parameters.encodings = [{}];
      for (const encoding of parameters.encodings) {
        encoding.maxBitrate = bitrate;
        encoding.priority = priority;
        encoding.networkPriority = priority;
      }
      try { await sender.setParameters(parameters); }
      catch (error) {
        // Some browsers reject the priority fields: keep the bitrate limit at least.
        try {
          const fallback = sender.getParameters();
          if (!fallback.encodings?.length) fallback.encodings = [{}];
          for (const encoding of fallback.encodings) { encoding.maxBitrate = bitrate; delete encoding.priority; delete encoding.networkPriority; }
          await sender.setParameters(fallback);
        } catch (fallbackError) { console.warn('Could not set audio bitrate:', fallbackError); }
      }
    }
  } catch (error) {
    console.warn('Could not set audio bitrate:', error);
  }
}

async function selectAudioMode(mode) {
  if (!Object.prototype.hasOwnProperty.call(AUDIO_MODES, mode) || mode === selectedMode) return;
  if (!localStream) {
    selectedMode = mode;
    saveMode(mode);
    updateModeUI();
    return;
  }

  modeButtons.forEach((button) => { button.disabled = true; });
  modeError.textContent = '';
  try {
    const capture = await captureAudio(mode, selectedMicrophoneId, true);
    await replaceLocalStream(capture.stream);
    selectedMode = mode;
    selectedMicrophoneId = capture.deviceId;
    saveMode(mode);
    saveDeviceIds();
    updateModeUI();
    await Promise.all(Array.from(peerConnections.values(), (connection) => applyAudioBitrate(connection, mode)));
    logLocalTrackSettings('mode change');
  } catch (error) {
    modeError.textContent = t('Could not switch audio mode. Keeping the current microphone.');
    clearTimeout(modeErrorTimer);
    modeErrorTimer = setTimeout(() => { modeError.textContent = ''; }, 5000);
    console.warn('Audio mode switch failed:', error);
  } finally {
    modeButtons.forEach((button) => { button.disabled = false; });
  }
}

function appendDebugLog(category, message) {
  const line = `${new Date().toLocaleTimeString()} ${message}`;
  debugLines.push(line);
  if (debugLines.length > 100) debugLines.splice(0, debugLines.length - 100);
  debugLog.textContent = debugLines.join('\n');
  debugLog.scrollTop = debugLog.scrollHeight;
  console.log(`[${category}] ${line}`);
}

function logWs(message) {
  appendDebugLog('ws', message);
}

function logPc(message) {
  appendDebugLog('pc', message);
}

function nativeCallService() {
  return window.Capacitor?.Plugins?.CallService || null;
}

async function startNativeCallService() {
  if (!isNativeApp()) return;
  if (nativeServiceStarted || nativeServiceStarting) return;
  const plugin = nativeCallService();
  if (!plugin?.start) {
    logPc('native call service start failed error=plugin unavailable');
    return;
  }
  nativeServiceStarting = true;
  try {
    const result = await plugin.start({ title: roomCode });
    nativeServiceStarted = true;
    logPc(`native call service start result=${JSON.stringify(result || {})}`);
  } catch (error) {
    nativeServiceStarted = false;
    logPc(`native call service start error=${error?.message || 'unknown error'}`);
  } finally { nativeServiceStarting = false; }
}

async function stopNativeCallService() {
  if (!isNativeApp()) return;
  const plugin = nativeCallService();
  nativeServiceStarted = false;
  if (!plugin?.stop) {
    logPc('native call service stop failed error=plugin unavailable');
    return;
  }
  try {
    const result = await plugin.stop();
    logPc(`native call service stop result=${JSON.stringify(result || {})}`);
  } catch (error) {
    logPc(`native call service stop error=${error?.message || 'unknown error'}`);
  }
}

function batteryHintDismissed() {
  try { return localStorage.getItem('socialka-battery-hint-dismissed') === 'true'; }
  catch { return false; }
}

function dismissBatteryHint() {
  try { localStorage.setItem('socialka-battery-hint-dismissed', 'true'); } catch { /* Storage is optional. */ }
  batteryHint.hidden = true;
}

async function refreshBatteryHint() {
  if (!isNativeApp() || batteryHintDismissed()) {
    batteryHint.hidden = true;
    return;
  }
  const plugin = nativeCallService();
  if (!plugin?.isIgnoringBatteryOptimizations) {
    logPc('battery optimization status unavailable error=plugin unavailable');
    batteryHint.hidden = false;
    return;
  }
  try {
    const result = await plugin.isIgnoringBatteryOptimizations();
    logPc(`ignoring battery optimizations=${Boolean(result?.value)}`);
    batteryHint.hidden = Boolean(result?.value);
    if (result?.value) dismissBatteryHint();
  } catch (error) {
    logPc(`battery optimization status error=${error?.message || 'unknown error'}`);
    batteryHint.hidden = false;
  }
}

async function openBatterySettings() {
  const plugin = nativeCallService();
  if (!plugin?.openBatterySettings) return;
  try {
    const result = await plugin.openBatterySettings();
    logPc(`battery settings open result=${JSON.stringify(result || {})}`);
  } catch (error) { logPc(`battery settings open error=${error?.message || 'unknown error'}`); }
}

async function copyDebugLog() {
  const text = debugLines.join('\n');
  try {
    if (navigator.clipboard?.writeText) await navigator.clipboard.writeText(text);
    else {
      const temporary = document.createElement('textarea');
      temporary.value = text;
      temporary.setAttribute('readonly', '');
      temporary.style.position = 'fixed';
      temporary.style.opacity = '0';
      document.body.append(temporary);
      temporary.select();
      const copied = document.execCommand('copy');
      temporary.remove();
      if (!copied) throw new Error('Clipboard copy failed.');
    }
    debugCopyStatus.textContent = t('Log copied.');
  } catch {
    debugCopyStatus.textContent = t('Could not copy the log.');
  }
}

let lastServerStatus = 'Connecting';
let lastAudioStatus = { text: 'Connecting', state: 'connecting' };

// One friendly status for the call screen; the two detailed ones live in Settings > Advanced.
function updateStatusPill() {
  if (!statusPill) return;
  let text = lastAudioStatus.text;
  let tone = 'warn';
  if (lastServerStatus === 'Reconnecting') text = 'Reconnecting';
  else if (lastServerStatus === 'Connected' && lastAudioStatus.state === 'connecting' && peerConnections.size === 0) { text = 'Waiting for friends'; tone = 'ok'; }
  else if (lastAudioStatus.state === 'connected') tone = 'ok';
  else if (lastAudioStatus.state === 'failed' || lastAudioStatus.state === 'disconnected') tone = 'bad';
  statusPillText.textContent = t(text);
  statusPill.className = `status-pill ${tone}`;
}

function setServerStatus(text) {
  lastServerStatus = text;
  serverStatus.textContent = t(text);
  serverStatus.className = `status-value ${text.toLowerCase().replace(/\s+/g, '-')}`;
  updateStatusPill();
}

function setAudioStatus(text, state = text.toLowerCase()) {
  lastAudioStatus = { text, state };
  callStatus.textContent = t(text);
  callStatus.className = `status-value ${state}`;
  statusDot.className = `status-dot${state ? ` ${state}` : ''}`;
  updateStatusPill();
}

function updateAudioStatus() {
  if (audioLost) return;
  const states = Array.from(peerConnections.values(), (peer) => peer.connectionState);
  if (states.includes('connected')) setAudioStatus('Connected', 'connected');
  else if (states.includes('failed')) setAudioStatus('Failed', 'failed');
  else if (states.includes('disconnected')) setAudioStatus('Disconnected', 'disconnected');
  else setAudioStatus('Connecting', 'connecting');
}

function send(message, targetSocket = socket) {
  if (targetSocket?.readyState !== WebSocket.OPEN) return;
  const detail = message.target ? ` target=${String(message.target).slice(0, 12)}` : '';
  logWs(`send ${message.type}${detail}`);
  try { targetSocket.send(JSON.stringify(message)); }
  catch (error) {
    logWs(`send error type=${message.type} error=${error.message}`);
    if (targetSocket === socket) targetSocket.close();
  }
}

function clearPeerRecovery(peerId) {
  clearTimeout(peerRecoveryTimers.get(peerId));
  peerRecoveryTimers.delete(peerId);
}

function showAudioLost(peerId) {
  if (Array.from(peerConnections.values()).some((peer) => peer.connectionState === 'connected')) {
    updateAudioStatus();
    return;
  }
  audioLost = true;
  setAudioStatus('Audio lost', 'failed');
  rejoinButton.hidden = false;
  logPc(`audio lost peer=${String(peerId).slice(0, 12)}`);
}

function isPeerOfferInitiator(peerId) {
  return offerInitiatedPeers.has(peerId);
}

async function attemptIceRestart(peerId, connection) {
  if (connection.connectionState === 'connected') return;
  // The offer cannot be delivered without signaling: keep the attempt for after the reconnect.
  if (socket?.readyState !== WebSocket.OPEN) return;
  if (iceRestartAttempts.has(peerId)) {
    showAudioLost(peerId);
    return;
  }
  iceRestartAttempts.add(peerId);
  logPc(`ICE restart attempt peer=${String(peerId).slice(0, 12)}`);
  try {
    const offer = await connection.createOffer({ iceRestart: true });
    await connection.setLocalDescription({ type: offer.type, sdp: mungeOpusSdp(offer.sdp) });
    send({ type: 'offer', target: peerId, description: connection.localDescription });
    clearPeerRecovery(peerId);
    peerRecoveryTimers.set(peerId, setTimeout(() => {
      peerRecoveryTimers.delete(peerId);
      if (connection.connectionState !== 'connected') showAudioLost(peerId);
    }, 10000));
  } catch (error) {
    logPc(`ICE restart failed peer=${String(peerId).slice(0, 12)} error=${error.message}`);
    showAudioLost(peerId);
  }
}

function schedulePeerRecovery(peerId, connection, state) {
  clearPeerRecovery(peerId);
  const isOfferer = isPeerOfferInitiator(peerId);
  const delay = state === 'failed' ? (isOfferer ? 0 : 10000) : 5000;
  peerRecoveryTimers.set(peerId, setTimeout(() => {
    peerRecoveryTimers.delete(peerId);
    if (connection !== peerConnections.get(peerId) || connection.connectionState === 'connected') return;
    if (isOfferer) void attemptIceRestart(peerId, connection);
    else if (state === 'disconnected') {
      // Let the first participant's restart offer complete before exposing Rejoin.
      peerRecoveryTimers.set(peerId, setTimeout(() => {
        peerRecoveryTimers.delete(peerId);
        if (connection.connectionState !== 'connected') showAudioLost(peerId);
      }, 10000));
    } else showAudioLost(peerId);
  }, delay));
}

// Keeping the screen on is the biggest heat and battery cost of a long call. The Android app has a foreground service
// that holds the call alive, so there it is off by default; browsers and iPhone keep it on (they need it for the microphone).
const KEEP_SCREEN_KEY = 'socialka-keep-screen-on';
function keepScreenOnWanted() {
  let saved = '';
  try { saved = localStorage.getItem(KEEP_SCREEN_KEY) || ''; } catch { /* Storage is optional. */ }
  if (saved === '1') return true;
  if (saved === '0') return false;
  return !(isNativeApp() && /android/i.test(navigator.userAgent));
}

async function acquireWakeLock() {
  if (!roomCode || manuallyLeaving) return;
  if (!keepScreenOnWanted()) return;
  if (!('wakeLock' in navigator) || !navigator.wakeLock?.request) {
    logPc('screen wake lock unsupported');
    return;
  }
  try {
    if (wakeLockSentinel && !wakeLockSentinel.released) return;
    const sentinel = await navigator.wakeLock.request('screen');
    wakeLockSentinel = sentinel;
    sentinel.addEventListener('release', () => {
      if (wakeLockSentinel === sentinel) wakeLockSentinel = null;
      logPc('screen wake lock released');
    }, { once: true });
    logPc('screen wake lock acquired');
  } catch (error) { logPc(`screen wake lock request failed error=${error?.message || 'unavailable'}`); }
}

async function releaseWakeLock() {
  const sentinel = wakeLockSentinel;
  wakeLockSentinel = null;
  if (!sentinel) return;
  try { await sentinel.release(); logPc('screen wake lock release requested'); }
  catch (error) { logPc(`screen wake lock release failed error=${error?.message || 'unavailable'}`); }
}

function handlePageResume(source) {
  if (!roomCode || manuallyLeaving) return;
  logPc(`page resumed event=${source}`);
  void resumeSharedAudioContext();
  musicOnPageResume();
  startKeepAliveAudio();
  void acquireWakeLock();
  void checkLocalTrackHealth(source);
  void refreshBatteryHint();
  if (!socket || socket.readyState === WebSocket.CLOSED || socket.readyState === WebSocket.CLOSING) {
    setServerStatus('Reconnecting');
    if (!reconnectTimer) scheduleReconnect();
  }
  for (const [peerId, connection] of peerConnections) {
    if (connection.connectionState === 'disconnected' || connection.connectionState === 'failed') {
      if (!peerRecoveryTimers.has(peerId)) schedulePeerRecovery(peerId, connection, connection.connectionState);
    }
  }
}

function logLifecycleState(eventName) {
  const track = localStream?.getAudioTracks()[0];
  const trackState = track
    ? `track=${track.readyState} muted=${track.muted} enabled=${track.enabled}`
    : 'track=none';
  const wakeState = !wakeLockSentinel ? 'none' : (wakeLockSentinel.released ? 'released' : 'held');
  const contextState = audioContext?.state || 'none';
  const keepAliveState = !keepAliveAudio ? 'none' : (keepAliveAudio.paused ? 'paused' : 'playing');
  logPc(`lifecycle event=${eventName} visibility=${document.visibilityState} ${trackState} wakeLock=${wakeState} audioContext=${contextState} keepAlive=${keepAliveState}`);
}

function setupPhoneCallHint() {
  const touchDevice = window.matchMedia?.('(pointer: coarse)').matches || 'ontouchstart' in window;
  if (!touchDevice) return;
  phoneCallHint.textContent = ('wakeLock' in navigator && navigator.wakeLock?.request)
    ? t('Keep the screen on for the best audio. Your phone may stop the microphone when the screen is off.')
    : t('Your browser cannot keep the screen on. Keep Socialka open.');
  phoneCallHint.hidden = false;
}

async function logPeerStats(peerId, connection) {
  try {
    const report = await getVoiceStats(connection);
    const stats = Array.from(report.values());
    const transport = stats.find((stat) => stat.type === 'transport' && stat.selectedCandidatePairId);
    const selectedPair = transport
      ? report.get(transport.selectedCandidatePairId)
      : stats.find((stat) => stat.type === 'candidate-pair' && (stat.selected || (stat.nominated && stat.state === 'succeeded')));
    const localCandidate = selectedPair && report.get(selectedPair.localCandidateId);
    const remoteCandidate = selectedPair && report.get(selectedPair.remoteCandidateId);
    const fields = [`peer=${String(peerId).slice(0, 12)}`];
    if (localCandidate?.candidateType || remoteCandidate?.candidateType) {
      fields.push(`pair=${localCandidate?.candidateType || '?'}>${remoteCandidate?.candidateType || '?'}`);
    }
    const protocol = localCandidate?.protocol || remoteCandidate?.protocol;
    if (protocol) fields.push(`protocol=${protocol}`);
    if (Number.isFinite(selectedPair?.currentRoundTripTime)) fields.push(`rtt=${Math.round(selectedPair.currentRoundTripTime * 1000)}ms`);
    const audioInbound = stats.filter((stat) => stat.type === 'inbound-rtp' && (stat.kind === 'audio' || stat.mediaType === 'audio'));
    const lostValues = audioInbound.map((stat) => stat.packetsLost).filter(Number.isFinite);
    if (lostValues.length) fields.push(`audioPacketsLost=${lostValues.reduce((sum, value) => sum + value, 0)}`);
    logPc(`stats ${fields.join(' ')}`);
  } catch (error) {
    logPc(`stats unavailable peer=${String(peerId).slice(0, 12)}${error?.message ? ` error=${error.message}` : ''}`);
  }
}

function startPeerDiagnostics() {
  clearInterval(diagnosticStatsTimer);
  diagnosticStatsTimer = setInterval(() => {
    if (document.hidden) return;
    for (const [peerId, connection] of peerConnections) void logPeerStats(peerId, connection);
  }, 30000);
}

function getNegotiatedOpusFmtp(connection) {
  const sdp = `${connection.localDescription?.sdp || ''}\r\n${connection.remoteDescription?.sdp || ''}`;
  const lines = sdp.split(/\r?\n/);
  for (let index = 0; index < lines.length; index += 1) {
    const match = lines[index].match(/^a=rtpmap:(\d+) opus\/48000/i);
    if (!match) continue;
    const fmtp = lines.find((line) => line.startsWith(`a=fmtp:${match[1]}`));
    if (!fmtp) continue;
    return Object.fromEntries(fmtp.replace(/^a=fmtp:\d+\s*/i, '').split(';').map((part) => part.trim().split('=')).filter(([key]) => key).map(([key, ...value]) => [key.toLowerCase(), value.join('=')]));
  }
  return {};
}

async function updateDropoutDiagnostics() {
  if (document.hidden || audioSettings.hidden) return; // getStats on every peer is costly: only while the settings panel is open
  const inboundRows = [];
  const peerRows = [];
  for (const [peerId, connection] of peerConnections) {
    try {
      const report = await getVoiceStats(connection);
      const stats = Array.from(report.values());
      const inbound = stats.filter((item) => item.type === 'inbound-rtp' && (item.kind === 'audio' || item.mediaType === 'audio'));
      const outbound = stats.filter((item) => item.type === 'outbound-rtp' && (item.kind === 'audio' || item.mediaType === 'audio'));
      const details = [];
      const peerInboundRows = [];
      for (const item of inbound) {
        const fields = [
          ['packetsLost', item.packetsLost], ['packetsReceived', item.packetsReceived],
          ['jitterMs', Number.isFinite(item.jitter) ? item.jitter * 1000 : undefined],
          ['bufferMs', Number.isFinite(item.jitterBufferDelay) && Number.isFinite(item.jitterBufferEmittedCount) && item.jitterBufferEmittedCount > 0 ? item.jitterBufferDelay / item.jitterBufferEmittedCount * 1000 : undefined],
          ['concealedSamples', item.concealedSamples], ['totalSamplesReceived', item.totalSamplesReceived],
          ['insertedSamplesForDeceleration', item.insertedSamplesForDeceleration],
          ['removedSamplesForAcceleration', item.removedSamplesForAcceleration], ['audioLevel', item.audioLevel]
        ];
        const concealment = Number.isFinite(item.concealedSamples) && Number.isFinite(item.totalSamplesReceived) && item.totalSamplesReceived > 0 ? item.concealedSamples / item.totalSamplesReceived * 100 : undefined;
        if (Number.isFinite(concealment)) fields.push(['concealmentPct', concealment]);
        details.push(...fields.filter(([, value]) => Number.isFinite(value)).map(([key, value]) => `${key}=${['jitterMs', 'bufferMs', 'concealmentPct'].includes(key) ? Number(value).toFixed(1) : value}`));
        const denominator = Number.isFinite(item.packetsLost) && Number.isFinite(item.packetsReceived) ? item.packetsLost + item.packetsReceived : 0;
        const inboundRow = {
          lostPct: denominator > 0 ? item.packetsLost / denominator * 100 : undefined,
          jitter: Number.isFinite(item.jitter) ? item.jitter * 1000 : undefined,
          buffer: Number.isFinite(item.jitterBufferDelay) && item.jitterBufferEmittedCount > 0 ? item.jitterBufferDelay / item.jitterBufferEmittedCount * 1000 : undefined,
          concealed: concealment
        };
        inboundRows.push(inboundRow);
        peerInboundRows.push(inboundRow);
      }
      const peerMetric = (key) => {
        const values = peerInboundRows.map((row) => row[key]).filter(Number.isFinite);
        return values.length ? values.reduce((sum, value) => sum + value, 0) / values.length : null;
      };
      const metricText = (value, suffix) => value === null ? '—' : `${value.toFixed(1)}${suffix}`;
      peerRows.push({
        name: participants.get(peerId)?.name || String(peerId).slice(0, 12),
        text: `loss ${metricText(peerMetric('lostPct'), '%')} · jitter ${metricText(peerMetric('jitter'), ' ms')} · buffer ${metricText(peerMetric('buffer'), ' ms')} · concealed ${metricText(peerMetric('concealed'), '%')}`
      });
      const outboundFields = [];
      for (const item of outbound) {
        if (Number.isFinite(item.packetsSent)) outboundFields.push(`packetsSent=${item.packetsSent}`);
        if (Number.isFinite(item.bytesSent) && Number.isFinite(item.timestamp)) {
          const key = `${peerId}:${item.id}`;
          const previous = previousDropoutStats.get(key);
          if (previous && item.timestamp > previous.timestamp && item.bytesSent >= previous.bytesSent) outboundFields.push(`bitrateKbps=${(((item.bytesSent - previous.bytesSent) * 8) / (item.timestamp - previous.timestamp)).toFixed(1)}`);
          previousDropoutStats.set(key, { bytesSent: item.bytesSent, timestamp: item.timestamp });
        }
      }
      if (outbound.length) {
        const fmtp = getNegotiatedOpusFmtp(connection);
        outboundFields.push(`codec=Opus DTX=${fmtp.usedtx === undefined ? 'unknown' : fmtp.usedtx === '0' ? 'off' : 'on'} FEC=${fmtp.useinbandfec === undefined ? 'unknown' : fmtp.useinbandfec === '1' ? 'on' : 'off'}`);
        for (const key of ['stereo', 'sprop-stereo', 'maxaveragebitrate', 'useinbandfec', 'usedtx']) if (fmtp[key] !== undefined) outboundFields.push(`${key}=${fmtp[key]}`);
      }
      void musicDiagnostics(peerId, connection);
      logPc(`audio diagnostics peer=${String(peerId).slice(0, 12)} music=${typeof music !== 'undefined' && music.playing ? 'on' : 'off'} peers=${peerConnections.size} inbound{${details.join(' ') || 'unavailable'}} outbound{${outboundFields.join(' ') || 'unavailable'}}`);
    } catch (error) {
      const name = participants.get(peerId)?.name || String(peerId).slice(0, 12);
      peerRows.push({ name, text: `stats unavailable (${error?.message || 'failed'})` });
      logPc(`audio diagnostics unavailable peer=${String(peerId).slice(0, 12)} error=${error?.message || 'stats failed'}`);
    }
  }
  peerDebugStats.replaceChildren();
  for (const row of peerRows) {
    const line = document.createElement('p');
    line.className = 'peer-debug-stat';
    line.textContent = `${row.name}: ${row.text}`;
    peerDebugStats.append(line);
  }
  const aggregate = (key) => {
    const values = inboundRows.map((row) => row[key]).filter(Number.isFinite);
    return values.length ? values.reduce((sum, value) => sum + value, 0) / values.length : null;
  };
  const loss = aggregate('lostPct');
  const jitter = aggregate('jitter');
  const buffer = aggregate('buffer');
  const concealed = aggregate('concealed');
  dropoutStatsLine.textContent = `loss ${loss === null ? '—' : `${loss.toFixed(1)}%`} · jitter ${jitter === null ? '—' : `${jitter.toFixed(1)} ms`} · buffer ${buffer === null ? '—' : `${buffer.toFixed(1)} ms`} · concealed ${concealed === null ? '—' : `${concealed.toFixed(1)}%`}`;
}

function closePeerConnections() {
  for (const peerId of peerRecoveryTimers.keys()) clearPeerRecovery(peerId);
  for (const timer of peerLeftTimers.values()) clearTimeout(timer);
  peerLeftTimers.clear();
  for (const peerId of peerConnections.keys()) disconnectAnalyser(peerId);
  for (const connection of peerConnections.values()) connection.close();
  peerConnections.clear();
  for (const peerId of Array.from(remoteAudioByPeer.keys())) removeRemoteAudioElement(peerId);
  musicClearAllRemote();
  offerInitiatedPeers.clear();
  remoteVolumes.clear();
  pendingIceCandidates.clear();
  peerDebugStats.replaceChildren();
}

async function applyPendingIce(peerId, connection) {
  const candidates = pendingIceCandidates.get(peerId) || [];
  pendingIceCandidates.delete(peerId);
  for (const candidate of candidates) await connection.addIceCandidate(candidate);
}

// Signaling is back (ours or the peer's): an offer sent while one side was offline was lost, so try again.
function retryIceRestart(peerId, connection) {
  if (!isPeerOfferInitiator(peerId)) return;
  if (connection.connectionState !== 'disconnected' && connection.connectionState !== 'failed') return;
  iceRestartAttempts.delete(peerId);
  void attemptIceRestart(peerId, connection);
}

function createPeerConnection(peerId) {
  if (peerConnections.has(peerId)) return peerConnections.get(peerId);
  // "Hide my IP": only relay candidates, so other participants see the relay server's address instead of this device's.
  const connection = new RTCPeerConnection({ iceServers: ICE_SERVERS, ...(hideIp && iceRelayAvailable ? { iceTransportPolicy: 'relay' } : {}) });
  peerConnections.set(peerId, connection);
  createRemoteAudioElement(peerId);
  // The microphone must be added with addTrack: only such transceivers are matched with an incoming offer.
  const micSender = connection.addTrack(localStream.getAudioTracks()[0], localStream);
  const micTransceiver = connection.getTransceivers().find((item) => item.sender === micSender);
  peerParts.set(connection, { mic: micTransceiver, music: null, screenVideo: null, screenAudio: null, camera: null });
  applyPlaybackBuffer(connection);
  applyAudioBitrate(connection);
  refreshAudioBitrates(connection);
  updatePeerParticipantState(peerId, 'Connecting');

  // Opus bitrate and stereo preferences are applied on each audio sender here.
  // Group chat signaling can be added alongside this per-peer mesh later.
  connection.onicecandidate = ({ candidate }) => {
    if (candidate) send({ type: 'ice', target: peerId, candidate });
  };
  connection.ontrack = (event) => {
    const parts = peerParts.get(connection);
    if (parts && event.transceiver && event.transceiver !== parts.mic) {
      applyPlaybackBuffer(connection);
      const extra = classifyExtraTransceiver(connection, event.transceiver);
      if (extra === 'screenVideo' || extra === 'screenAudio') screenHandleRemoteTrack(peerId, event, extra);
      else if (extra === 'cameraVideo') cameraHandleRemoteTrack(peerId, event);
      else if (extra === 'music') musicHandleRemoteTrack(peerId, event);
      return;
    }
    const { streams } = event;
    if (streams[0]) {
      // Audio from someone who has no card yet: ask the server who is in the room.
      if (!participants.has(peerId)) send({ type: 'peers' });
      applyPlaybackBuffer(connection);
      const audio = createRemoteAudioElement(peerId);
      audio.srcObject = streams[0];
      createAnalyser(peerId, streams[0]);
      audio.play().catch(() => {});
      void applySpeakerOutput(selectedSpeakerId).catch((error) => logPc(`speaker apply failed peer=${String(peerId).slice(0, 12)} error=${error?.message || 'unavailable'}`));
    }
  };
  connection.onconnectionstatechange = () => {
    const state = connection.connectionState;
    logPc(`peer=${String(peerId).slice(0, 12)} connectionState=${state}`);
    updatePeerParticipantState(peerId, state);
    if (state === 'connected') {
      clearPeerRecovery(peerId);
      iceRestartAttempts.delete(peerId);
      audioLost = false;
      rejoinButton.hidden = true;
    } else if (state === 'disconnected' || state === 'failed') {
      schedulePeerRecovery(peerId, connection, state);
    }
    updateAudioStatus();
  };
  connection.oniceconnectionstatechange = () => {
    logPc(`peer=${String(peerId).slice(0, 12)} iceConnectionState=${connection.iceConnectionState}`);
  };
  connection.onsignalingstatechange = () => {
    logPc(`peer=${String(peerId).slice(0, 12)} signalingState=${connection.signalingState}`);
  };
  logPc(`peer=${String(peerId).slice(0, 12)} created connectionState=${connection.connectionState} iceConnectionState=${connection.iceConnectionState} signalingState=${connection.signalingState}`);
  return connection;
}

function updateHideIpUI() {
  const row = document.querySelector('#hide-ip-setting');
  const box = document.querySelector('#hide-ip');
  if (!row || !box) return;
  row.hidden = !iceRelayAvailable;
  box.checked = hideIp;
}

document.querySelector('#hide-ip')?.addEventListener('change', (event) => {
  hideIp = event.target.checked;
  try { localStorage.setItem('socialka-hide-ip', hideIp ? '1' : '0'); } catch { /* Storage is optional. */ }
  logPc(`hide ip ${hideIp ? 'on' : 'off'}`);
});

function supportsPlaybackBuffer(connection = null) {
  try {
    if (typeof RTCRtpReceiver !== 'undefined' && 'jitterBufferTarget' in RTCRtpReceiver.prototype) return true;
    return Boolean(connection?.getReceivers().some((receiver) => 'jitterBufferTarget' in receiver));
  } catch { return false; }
}

function updatePlaybackBufferUI() {
  const supported = supportsPlaybackBuffer() || Array.from(peerConnections.values()).some((connection) => supportsPlaybackBuffer(connection));
  playbackBufferPicker.hidden = !supported;
  playbackBufferButtons.forEach((button) => {
    const selected = button.dataset.playbackBuffer === selectedPlaybackBuffer;
    button.classList.toggle('selected', selected);
    button.setAttribute('aria-checked', String(selected));
  });
}

function applyPlaybackBuffer(connection) {
  let applied = false;
  try {
    for (const receiver of connection.getReceivers()) {
      if (receiver.track?.kind !== 'audio' || !('jitterBufferTarget' in receiver)) continue;
      // Music tolerates (and benefits from) a larger buffer than voice.
      const isMusic = Boolean(peerParts.get(connection)?.music) && receiver === peerParts.get(connection).music.receiver;
      receiver.jitterBufferTarget = isMusic ? Math.max(PLAYBACK_BUFFER_MS[selectedPlaybackBuffer], MUSIC_JITTER_MS) : PLAYBACK_BUFFER_MS[selectedPlaybackBuffer];
      applied = true;
    }
  } catch (error) { logPc(`playback buffer apply failed error=${error?.message || 'unavailable'}`); }
  if (applied) logPc(`playback buffer applied mode=${selectedPlaybackBuffer} targetMs=${PLAYBACK_BUFFER_MS[selectedPlaybackBuffer] || 'unset'}`);
  updatePlaybackBufferUI();
}

function selectPlaybackBuffer(value) {
  if (!Object.prototype.hasOwnProperty.call(PLAYBACK_BUFFER_MS, value)) return;
  selectedPlaybackBuffer = value;
  try { localStorage.setItem('socialka-playback-buffer', value); } catch { /* Storage is optional. */ }
  for (const connection of peerConnections.values()) applyPlaybackBuffer(connection);
  updatePlaybackBufferUI();
  logPc(`playback buffer changed mode=${value} targetMs=${PLAYBACK_BUFFER_MS[value] || 'unset'}`);
}

async function makeOffer(peerId) {
  offerInitiatedPeers.add(peerId);
  const connection = createPeerConnection(peerId);
  try {
    ensureMusicTransceiver(connection, true);
    const offer = await connection.createOffer();
    await connection.setLocalDescription({ type: offer.type, sdp: mungeOpusSdp(offer.sdp) });
    send({ type: 'offer', target: peerId, description: connection.localDescription });
  } catch (error) {
    updatePeerParticipantState(peerId, 'Failed');
    logPc(`offer failed peer=${String(peerId).slice(0, 12)} error=${error?.message || 'unknown error'}`);
  }
}

const SERVER_ERROR_KEYS = {
  'room-full': 'This room is full (maximum {max} people).',
  'queue-full': 'The queue is full (maximum {max} tracks).',
  'screen-limit': 'Only {max} people can share their screen at the same time.',
  'camera-limit': 'Only {max} cameras can be on at the same time.',
  'queue-member-limit': 'You can add up to {max} tracks to the queue.',
  'chat-muted': 'You are muted in chat for {seconds} seconds because of spam.',
  'chat-host-muted': 'The host turned off your chat.',
  'limit-too-small': 'The limit cannot be lower than the current {count} participants.'
};

// The server sends English text plus a code/params; show it in the chosen language.
function errorText(message) {
  const key = SERVER_ERROR_KEYS[message.code];
  if (key) return t(key, message.params);
  return t(message.message || 'Something went wrong. Please try again.');
}

function summaryText(message) {
  const items = Array.isArray(message.summaryItems) ? message.summaryItems : [];
  const keys = {
    name: 'The host changed the room name.',
    limit: 'The host changed the participant limit to {value}.',
    locked: 'The host locked the room.',
    unlocked: 'The host unlocked the room.',
    'mode-voice': 'The host set the default sound quality to Voice.',
    'mode-high': 'The host set the default sound quality to High quality.',
    'password-set': 'The host changed the room password.',
    'password-removed': 'The host removed the room password.',
    saved: 'Room settings saved.'
  };
  const lines = items.filter((item) => keys[item.code]).map((item) => t(keys[item.code], { value: item.value }));
  return lines.length ? lines.join(' ') : message.summary;
}

async function handleSignal(message) {
  if (message.type === 'created') {
    roomCode = message.roomCode;
    roomInput.value = roomCode;
    updateRoomHeading();
    pendingRoomAction = { type: 'join', roomCode, password: currentRoomPassword };
    // Код в сообщении показываем, только если он не скрыт на экране (чтобы не засветить его в показе экрана)
    showRoomToast(document.querySelector('#active-room')?.classList.contains('is-hidden') ? t('Room created.') : t('Room created: {code}', { code: roomCode }));
    message = { ...message, type: 'joined' };
  }
  if (message.type === 'joined') {
    void startNativeCallService();
    void refreshBatteryHint();
    const hadConnectedAudio = Array.from(peerConnections.values()).some((peer) => peer.connectionState === 'connected');
    const isReconnect = localPeerId !== null;
    roomCode = message.roomCode || roomCode;
    roomSettings = message.settings || roomSettings;
    if (typeof boardReceive === 'function') boardReceive({ type: 'board-present', slide: message.boardPresent || null, by: null, quiet: true });
    roomBans = Array.isArray(message.bans) ? message.bans : [];
    roomReports = message.reports && typeof message.reports === 'object' ? message.reports : {};
    roomChatMutes = new Set(Array.isArray(message.chatMutes) ? message.chatMutes : []);
    updateRoomHeading();
    localPeerId = message.peerId;
    // Later reconnects of this session must not repeat the one-time "fresh" flag.
    pendingRoomAction = { type: 'join', roomCode, password: currentRoomPassword };
    rememberLastRoom();
    window.dispatchEvent(new CustomEvent('socialka-room'));
    roomFirstPeerId = message.firstPeerId || roomFirstPeerId || localPeerId;
    const existingPeers = Array.isArray(message.peers) ? message.peers : [];
    const preserveParticipants = isReconnect && hadConnectedAudio;
    if (!preserveParticipants) participants.clear();
    const previousLocal = Array.from(participants.entries()).find(([, participant]) => participant.isLocal);
    if (previousLocal && previousLocal[0] !== localPeerId) participants.delete(previousLocal[0]);
    participants.set(localPeerId, {
      ...(previousLocal?.[1] || {}),
      name: message.name || localDisplayName || t('Guest'),
      isLocal: true,
      muted: Boolean(localStream?.getAudioTracks().some((track) => !track.enabled)),
      speaking: previousLocal?.[1]?.speaking || false
    });
    for (const peer of existingPeers) {
      const peerId = typeof peer === 'string' ? peer : (peer.id || peer.peerId);
      if (!peerId) continue;
      const previous = participants.get(peerId);
      participants.set(peerId, {
        ...(preserveParticipants && previous ? previous : {}),
        name: typeof peer === 'string' ? t('Guest') : (peer.name || t('Guest')),
        isLocal: false,
        avatar: typeof peer === 'object' && peer.avatar ? peer.avatar : (preserveParticipants && previous ? previous.avatar : null),
        muted: typeof peer === 'object' && peer.muted === true,
        hand: typeof peer === 'object' && peer.hand === true,
        connectionState: preserveParticipants && previous?.connectionState
          ? previous.connectionState
          : 'Connecting'
      });
    }
    renderParticipants();
    void sendIdentify();
    // After a reconnect the server may not know our state: tell it if the microphone is muted.
    if (participants.get(localPeerId)?.muted) send({ type: 'mute', muted: true });
    if (typeof handResync === 'function') handResync();
    musicApplyRoomMusic(message.music);
    screenApplyScreens(message.screens, message.screenMax, true);
    cameraApplyCameras(message.cameras, message.cameraMax, true);
    chatApplyHistory(message.chat);
    if (hadConnectedAudio) audioLost = false;
    if (!audioLost) rejoinButton.hidden = true;
    updateAudioStatus();
    // Chat signaling can be added alongside these room peer messages later.
    for (const peer of existingPeers) {
      const peerId = typeof peer === 'string' ? peer : (peer.id || peer.peerId);
      if (!peerId) continue;
      const existingConnection = peerConnections.get(peerId);
      if (existingConnection?.connectionState === 'connected') continue;
      if (!existingConnection && !message.resumed) await makeOffer(peerId);
      else if (!existingConnection && localPeerId < peerId) await makeOffer(peerId);
      else if (!existingConnection) createPeerConnection(peerId);
      else retryIceRestart(peerId, existingConnection);
    }
  } else if (message.type === 'peer-joined') {
    const peerId = message.peerId || message.id;
    if (!peerId) return;
    roomFirstPeerId = message.firstPeerId || roomFirstPeerId;
    clearTimeout(peerLeftTimers.get(peerId));
    peerLeftTimers.delete(peerId);
    participants.set(peerId, { name: message.name || t('Guest'), isLocal: false, avatar: message.avatar || null, muted: message.muted === true, hand: message.hand === true, speaking: false, connectionState: 'Connecting' });
    renderParticipants();
    const existingConnection = peerConnections.get(peerId);
    if (existingConnection) updatePeerParticipantState(peerId, existingConnection.connectionState);
    if (existingConnection?.connectionState === 'connected') return;
    if (!existingConnection) createPeerConnection(peerId);
    else retryIceRestart(peerId, existingConnection);
  } else if (message.type === 'peers') {
    // Safety net: add people who are in the room but have no card (a missed peer-joined), fix names.
    let changed = false;
    for (const peer of Array.isArray(message.peers) ? message.peers : []) {
      const peerId = peer && (peer.id || peer.peerId);
      if (!peerId || peerId === localPeerId) continue;
      const known = participants.get(peerId);
      if (!known) {
        participants.set(peerId, { name: peer.name || t('Guest'), isLocal: false, avatar: peer.avatar || null, muted: peer.muted === true, hand: peer.hand === true, speaking: false, connectionState: 'Connecting' });
        changed = true;
      } else if (!known.isLocal && peer.name && known.name !== peer.name) { known.name = peer.name; changed = true; }
    }
    if (changed) {
      renderParticipants();
      for (const [peerId, connection] of peerConnections) updatePeerParticipantState(peerId, connection.connectionState);
    }
  } else if (message.type === 'peer-avatar') {
    const person = participants.get(message.peerId);
    if (person) {
      person.avatar = message.avatar || null;
      const card = participantCards.get(message.peerId);
      if (card) fillParticipantAvatar(card.avatar, message.peerId, person);
    }
  } else if (message.type === 'peer-muted') {
    const mutedPeer = participants.get(message.peerId);
    if (mutedPeer && !mutedPeer.isLocal) {
      mutedPeer.muted = message.muted === true;
      if (mutedPeer.muted) mutedPeer.speaking = false;
      renderParticipants();
    }
  } else if (message.type === 'peer-reaction') {
    if (typeof reactionApplyPeer === 'function') reactionApplyPeer(message.peerId, message.emoji);
  } else if (message.type === 'peer-hand') {
    if (typeof handApplyPeer === 'function') handApplyPeer(message.peerId, message.raised === true);
  } else if (message.type === 'room-settings') {
    roomSettings = message.settings || roomSettings;
    updateRoomHeading();
    renderParticipants();
    renderRoomSettingsPanel(roomSettings?.hostId === localPeerId);
    if (message.summary) {
      logWs(`room settings: ${message.summary}`);
      showRoomToast(summaryText(message));
    }
    updateMediaSessionMetadata();
  } else if (message.type === 'chat') {
    chatReceive(message);
  } else if (typeof message.type === 'string' && message.type.startsWith('board-')) {
    if (typeof boardReceive === 'function') boardReceive(message);
  } else if (message.type === 'chat-update') {
    chatUpdate(message.message);
  } else if (message.type === 'chat-delete') {
    chatRemove(message.id);
  } else if (message.type === 'music') {
    musicApplyRoomMusic(message.music);
  } else if (message.type === 'music-state') {
    musicApplyState(message.state);
  } else if (message.type === 'music-load') {
    await musicOnLoad(message);
  } else if (message.type === 'music-stop') {
    musicOnStop();
  } else if (message.type === 'music-control') {
    await musicOnControl(message);
  } else if (message.type === 'music-notice') {
    musicOnNotice(message);
  } else if (message.type === 'screens') {
    screenApplyScreens(message.screens, message.max, false);
  } else if (message.type === 'cameras') {
    cameraApplyCameras(message.cameras, message.max, false);
  } else if (message.type === 'camera-stopped-by-host') {
    cameraStop({ notify: false });
    showRoomToast(t('The host turned off your camera.'));
  } else if (message.type === 'camera-watch') {
    cameraOnWatch(message.from, message.watching === true);
  } else if (message.type === 'chat-mutes') {
    roomChatMutes = new Set(Array.isArray(message.peers) ? message.peers : []);
    renderRoomSettingsPanel(false);
  } else if (message.type === 'chat-host-muted') {
    showRoomToast(t(message.muted ? 'The host turned off your chat.' : 'The host turned your chat back on.'));
  } else if (message.type === 'screen-stopped-by-host') {
    screenStop({ notify: false });
    showRoomToast(t('The host stopped your screen sharing.'));
  } else if (message.type === 'screen-watch') {
    screenOnWatch(message.from, message.watching === true);
  } else if (message.type === 'bans') {
    roomBans = Array.isArray(message.bans) ? message.bans : [];
    renderRoomBans(roomSettings?.hostId === localPeerId);
  } else if (message.type === 'reports') {
    roomReports = message.reports && typeof message.reports === 'object' ? message.reports : {};
    renderRoomSettingsPanel(false);
  } else if (message.type === 'report') {
    roomReports = { ...roomReports, [message.target]: message.count };
    renderRoomSettingsPanel(false);
    showRoomToast(t('Report about {name} (total: {n}).', { name: message.name, n: message.count }));
  } else if (message.type === 'report-ok') {
    reportedByMe.add(message.target);
    showRoomToast(t('Report sent to the host.'));
  } else if (message.type === 'kicked') {
    const reason = t('The host removed you from this room.');
    forgetLastRoom();
    await finishCall(false);
    joinStatus.textContent = reason;
  } else if (message.type === 'offer') {
    const connection = createPeerConnection(message.from);
    updatePeerParticipantState(message.from, 'Connecting');
    await connection.setRemoteDescription(message.description);
    ensureMusicTransceiver(connection, false);
    await applyPendingIce(message.from, connection);
    const answer = await connection.createAnswer();
    await connection.setLocalDescription({ type: answer.type, sdp: mungeOpusSdp(answer.sdp) });
    send({ type: 'answer', target: message.from, description: connection.localDescription });
  } else if (message.type === 'answer') {
    const connection = peerConnections.get(message.from);
    if (connection) {
      await connection.setRemoteDescription(message.description);
      await applyPendingIce(message.from, connection);
    }
  } else if (message.type === 'ice') {
    const connection = createPeerConnection(message.from);
    if (message.candidate) {
      if (connection.remoteDescription) await connection.addIceCandidate(message.candidate);
      else pendingIceCandidates.set(message.from, [...(pendingIceCandidates.get(message.from) || []), message.candidate]);
    }
  } else if (message.type === 'peer-left') {
    const peerId = message.peerId || message.id;
    if (!peerId) return;
    const removePeer = () => {
      peerLeftTimers.delete(peerId);
      musicRemoveRemote(peerId);
      screenRemovePeer(peerId);
      cameraRemovePeer(peerId);
      disconnectAnalyser(peerId);
      peerConnections.get(peerId)?.close();
      peerConnections.delete(peerId);
      refreshAudioBitrates();
      removeRemoteAudioElement(peerId);
      remoteVolumes.delete(peerId);
      offerInitiatedPeers.delete(peerId);
      pendingIceCandidates.delete(peerId);
      participants.delete(peerId);
      renderParticipants();
      clearPeerRecovery(peerId);
      iceRestartAttempts.delete(peerId);
      updateAudioStatus();
    };
    if (message.reason === 'leave' || message.reason === 'kick') removePeer();
    else {
      clearTimeout(peerLeftTimers.get(peerId));
      peerLeftTimers.set(peerId, setTimeout(removePeer, 15000));
      logWs(`peer ${String(peerId).slice(0, 12)} temporarily left signaling; waiting to resume`);
    }
  } else if (message.type === 'error') {
    const errorMessage = errorText(message);
    if (message.code === 'screen-limit') screenOnLimit();
    if (message.code === 'camera-limit') cameraOnLimit();
    if (message.code === 'board-full' && typeof boardError === 'function') boardError(message.code);
    if (localPeerId && roomSettingsPanel && !roomSettingsPanel.hidden) roomSettingsStatus.textContent = errorMessage;
    else joinStatus.textContent = errorMessage;
    showRoomToast(errorMessage);
    const returningTo = returningRoom;
    if (message.code === 'room-not-found' || message.code === 'banned') forgetLastRoom();
    // The server restarted (a deploy or a nap) and lost the room while we were in it: leave the dead call screen.
    if (message.code === 'room-not-found' && localPeerId) {
      await finishCall(false);
      joinStatus.textContent = t('The room was closed because the server restarted. Create or join a room again.');
      return;
    }
    if (!localPeerId) await finishCall(false);
    if (returningTo) handleReturnError(message.code, returningTo);
  }
}

function armPongTimeout(ws) {
  clearTimeout(pongTimeoutTimer);
  pongTimeoutTimer = setTimeout(() => {
    if (socket !== ws || ws.readyState !== WebSocket.OPEN) return;
    const silence = Date.now() - lastServerMessageAt;
    if (silence >= 45000) {
      logWs(`pong timeout; no server message for ${Math.round(silence / 1000)}s`);
      ws.close(4000, 'server message timeout');
    } else armPongTimeout(ws);
  }, 45000);
}

function scheduleReconnect() {
  if (manuallyLeaving || (!roomCode && !pendingRoomAction)) return;
  if (socketOpenedAt && Date.now() - socketOpenedAt >= 60000) reconnectAttempt = 0;
  socketOpenedAt = 0;
  const delays = [1000, 2000, 4000, 8000, 10000];
  const delay = delays[Math.min(reconnectAttempt, delays.length - 1)];
  reconnectAttempt += 1;
  logWs(`reconnect attempt ${reconnectAttempt} in ${delay}ms`);
  clearTimeout(reconnectTimer);
  reconnectTimer = setTimeout(openSocket, delay);
}

function openSocket() {
  if (manuallyLeaving || (!roomCode && !pendingRoomAction)) return;
  const scheme = location.protocol === 'https:' ? 'wss:' : 'ws:';
  let ws;
  try { ws = new WebSocket(`${scheme}//${location.host}`); }
  catch (error) {
    logWs(`socket creation error=${error.message}`);
    setServerStatus('Reconnecting');
    scheduleReconnect();
    return;
  }
  socket = ws;
  setServerStatus('Reconnecting');
  ws.addEventListener('open', () => {
    if (socket !== ws || manuallyLeaving) return;
    logWs('open');
    socketOpenedAt = Date.now();
    lastServerMessageAt = Date.now();
    setServerStatus('Connected');
    armPongTimeout(ws);
    clearInterval(clientPingTimer);
    clientPingTimer = setInterval(() => {
      if (socket === ws && ws.readyState === WebSocket.OPEN) send({ type: 'ping' }, ws);
    }, 20000);
    const action = pendingRoomAction || { type: 'join', roomCode, password: currentRoomPassword };
    send({ ...action, name: localDisplayName, clientId });
  });
  ws.addEventListener('message', async (event) => {
    if (socket !== ws) return;
    lastServerMessageAt = Date.now();
    armPongTimeout(ws);
    try {
      const message = JSON.parse(event.data);
      if (message.type !== 'music-state') logWs(`recv ${message.type || 'unknown'}${message.from ? ` from=${String(message.from).slice(0, 12)}` : ''}`);
      await handleSignal(message);
    } catch (error) {
      logWs(`message/handler error=${error.message}`);
    }
  });
  ws.addEventListener('close', (event) => {
    logWs(`close code=${event.code} reason=${JSON.stringify(event.reason || '')}`);
    if (socket !== ws) return;
    socket = null;
    clearInterval(clientPingTimer);
    clientPingTimer = null;
    clearTimeout(pongTimeoutTimer);
    pongTimeoutTimer = null;
    if (!manuallyLeaving) {
      setServerStatus('Reconnecting');
      updateAudioStatus();
      scheduleReconnect();
    }
  });
  ws.addEventListener('error', () => {
    logWs('error');
    if (socket === ws) ws.close();
  });
}

async function updateAudioStats() {
  if (document.hidden || audioSettings.hidden) return; // the statistics are only shown in the open settings panel
  const codecNames = [];
  const channelCounts = [];
  const roundTrips = [];
  const bitrates = [];
  try {
    for (const [peerId, connection] of peerConnections) {
      try {
        const report = await getVoiceStats(connection);
        const codecs = new Map();
        for (const stat of report.values()) {
          if (stat.type === 'codec' && stat.mimeType?.toLowerCase().startsWith('audio/')) codecs.set(stat.id, stat);
        }
        for (const stat of report.values()) {
          if (stat.type === 'outbound-rtp' && (stat.kind === 'audio' || stat.mediaType === 'audio')) {
            const codec = codecs.get(stat.codecId);
            if (codec?.mimeType) codecNames.push(codec.mimeType.replace(/^audio\//i, ''));
            if (Number.isFinite(codec?.channels)) channelCounts.push(codec.channels);
            if (Number.isFinite(stat.bytesSent) && Number.isFinite(stat.timestamp)) {
              const key = `${peerId}:${stat.id}`;
              const previous = previousAudioStats.get(key);
              if (previous && stat.timestamp > previous.timestamp && stat.bytesSent >= previous.bytesSent) {
                bitrates.push(((stat.bytesSent - previous.bytesSent) * 8) / (stat.timestamp - previous.timestamp));
              }
              previousAudioStats.set(key, { bytesSent: stat.bytesSent, timestamp: stat.timestamp });
            }
          }
          if (stat.type === 'remote-inbound-rtp' && (stat.kind === 'audio' || stat.mediaType === 'audio') && Number.isFinite(stat.roundTripTime)) {
            roundTrips.push(stat.roundTripTime * 1000);
          }
          if (stat.type === 'candidate-pair' && stat.state === 'succeeded' && stat.nominated && Number.isFinite(stat.currentRoundTripTime)) {
            roundTrips.push(stat.currentRoundTripTime * 1000);
          }
        }
      } catch { /* Stats are best effort and never affect the call. */ }
    }
    const values = [];
    if (codecNames.length) values.push(Array.from(new Set(codecNames)).join('/'));
    if (channelCounts.length) values.push(`${Math.max(...channelCounts)} ch`);
    if (bitrates.length) values.push(`${Math.round(bitrates.reduce((sum, value) => sum + value, 0))} kbps`);
    if (roundTrips.length) values.push(`${Math.round(Math.min(...roundTrips))} ms RTT`);
    statsLine.textContent = values.join(' · ');
  } catch { /* Browsers may reject getStats; keep the UI quiet. */ }
}

async function resetCallState({ notifyServer = true, showJoinScreen = true, preserveKeepAlive = false } = {}) {
  manuallyLeaving = true;
  reconnectAttempt = 0;
  socketOpenedAt = 0;
  clearTimeout(reconnectTimer);
  reconnectTimer = null;
  clearInterval(clientPingTimer);
  clientPingTimer = null;
  clearTimeout(pongTimeoutTimer);
  pongTimeoutTimer = null;
  clearInterval(statsTimer);
  statsTimer = null;
  clearInterval(diagnosticStatsTimer);
  diagnosticStatsTimer = null;
  clearInterval(dropoutStatsTimer);
  dropoutStatsTimer = null;
  void releaseWakeLock();
  void stopNativeCallService();
  clearMediaSession();
  audioSettings.hidden = true;
  roomSettingsPanel.hidden = true;
  if (!preserveKeepAlive) stopKeepAliveAudio();
  if (notifyServer && socket?.readyState === WebSocket.OPEN) send({ type: 'leave' });
  if (socket) {
    const oldSocket = socket;
    socket = null;
    if (oldSocket.readyState === WebSocket.OPEN || oldSocket.readyState === WebSocket.CONNECTING) {
      oldSocket.close(1000, showJoinScreen ? 'left call' : 'rejoining');
    }
  }
  musicResetForCall();
  screenResetForCall();
  cameraResetForCall();
  if (typeof chatReset === 'function') chatReset();
  if (typeof boardReset === 'function') boardReset();
  closePeerConnections();
  for (const key of Array.from(analysers.keys())) disconnectAnalyser(key);
  clearInterval(speakingTimer);
  speakingTimer = null;
  clearParticipants();
  previousAudioStats.clear();
  previousDropoutStats.clear();
  iceRestartAttempts.clear();
  localPeerId = null;
  roomFirstPeerId = null;
  roomSettings = null;
  roomBans = [];
  roomReports = {};
  roomChatMutes = new Set();
  reportedByMe.clear();
  currentRoomPassword = '';
  pendingRoomAction = null;
  returningRoom = null;
  releaseRoomLock();
  joinPasswordField.hidden = true;
  joinPasswordInput.value = '';
  if (localStream) localStream.getTracks().forEach((track) => track.stop());
  localStream = null;
  roomCode = '';
  window.dispatchEvent(new CustomEvent('socialka-room'));
  audioLost = false;
  statsLine.textContent = '';
  dropoutStatsLine.textContent = 'loss — · jitter — ms · buffer — ms · concealed —%';
  muteButton.setAttribute('aria-pressed', 'false');
  setMuteLabel(false);
  desktopReportState();
  rejoinButton.hidden = true;
  rejoinButton.disabled = false;
  debugPanel.hidden = true;
  debugToggle.setAttribute('aria-expanded', 'false');
  if (showJoinScreen) {
    callScreen.hidden = true;
    joinScreen.hidden = false;
    joinButton.disabled = false;
    createButton.disabled = false;
  }
}

function finishCall(notifyServer = true) {
  return resetCallState({ notifyServer, showJoinScreen: true });
}

async function changeSpeaker(deviceId) {
  const previousId = selectedSpeakerId;
  try {
    if (!speakerSelectionSupported()) throw new Error('Speaker selection is not supported.');
    await applySpeakerOutput(deviceId);
    selectedSpeakerId = deviceId;
    saveDeviceIds();
    speakerSelect.value = deviceId;
  } catch {
    speakerSelect.value = previousId;
    showDeviceMessage(t('Could not change speaker. The current output is still in use.'));
  }
}

async function startCall(targetRoom, targetName, { rejoin = false, roomAction = null, password = '' } = {}) {
  hideReturnCard();
  roomCode = targetRoom;
  currentRoomPassword = password;
  pendingRoomAction = roomAction || { type: 'join', roomCode: targetRoom, password };
  localDisplayName = targetName || guestName();
  manuallyLeaving = false;
  audioLost = false;
  rejoinButton.hidden = true;
  setServerStatus('Connecting');
  setAudioStatus('Connecting', 'connecting');
  updateMediaSessionMetadata();
  startKeepAliveAudio();
  void resumeSharedAudioContext();
  try {
    await Promise.race([iceServersReady, new Promise((resolve) => setTimeout(resolve, 2000))]);
    const currentTrack = localStream?.getAudioTracks()[0];
    if (!currentTrack || currentTrack.readyState !== 'live') {
      const capture = await captureAudio(selectedMode, selectedMicrophoneId, true);
      await replaceLocalStream(capture.stream);
      selectedMicrophoneId = capture.deviceId;
      saveDeviceIds();
    }
    await resumeSharedAudioContext();
    if (localStream) createAnalyser('local', localStream);
    startSpeakingMonitor();
    startPeerDiagnostics();
    logLocalTrackSettings('call start');
    participants.clear();
    participants.set('local', {
      name: localDisplayName,
      isLocal: true,
      muted: Boolean(localStream?.getAudioTracks().some((track) => !track.enabled)),
      speaking: false
    });
    renderParticipants();
    updateRoomHeading();
    joinScreen.hidden = true;
    callScreen.hidden = false;
    setAudioStatus('Connecting', 'connecting');
    statsLine.textContent = '';
    dropoutStatsLine.textContent = 'loss — · jitter — ms · buffer — ms · concealed —%';
    statsTimer = setInterval(updateAudioStats, 2000);
    dropoutStatsTimer = setInterval(() => { void updateDropoutDiagnostics(); }, 5000);
    setupPhoneCallHint();
    void acquireWakeLock();
    openSocket();
    return true;
  } catch (error) {
    const message = error.name === 'NotAllowedError'
      ? t('Microphone access was denied. Allow microphone access and try again.')
      : t('Could not access the microphone. Check your device and try again.');
    if (rejoin) {
      setAudioStatus('Audio lost', 'failed');
      rejoinButton.hidden = false;
      rejoinButton.disabled = false;
      showDeviceMessage(message);
    } else {
      roomCode = '';
      pendingRoomAction = null;
      currentRoomPassword = '';
      joinButton.disabled = false;
      createButton.disabled = false;
      joinStatus.textContent = message;
      manuallyLeaving = true;
      clearMediaSession();
      stopKeepAliveAudio();
    }
    return false;
  }
}

async function rejoinCall() {
  const previousRoom = roomCode;
  const previousName = localDisplayName;
  const previousPassword = currentRoomPassword;
  rejoinButton.disabled = true;
  void resumeSharedAudioContext();
  await resetCallState({ notifyServer: true, showJoinScreen: false, preserveKeepAlive: true });
  roomInput.value = previousRoom;
  activeRoom.textContent = previousRoom;
  updateRoomHeading();
  joinScreen.hidden = true;
  callScreen.hidden = false;
  setServerStatus('Reconnecting');
  setAudioStatus('Connecting', 'connecting');
  const started = await startCall(previousRoom, previousName, { rejoin: true, password: previousPassword });
  if (!started) rejoinButton.disabled = false;
}

joinForm.addEventListener('submit', async (event) => {
  event.preventDefault();
  setLocalDisplayName();
  const targetRoom = roomInput.value.trim().toUpperCase();
  if (!targetRoom) return;
  joinStatus.textContent = '';
  joinButton.disabled = true;
  startKeepAliveAudio();
  const roomInfo = await lookupRoom(targetRoom);
  if (!roomInfo) {
    joinButton.disabled = false;
    stopKeepAliveAudio();
    joinStatus.textContent = t('Room not found. Check the code and try again.');
    return;
  }
  if (roomInfo.settings?.hasPassword && !joinPasswordInput.value.trim()) {
    joinButton.disabled = false;
    stopKeepAliveAudio();
    joinPasswordField.hidden = false;
    joinStatus.textContent = t('This room requires a password.');
    joinPasswordInput.focus();
    return;
  }
  const password = roomInfo.settings?.hasPassword ? joinPasswordInput.value.trim() : '';
  currentRoomPassword = password;
  if (roomInfo.settings?.defaultMode && roomInfo.settings.defaultMode !== selectedMode) await selectAudioMode(roomInfo.settings.defaultMode);
  const started = await startCall(targetRoom, localDisplayName, { password });
  if (!started) joinButton.disabled = false;
});

createForm.addEventListener('submit', async (event) => {
  event.preventDefault();
  setLocalDisplayName();
  joinStatus.textContent = '';
  const newPassword = createRoomPassword.value.trim();
  if (newPassword && newPassword.length < 4) {
    joinStatus.textContent = t('Password must be at least 4 characters.');
    createRoomPassword.focus();
    return;
  }
  createButton.disabled = true;
  startKeepAliveAudio();
  const defaultMode = createDefaultMode.value;
  if (defaultMode !== selectedMode) await selectAudioMode(defaultMode);
  const roomAction = {
    type: 'create-room',
    roomName: createRoomName.value.trim(),
    maxParticipants: Number(createRoomLimit.value),
    password: createRoomPassword.value.trim(),
    defaultMode
  };
  currentRoomPassword = roomAction.password;
  const started = await startCall('', localDisplayName, { roomAction, password: roomAction.password });
  if (!started) createButton.disabled = false;
});

showJoinFormButton.addEventListener('click', () => {
  joinForm.hidden = false;
  createForm.hidden = true;
  showJoinFormButton.setAttribute('aria-pressed', 'true');
  showCreateFormButton.setAttribute('aria-pressed', 'false');
});
showCreateFormButton.addEventListener('click', () => {
  joinForm.hidden = true;
  createForm.hidden = false;
  showJoinFormButton.setAttribute('aria-pressed', 'false');
  showCreateFormButton.setAttribute('aria-pressed', 'true');
});
// Доступ для окна «Друзья» (приглашения в комнату): где я сейчас и как войти по коду.
window.SocialkaRoom = {
  get clientId() { return clientId; },
  code: () => (localPeerId && roomCode && !callScreen.hidden ? roomCode : ''),
  busy: () => !callScreen.hidden || joinButton.disabled || createButton.disabled,
  join(code) {
    if (!code || !callScreen.hidden || joinButton.disabled || createButton.disabled) return false;
    roomInput.value = String(code).toUpperCase();
    showJoinFormButton.click();
    if (typeof joinForm.requestSubmit === 'function') joinForm.requestSubmit();
    else joinForm.dispatchEvent(new Event('submit', { cancelable: true, bubbles: true }));
    return true;
  }
};
roomInput.addEventListener('input', () => { void lookupRoom(roomInput.value); });
roomInput.addEventListener('blur', () => { void lookupRoom(roomInput.value); });

muteButton.addEventListener('click', toggleMicrophoneMute);
const keepScreenCheckbox = document.querySelector('#keep-screen-on');
if (keepScreenCheckbox) {
  keepScreenCheckbox.checked = keepScreenOnWanted();
  keepScreenCheckbox.addEventListener('change', () => {
    try { localStorage.setItem(KEEP_SCREEN_KEY, keepScreenCheckbox.checked ? '1' : '0'); } catch { /* Storage is optional. */ }
    if (keepScreenCheckbox.checked) void acquireWakeLock(); else void releaseWakeLock();
  });
}
allowBackgroundButton.addEventListener('click', () => { void openBatterySettings(); });
dismissBatteryHintButton.addEventListener('click', dismissBatteryHint);

displayNameInput.addEventListener('input', saveDisplayName);

leaveButton.addEventListener('click', () => { forgetLastRoom(); void finishCall(); });
rejoinButton.addEventListener('click', () => { startKeepAliveAudio(); void rejoinCall(); });
debugToggle.addEventListener('click', () => {
  debugPanel.hidden = !debugPanel.hidden;
  debugToggle.setAttribute('aria-expanded', String(!debugPanel.hidden));
  if (!debugPanel.hidden) debugLog.scrollTop = debugLog.scrollHeight;
});
copyDebugButton.addEventListener('click', () => { void copyDebugLog(); });
copyRoomCodeButton.addEventListener('click', () => { void copyRoomText(roomCode, copyRoomCodeButton, t('Room code copied.')); });
// Phones can hand the link straight to a messenger through the share sheet; elsewhere it is copied.
function updateInviteButtons() {
  copyInviteLinkButton.textContent = t(typeof navigator.share === 'function' ? 'Share invite link' : 'Copy invite link');
}
copyInviteLinkButton.addEventListener('click', async () => {
  if (typeof navigator.share === 'function') {
    try {
      await navigator.share({ title: 'Socialka', text: t('Join my Socialka room'), url: inviteUrl() });
      return;
    } catch (error) {
      if (error?.name === 'AbortError') return;
    }
  }
  void copyRoomText(inviteUrl(), copyInviteLinkButton, t('Invite link copied.'));
});
roomSettingsButton.addEventListener('click', () => {
  audioSettings.hidden = true;
  renderRoomSettingsPanel(true);
  roomSettingsPanel.hidden = false;
  roomSettingsClose.focus();
});
roomSettingsClose.addEventListener('click', () => { roomSettingsPanel.hidden = true; });
document.querySelectorAll('[data-close-room-settings]').forEach((target) => target.addEventListener('click', () => { roomSettingsPanel.hidden = true; }));
saveRoomSettingsButton.addEventListener('click', () => {
  const limit = Number(roomSettingsLimit.value);
  if (!Number.isInteger(limit) || limit < participants.size) {
    roomSettingsStatus.textContent = t('The limit cannot be lower than the current {count} participants.', { count: participants.size });
    return;
  }
  const password = roomSettingsPassword.value.trim();
  const passwordAction = removeRoomPassword.checked ? 'remove' : (password ? 'set' : 'keep');
  if (passwordAction === 'set' && password.length < 4) {
    roomSettingsStatus.textContent = t('Password must be at least 4 characters.');
    return;
  }
  send({
    type: 'update-room-settings',
    name: roomSettingsName.value.trim(),
    maxParticipants: limit,
    defaultMode: roomSettingsMode.value,
    locked: roomLockedInput.checked,
    passwordAction,
    ...(passwordAction === 'set' ? { password } : {})
  });
  roomSettingsPassword.value = '';
  roomSettingsStatus.textContent = t('Saving room settings…');
});

settingsOpenButtons.forEach((button) => {
  button.addEventListener('click', () => openAudioSettings(button));
});
settingsClose.addEventListener('click', closeAudioSettings);
settingsCloseTargets.forEach((target) => target.addEventListener('click', closeAudioSettings));
document.addEventListener('keydown', (event) => {
  if (event.key === 'Escape' && !audioSettings.hidden) closeAudioSettings();
  if (event.key === 'Escape' && !roomSettingsPanel.hidden) roomSettingsPanel.hidden = true;
});
microphoneSelect.addEventListener('change', () => {
  void changeMicrophone(microphoneSelect.value);
});
speakerSelect.addEventListener('change', () => {
  void changeSpeaker(speakerSelect.value);
});
if (navigator.mediaDevices?.addEventListener) {
  navigator.mediaDevices.addEventListener('devicechange', () => { void refreshAudioDevices(); });
}
// Re-render everything that was built from translated text when the language changes.
function refreshLanguage() {
  if (roomCode) updateRoomHeading();
  renderParticipants();
  if (roomSettings) renderRoomSettingsPanel(false);
  setServerStatus(lastServerStatus);
  setAudioStatus(lastAudioStatus.text, lastAudioStatus.state);
  setMuteLabel(muteButton.getAttribute('aria-pressed') === 'true');
  updateInviteButtons();
  setupPhoneCallHint();
  void refreshAudioDevices();
  if (typeof renderMusic === 'function') { renderMusic(); renderQueue(); renderLibrary(); }
  if (typeof chatRender === 'function') chatRender();
  if (typeof screenRefreshLanguage === 'function') screenRefreshLanguage();
  if (typeof cameraRefreshLanguage === 'function') cameraRefreshLanguage();
}
onLanguageChange(refreshLanguage);
updateInviteButtons();
void refreshAudioDevices();
const inviteRoomCode = new URLSearchParams(location.search).get('room');
if (inviteRoomCode) {
  roomInput.value = inviteRoomCode.trim().toUpperCase();
  void lookupRoom(roomInput.value);
}

// The app shell hands over a room code while the page is already open: the Android App Link
// (MainActivity calls window.socialkaOpenInvite) and the Windows socialka://join/CODE link (preload onInvite).
const INVITE_CODE_PATTERN = /^[A-Z0-9]{3,16}$/;
function openInviteCode(rawCode) {
  const code = String(rawCode || '').trim().toUpperCase();
  if (!INVITE_CODE_PATTERN.test(code)) return;
  if (!callScreen.hidden) {
    showRoomToast(t('You are already in a room. Leave it to join another.'));
    return;
  }
  showJoinFormButton.click();
  roomInput.value = code;
  void lookupRoom(code);
}
window.socialkaOpenInvite = openInviteCode;

// Invite link opened in a Windows browser: offer to continue in the installed desktop app (socialka://).
const openInAppLink = document.querySelector('#open-in-app');
if (openInAppLink && inviteRoomCode && !isNativeApp() && !isDesktopApp() && /windows/i.test(navigator.userAgent)) {
  const appCode = inviteRoomCode.trim().toUpperCase();
  if (INVITE_CODE_PATTERN.test(appCode)) {
    openInAppLink.href = `socialka://join/${appCode}`;
    openInAppLink.hidden = false;
  }
}

for (const button of modeButtons) {
  button.addEventListener('click', () => selectAudioMode(button.dataset.audioMode));
}
for (const button of playbackBufferButtons) {
  button.addEventListener('click', () => selectPlaybackBuffer(button.dataset.playbackBuffer));
}
document.addEventListener('visibilitychange', () => {
  logLifecycleState('visibilitychange');
  if (document.visibilityState === 'visible') handlePageResume('visibilitychange');
});
window.addEventListener('pagehide', () => logLifecycleState('pagehide'));
window.addEventListener('pageshow', () => {
  logLifecycleState('pageshow');
  handlePageResume('pageshow');
});
document.addEventListener('freeze', () => logLifecycleState('freeze'));
document.addEventListener('resume', () => {
  logLifecycleState('resume');
  handlePageResume('resume');
});
logPc(`native app ${isNativeApp() ? 'yes' : 'no'}`);
logPc(`desktop app ${isDesktopApp() ? 'yes' : 'no'}`);
if (isDesktopApp() && window.socialkaDesktop.onInvite) window.socialkaDesktop.onInvite(openInviteCode);
if (isDesktopApp() && window.socialkaDesktop.onToggleMute) window.socialkaDesktop.onToggleMute(() => toggleMicrophoneMute());
if (isNativeApp()) {
  const plugin = nativeCallService();
  if (plugin?.addListener) {
    plugin.addListener('leaveRequested', () => {
      logPc('native notification leave requested');
      forgetLastRoom();
      void finishCall();
    }).then(() => {
      logPc('native leave listener registered');
    }).catch((error) => logPc(`native leave listener registration error=${error?.message || 'unknown error'}`));
  } else logPc('native leave listener unavailable error=plugin unavailable');
}
// Android: the native wake-up screen covers the WebView until the client is ready (older APKs lack this method).
// If the native bridge is not ready yet at this moment, it is tried again a few times (older APKs lack the method).
function hideNativeSplash(attempt = 0) {
  const hide = nativeCallService()?.hideSplash;
  if (typeof hide === 'function') {
    try { Promise.resolve(hide.call(nativeCallService())).catch(() => {}); } catch { /* Optional native method. */ }
    return;
  }
  if (attempt < 10) setTimeout(() => hideNativeSplash(attempt + 1), 300);
}
if (isNativeApp()) {
  hideNativeSplash();
  window.addEventListener('load', () => hideNativeSplash());
}
setupPhoneCallHint();
updateModeUI();
updatePlaybackBufferUI();
createDefaultMode.value = selectedMode;

window.addEventListener('load', () => {
  try {
    if ('serviceWorker' in navigator) {
      navigator.serviceWorker.register('/sw.js').catch((error) => console.warn('Service worker registration failed:', error));
    }
  } catch (error) {
    console.warn('Service worker registration failed:', error);
  }
});

// Every 30 s ask who is in the room: a missed card (6th person "invisible") gets added within seconds.
setInterval(() => { if (localPeerId && roomCode && document.visibilityState === 'visible') send({ type: 'peers' }); }, 30000);
