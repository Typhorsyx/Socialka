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
const displayNameInput = document.querySelector('#display-name');
const joinButton = document.querySelector('#join-button');
const joinStatus = document.querySelector('#join-status');
const callStatus = document.querySelector('#call-status');
const statusDot = document.querySelector('#status-dot');
const activeRoom = document.querySelector('#active-room');
const participantCount = document.querySelector('#participant-count');
const participantsList = document.querySelector('#participants-list');
const muteButton = document.querySelector('#mute-button');
const leaveButton = document.querySelector('#leave-button');
const remoteAudio = document.querySelector('#remote-audio');
// A future music player can be placed alongside the remote call audio controls.
const modeButtons = Array.from(document.querySelectorAll('[data-audio-mode]'));
const modeHints = Array.from(document.querySelectorAll('[data-mode-hint]'));
const modeError = document.querySelector('#mode-error');
const statsLine = document.querySelector('#audio-stats');
const audioSettings = document.querySelector('#audio-settings');
const settingsClose = document.querySelector('#settings-close');
const microphoneSelect = document.querySelector('#microphone-select');
const speakerSelect = document.querySelector('#speaker-select');
const deviceHint = document.querySelector('#device-hint');
const speakerHint = document.querySelector('#speaker-hint');
const settingsStatus = document.querySelector('#audio-settings-status');
const settingsOpenButtons = Array.from(document.querySelectorAll('[data-open-audio-settings]'));
const settingsCloseTargets = Array.from(document.querySelectorAll('[data-close-audio-settings]'));

function readSavedDeviceId(key) {
  try { return localStorage.getItem(key) || ''; }
  catch { return ''; }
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
let selectedMode = readSavedMode();
let selectedMicrophoneId = readSavedDeviceId('socialka-microphone-id');
let selectedSpeakerId = readSavedDeviceId('socialka-speaker-id');
let localDisplayName = '';
let socket = null;
let localStream = null;
let localPeerId = null;
let reconnectTimer = null;
let manuallyLeaving = false;
let statsTimer = null;
let modeErrorTimer = null;
let deviceMessageTimer = null;
let microphonePermissionGranted = false;
let recoveringMicrophone = false;
let audioContext = null;
let speakingTimer = null;
let settingsReturnFocus = null;
const peerConnections = new Map();
// Group calls can extend this per-peer connection map beyond the current two-person room.
const pendingIceCandidates = new Map();
const previousAudioStats = new Map();
const remoteAudioByPeer = new Map();
const participants = new Map();
const participantCards = new Map();
const analysers = new Map();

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
  return `Guest ${Math.floor(100 + Math.random() * 900)}`;
}

function setLocalDisplayName() {
  const name = sanitizeClientName(displayNameInput.value);
  displayNameInput.value = name;
  saveDisplayName();
  localDisplayName = name || guestName();
}

function renderParticipants() {
  participantsList.replaceChildren();
  participantCards.clear();
  const entries = Array.from(participants.entries());
  participantCount.textContent = `${entries.length} ${entries.length === 1 ? 'participant' : 'participants'}`;

  for (const [id, participant] of entries) {
    const card = document.createElement('article');
    card.className = 'participant-card';
    const avatar = document.createElement('span');
    avatar.className = 'participant-avatar';
    avatar.setAttribute('aria-hidden', 'true');
    avatar.textContent = (Array.from(participant.name.trim())[0] || '?').toLocaleUpperCase();
    const details = document.createElement('span');
    details.className = 'participant-details';
    const name = document.createElement('span');
    name.className = 'participant-name';
    name.textContent = participant.name;
    details.append(name);
    if (participant.isLocal) {
      const you = document.createElement('span');
      you.className = 'participant-you';
      you.textContent = 'You';
      details.append(you);
    }
    if (participant.isLocal && participant.muted) {
      const muted = document.createElement('span');
      muted.className = 'muted-icon';
      muted.setAttribute('role', 'img');
      muted.setAttribute('aria-label', 'Microphone muted');
      muted.title = 'Microphone muted';
      muted.textContent = '🔇';
      details.append(muted);
    }
    card.append(avatar, details);
    participantsList.append(card);
    participantCards.set(id, { card, avatar });
    if (participant.speaking && !(participant.isLocal && participant.muted)) avatar.classList.add('is-speaking');
  }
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
  if (participant.muted) participant.speaking = false;
  renderParticipants();
  if (participant.muted) updateParticipantCountAndSpeaking(id, false);
}

async function resumeSharedAudioContext() {
  const AudioContextClass = window.AudioContext || window.webkitAudioContext;
  if (!AudioContextClass) return;
  try {
    if (!audioContext || audioContext.state === 'closed') audioContext = new AudioContextClass();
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
  }, 100);
}

function clearParticipants() {
  participants.clear();
  participantCards.clear();
  participantsList.replaceChildren();
  participantCount.textContent = '0 participants';
}

function saveDeviceIds() {
  try {
    localStorage.setItem('socialka-microphone-id', selectedMicrophoneId);
    localStorage.setItem('socialka-speaker-id', selectedSpeakerId);
  } catch { /* Storage may be unavailable in private browsing. */ }
}

function deviceLabel(device, index, kind) {
  if (device.label) return device.label;
  return `${kind} ${index + 1}`;
}

function fillDeviceSelect(select, devices, kind, selectedId) {
  select.replaceChildren(new Option('System default', ''));
  devices.filter((device) => device.deviceId && device.deviceId !== 'default').forEach((device, index) => {
    select.add(new Option(deviceLabel(device, index, kind), device.deviceId));
  });
  select.value = devices.some((device) => device.deviceId === selectedId) ? selectedId : '';
}

function speakerSelectionSupported() {
  return typeof remoteAudio.setSinkId === 'function';
}

async function applySpeakerOutput(deviceId = selectedSpeakerId) {
  if (!speakerSelectionSupported()) return;
  // The current two-person UI routes all peer audio through remoteAudio; map values cover each active peer.
  const targets = new Set(remoteAudioByPeer.values());
  if (!targets.size) targets.add(remoteAudio);
  await Promise.all(Array.from(targets, (audio) => audio.setSinkId(deviceId || '')));
}

async function refreshAudioDevices() {
  const mediaDevices = navigator.mediaDevices;
  if (!mediaDevices?.enumerateDevices) {
    microphoneSelect.disabled = true;
    speakerSelect.disabled = true;
    deviceHint.textContent = 'Audio device selection is not available in this browser.';
    speakerHint.hidden = false;
    speakerHint.textContent = 'Speaker selection is not supported in this browser. Use the system sound settings.';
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
    if (!inputs.length) deviceHint.textContent = 'No microphone devices are available.';
    else if (!microphonePermissionGranted && inputs.every((device) => !device.label)) {
      deviceHint.textContent = 'Microphone names appear after microphone permission is granted.';
    } else deviceHint.textContent = '';

    fillDeviceSelect(speakerSelect, outputs, 'Speaker', selectedSpeakerId);
    speakerSelect.disabled = !speakerSelectionSupported() || outputs.length === 0;
    speakerHint.hidden = speakerSelectionSupported();
    speakerHint.textContent = speakerSelectionSupported()
      ? (outputs.length ? '' : 'No speaker devices are available; using the system default.')
      : 'Speaker selection is not supported in this browser. Use the system sound settings.';
    if (speakerSelectionSupported() && !selectedSpeakerId && outputs.length === 0) speakerHint.hidden = false;

    if (speakerSelectionSupported() && (!selectedSpeakerId || outputIds.has(selectedSpeakerId))) {
      try {
        await applySpeakerOutput(selectedSpeakerId);
      } catch {
        if (selectedSpeakerId) {
          showDeviceMessage('Could not restore the saved speaker. Using the system output.');
        }
      }
    }
  } catch {
    deviceHint.textContent = 'Could not list audio devices. Check browser permissions and try again.';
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
  track.addEventListener('ended', async () => {
    if (localStream?.getAudioTracks()[0] !== track || manuallyLeaving || recoveringMicrophone) return;
    recoveringMicrophone = true;
    selectedMicrophoneId = '';
    saveDeviceIds();
    microphoneSelect.value = '';
    const recovered = await changeMicrophone('', { showError: false });
    showDeviceMessage(recovered
      ? 'Microphone disconnected. Switched to the system default.'
      : 'Microphone disconnected. Could not access the system default.');
    recoveringMicrophone = false;
  });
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
      const senders = connection.getSenders().filter((item) => item.track?.kind === 'audio');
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
  audioSettings.hidden = false;
  settingsClose.focus();
  void refreshAudioDevices();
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
    return true;
  } catch (error) {
    microphoneSelect.value = selectedMicrophoneId;
    if (showError) showDeviceMessage('Could not switch microphone. The current microphone is still in use.');
    return false;
  }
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
    const capture = await captureAudio(mode, selectedMicrophoneId, true);
    await replaceLocalStream(capture.stream);
    selectedMode = mode;
    selectedMicrophoneId = capture.deviceId;
    saveMode(mode);
    saveDeviceIds();
    updateModeUI();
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
  for (const peerId of peerConnections.keys()) disconnectAnalyser(peerId);
  for (const connection of peerConnections.values()) connection.close();
  peerConnections.clear();
  remoteAudioByPeer.clear();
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
  remoteAudioByPeer.set(peerId, remoteAudio);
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
      createAnalyser(peerId, streams[0]);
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
    const existingPeers = Array.isArray(message.peers) ? message.peers : [];
    participants.clear();
    participants.set(localPeerId, {
      name: message.name || localDisplayName || 'Guest',
      isLocal: true,
      muted: Boolean(localStream?.getAudioTracks().some((track) => !track.enabled)),
      speaking: false
    });
    for (const peer of existingPeers) {
      const peerId = typeof peer === 'string' ? peer : (peer.id || peer.peerId);
      if (!peerId) continue;
      participants.set(peerId, {
        name: typeof peer === 'string' ? 'Guest' : (peer.name || 'Guest'),
        isLocal: false,
        muted: false,
        speaking: false
      });
    }
    renderParticipants();
    if (localStream && audioContext) createAnalyser('local', localStream);
    setCallStatus(existingPeers.length ? 'Connecting…' : 'Waiting for someone to join…', existingPeers.length ? '' : 'waiting');
    // Chat signaling can be added alongside these room peer messages later.
    for (const peer of existingPeers) {
      const peerId = typeof peer === 'string' ? peer : (peer.id || peer.peerId);
      if (!peerId) continue;
      if (localPeerId < peerId) await makeOffer(peerId);
      else createPeerConnection(peerId);
    }
  } else if (message.type === 'peer-joined') {
    const peerId = message.peerId || message.id;
    if (!peerId) return;
    participants.set(peerId, { name: message.name || 'Guest', isLocal: false, muted: false, speaking: false });
    renderParticipants();
    if (localPeerId < peerId) await makeOffer(peerId);
    else createPeerConnection(peerId);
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
    const peerId = message.peerId || message.id;
    disconnectAnalyser(peerId);
    peerConnections.get(peerId)?.close();
    peerConnections.delete(peerId);
    remoteAudioByPeer.delete(peerId);
    pendingIceCandidates.delete(peerId);
    participants.delete(peerId);
    renderParticipants();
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
    if (!manuallyLeaving) send({ type: 'join', roomCode, name: localDisplayName });
  });
  socket.addEventListener('message', async (event) => {
    try { await handleSignal(JSON.parse(event.data)); }
    catch (error) { console.error('Signaling error:', error); setCallStatus('Connection problem', 'disconnected'); }
  });
  socket.addEventListener('close', () => {
    localPeerId = null;
    closePeerConnections();
    if (!manuallyLeaving) {
      participants.clear();
      participants.set('local', {
        name: localDisplayName || 'Guest',
        isLocal: true,
        muted: Boolean(localStream?.getAudioTracks().some((track) => !track.enabled)),
        speaking: false
      });
      renderParticipants();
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
  for (const key of Array.from(analysers.keys())) disconnectAnalyser(key);
  clearInterval(speakingTimer);
  speakingTimer = null;
  if (audioContext && audioContext.state !== 'closed') {
    try { await audioContext.close(); } catch { /* The context may already be closed. */ }
  }
  audioContext = null;
  clearParticipants();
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
    showDeviceMessage('Could not change speaker. The current output is still in use.');
  }
}

joinForm.addEventListener('submit', async (event) => {
  event.preventDefault();
  setLocalDisplayName();
  void resumeSharedAudioContext();
  roomCode = roomInput.value.trim();
  if (!roomCode) return;
  joinStatus.textContent = '';
  joinButton.disabled = true;
  manuallyLeaving = false;
  try {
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
    participants.clear();
    participants.set('local', {
      name: localDisplayName,
      isLocal: true,
      muted: Boolean(localStream?.getAudioTracks().some((track) => !track.enabled)),
      speaking: false
    });
    renderParticipants();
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
  updateLocalParticipant();
  const localEntry = Array.from(participants.entries()).find(([, participant]) => participant.isLocal);
  if (localEntry && !muted) updateParticipantCountAndSpeaking(localEntry[0], false);
});

displayNameInput.addEventListener('input', saveDisplayName);

leaveButton.addEventListener('click', () => finishCall());

settingsOpenButtons.forEach((button) => {
  button.addEventListener('click', () => openAudioSettings(button));
});
settingsClose.addEventListener('click', closeAudioSettings);
settingsCloseTargets.forEach((target) => target.addEventListener('click', closeAudioSettings));
document.addEventListener('keydown', (event) => {
  if (event.key === 'Escape' && !audioSettings.hidden) closeAudioSettings();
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
void refreshAudioDevices();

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
