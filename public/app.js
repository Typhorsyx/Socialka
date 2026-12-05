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
// TURN servers can be added here when the deployment needs relay connectivity.
const ICE_SERVERS = [{ urls: 'stun:stun.l.google.com:19302' }];

const joinScreen = document.querySelector('#join-screen');
const callScreen = document.querySelector('#call-screen');
const joinForm = document.querySelector('#join-form');
const roomInput = document.querySelector('#room-code');
const joinButton = document.querySelector('#join-button');
const joinStatus = document.querySelector('#join-status');
const callStatus = document.querySelector('#call-status');
const statusDot = document.querySelector('#status-dot');
const activeRoom = document.querySelector('#active-room');
const muteButton = document.querySelector('#mute-button');
const leaveButton = document.querySelector('#leave-button');
const remoteAudio = document.querySelector('#remote-audio');
// A future music player can be placed alongside the remote call audio controls.
const modeButtons = Array.from(document.querySelectorAll('[data-audio-mode]'));
const modeHints = Array.from(document.querySelectorAll('[data-mode-hint]'));
const modeError = document.querySelector('#mode-error');
const statsLine = document.querySelector('#audio-stats');

function readSavedMode() {
  try {
    const saved = localStorage.getItem('socialka-audio-mode');
    return Object.prototype.hasOwnProperty.call(AUDIO_MODES, saved) ? saved : 'voice';
  } catch {
    return 'voice';
  }
}

let roomCode = '';
let selectedMode = readSavedMode();
let socket = null;
let localStream = null;
let localPeerId = null;
let reconnectTimer = null;
let manuallyLeaving = false;
let statsTimer = null;
let modeErrorTimer = null;
const peerConnections = new Map();
// Group calls can extend this per-peer connection map beyond the current two-person room.
const pendingIceCandidates = new Map();
const previousAudioStats = new Map();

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

async function captureAudio(mode) {
  const stream = await navigator.mediaDevices.getUserMedia({ audio: AUDIO_MODES[mode].constraints, video: false });
  for (const track of stream.getAudioTracks()) {
    try { track.contentHint = AUDIO_MODES[mode].contentHint; } catch { /* contentHint is optional. */ }
  }
  return stream;
}

function mungeOpusSdp(sdp) {
  // Set stereo and Opus quality fmtp values before the one initial offer/answer exchange.
  if (!sdp) return sdp;
  const lines = sdp.split('\r\n');
  const opus = lines.find((line) => /^a=rtpmap:\d+ opus\/48000(?:\/\d+)?$/i.test(line));
  if (!opus) return sdp;
  const payload = opus.match(/^a=rtpmap:(\d+)/i)[1];
  const fmtpIndex = lines.findIndex((line) => line.startsWith(`a=fmtp:${payload} `) || line === `a=fmtp:${payload}`);
  const values = {
    stereo: '1',
    'sprop-stereo': '1',
    maxaveragebitrate: '128000',
    useinbandfec: '1',
    usedtx: '0'
  };
  if (fmtpIndex < 0) {
    const opusIndex = lines.indexOf(opus);
    lines.splice(opusIndex + 1, 0, `a=fmtp:${payload} ${Object.entries(values).map(([key, value]) => `${key}=${value}`).join(';')}`);
  } else {
    const params = new Map();
    for (const part of lines[fmtpIndex].slice(`a=fmtp:${payload}`.length).replace(/^\s*/, '').split(';')) {
      const [key, ...rest] = part.trim().split('=');
      if (key) params.set(key.toLowerCase(), rest.join('=') || '');
    }
    for (const [key, value] of Object.entries(values)) params.set(key, value);
    lines[fmtpIndex] = `a=fmtp:${payload} ${Array.from(params, ([key, value]) => `${key}=${value}`).join(';')}`;
  }
  return lines.join('\r\n');
}

async function applyAudioBitrate(connection, mode = selectedMode) {
  try {
    const bitrate = AUDIO_MODES[mode].maxBitrate;
    for (const sender of connection.getSenders()) {
      if (sender.track?.kind !== 'audio') continue;
      const parameters = sender.getParameters();
      if (!parameters.encodings?.length) parameters.encodings = [{}];
      for (const encoding of parameters.encodings) encoding.maxBitrate = bitrate;
      await sender.setParameters(parameters);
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
    const nextStream = await captureAudio(mode);
    const oldTrack = localStream.getAudioTracks()[0];
    const nextTrack = nextStream.getAudioTracks()[0];
    nextTrack.enabled = oldTrack ? oldTrack.enabled : true;
    const replaced = [];
    try {
      for (const connection of peerConnections.values()) {
        const sender = connection.getSenders().find((item) => item.track?.kind === 'audio');
        if (sender) {
          await sender.replaceTrack(nextTrack);
          replaced.push({ sender, oldTrack });
        }
      }
    } catch (error) {
      for (const { sender, oldTrack: previousTrack } of replaced) {
        try { await sender.replaceTrack(previousTrack); } catch { /* Preserve the current mic if rollback is unavailable. */ }
      }
      nextStream.getTracks().forEach((track) => track.stop());
      throw error;
    }

    const previousStream = localStream;
    localStream = nextStream;
    selectedMode = mode;
    saveMode(mode);
    updateModeUI();
    previousStream.getTracks().forEach((track) => track.stop());
    await Promise.all(Array.from(peerConnections.values(), (connection) => applyAudioBitrate(connection, mode)));
  } catch (error) {
    modeError.textContent = 'Could not switch audio mode. Keeping the current microphone.';
    clearTimeout(modeErrorTimer);
    modeErrorTimer = setTimeout(() => { modeError.textContent = ''; }, 5000);
    console.warn('Audio mode switch failed:', error);
  } finally {
    modeButtons.forEach((button) => { button.disabled = false; });
  }
}

function setCallStatus(text, state) {
  callStatus.textContent = text;
  statusDot.className = `status-dot${state ? ` ${state}` : ''}`;
}

function send(message) {
  if (socket?.readyState === WebSocket.OPEN) socket.send(JSON.stringify(message));
}

function closePeerConnections() {
  for (const connection of peerConnections.values()) connection.close();
  peerConnections.clear();
  pendingIceCandidates.clear();
  remoteAudio.srcObject = null;
}

async function applyPendingIce(peerId, connection) {
  const candidates = pendingIceCandidates.get(peerId) || [];
  pendingIceCandidates.delete(peerId);
  for (const candidate of candidates) await connection.addIceCandidate(candidate);
}

function createPeerConnection(peerId) {
  if (peerConnections.has(peerId)) return peerConnections.get(peerId);
  const connection = new RTCPeerConnection({ iceServers: ICE_SERVERS });
  peerConnections.set(peerId, connection);
  for (const track of localStream.getTracks()) connection.addTrack(track, localStream);
  applyAudioBitrate(connection);

  // Opus bitrate and stereo preferences can be set on the audio sender here later.
  // Group calls will extend this per-peer connection map into an N-participant mesh.
  connection.onicecandidate = ({ candidate }) => {
    if (candidate) send({ type: 'ice', target: peerId, candidate });
  };
  connection.ontrack = ({ streams }) => {
    if (streams[0]) {
      remoteAudio.srcObject = streams[0];
      remoteAudio.play().catch(() => {});
    }
  };
  connection.onconnectionstatechange = () => {
    const states = Array.from(peerConnections.values()).map((peer) => peer.connectionState);
    if (states.includes('connected')) setCallStatus('Connected', 'connected');
    else if (peerConnections.size === 0) setCallStatus('Waiting for someone to join…', 'waiting');
    else if (states.includes('failed') || states.includes('disconnected') || states.every((state) => state === 'closed')) {
      setCallStatus('Disconnected', 'disconnected');
    } else setCallStatus('Connecting…', '');
  };
  return connection;
}

async function makeOffer(peerId) {
  const connection = createPeerConnection(peerId);
  const offer = await connection.createOffer();
  await connection.setLocalDescription({ type: offer.type, sdp: mungeOpusSdp(offer.sdp) });
  send({ type: 'offer', target: peerId, description: connection.localDescription });
}

async function handleSignal(message) {
  if (message.type === 'joined') {
    localPeerId = message.peerId;
    closePeerConnections();
    setCallStatus(message.peers.length ? 'Connecting…' : 'Waiting for someone to join…', message.peers.length ? '' : 'waiting');
    // Chat signaling can be added alongside these room peer messages later.
    for (const peerId of message.peers) {
      if (localPeerId < peerId) await makeOffer(peerId);
      else createPeerConnection(peerId);
    }
  } else if (message.type === 'peer-joined') {
    if (localPeerId < message.peerId) await makeOffer(message.peerId);
    else createPeerConnection(message.peerId);
  } else if (message.type === 'offer') {
    const connection = createPeerConnection(message.from);
    await connection.setRemoteDescription({ ...message.description, sdp: mungeOpusSdp(message.description.sdp) });
    await applyPendingIce(message.from, connection);
    const answer = await connection.createAnswer();
    await connection.setLocalDescription({ type: answer.type, sdp: mungeOpusSdp(answer.sdp) });
    send({ type: 'answer', target: message.from, description: connection.localDescription });
  } else if (message.type === 'answer') {
    const connection = peerConnections.get(message.from);
    if (connection) {
      await connection.setRemoteDescription({ ...message.description, sdp: mungeOpusSdp(message.description.sdp) });
      await applyPendingIce(message.from, connection);
    }
  } else if (message.type === 'ice') {
    const connection = createPeerConnection(message.from);
    if (message.candidate) {
      if (connection.remoteDescription) await connection.addIceCandidate(message.candidate);
      else pendingIceCandidates.set(message.from, [...(pendingIceCandidates.get(message.from) || []), message.candidate]);
    }
  } else if (message.type === 'peer-left') {
    peerConnections.get(message.peerId)?.close();
    peerConnections.delete(message.peerId);
    pendingIceCandidates.delete(message.peerId);
    remoteAudio.srcObject = null;
    setCallStatus(peerConnections.size ? 'Disconnected' : 'Waiting for someone to join…', peerConnections.size ? 'disconnected' : 'waiting');
  } else if (message.type === 'error') {
    joinStatus.textContent = message.message;
    if (!localPeerId) await finishCall(false);
  }
}

function openSocket() {
  if (manuallyLeaving || !roomCode) return;
  const scheme = location.protocol === 'https:' ? 'wss:' : 'ws:';
  socket = new WebSocket(`${scheme}//${location.host}`);
  socket.addEventListener('open', () => {
    if (!manuallyLeaving) send({ type: 'join', roomCode });
  });
  socket.addEventListener('message', async (event) => {
    try { await handleSignal(JSON.parse(event.data)); }
    catch (error) { console.error('Signaling error:', error); setCallStatus('Connection problem', 'disconnected'); }
  });
  socket.addEventListener('close', () => {
    localPeerId = null;
    closePeerConnections();
    if (!manuallyLeaving) {
      setCallStatus('Disconnected — reconnecting…', 'disconnected');
      clearTimeout(reconnectTimer);
      reconnectTimer = setTimeout(openSocket, 1500);
    }
  });
  socket.addEventListener('error', () => socket.close());
}

async function updateAudioStats() {
  const codecNames = [];
  const channelCounts = [];
  const roundTrips = [];
  const bitrates = [];
  try {
    for (const [peerId, connection] of peerConnections) {
      try {
        const report = await connection.getStats();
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

async function finishCall(notifyServer = true) {
  manuallyLeaving = true;
  clearTimeout(reconnectTimer);
  clearInterval(statsTimer);
  statsTimer = null;
  if (notifyServer) send({ type: 'leave' });
  if (socket) {
    socket.onclose = null;
    socket.close();
    socket = null;
  }
  closePeerConnections();
  previousAudioStats.clear();
  localPeerId = null;
  if (localStream) localStream.getTracks().forEach((track) => track.stop());
  localStream = null;
  roomCode = '';
  muteButton.setAttribute('aria-pressed', 'false');
  muteButton.textContent = 'Mute';
  callScreen.hidden = true;
  joinScreen.hidden = false;
  joinButton.disabled = false;
}

joinForm.addEventListener('submit', async (event) => {
  event.preventDefault();
  roomCode = roomInput.value.trim();
  if (!roomCode) return;
  joinStatus.textContent = '';
  joinButton.disabled = true;
  manuallyLeaving = false;
  try {
    localStream = await captureAudio(selectedMode);
    activeRoom.textContent = roomCode;
    joinScreen.hidden = true;
    callScreen.hidden = false;
    setCallStatus('Connecting…', '');
    statsLine.textContent = '';
    statsTimer = setInterval(updateAudioStats, 2000);
    openSocket();
  } catch (error) {
    roomCode = '';
    joinButton.disabled = false;
    joinStatus.textContent = error.name === 'NotAllowedError'
      ? 'Microphone access was denied. Allow microphone access and try again.'
      : 'Could not access the microphone. Check your device and try again.';
  }
});

muteButton.addEventListener('click', () => {
  if (!localStream) return;
  const muted = localStream.getAudioTracks().every((track) => !track.enabled);
  localStream.getAudioTracks().forEach((track) => { track.enabled = muted; });
  muteButton.setAttribute('aria-pressed', String(!muted));
  muteButton.textContent = muted ? 'Mute' : 'Unmute';
});

leaveButton.addEventListener('click', () => finishCall());

for (const button of modeButtons) {
  button.addEventListener('click', () => selectAudioMode(button.dataset.audioMode));
}
updateModeUI();

window.addEventListener('load', () => {
  try {
    if ('serviceWorker' in navigator) {
      navigator.serviceWorker.register('/sw.js').catch((error) => console.warn('Service worker registration failed:', error));
    }
  } catch (error) {
    console.warn('Service worker registration failed:', error);
  }
});
