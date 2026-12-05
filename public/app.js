// Keep microphone processing switches here so they are easy to tune later.
const AUDIO_CONSTRAINTS = {
  echoCancellation: true,
  noiseSuppression: true,
  autoGainControl: true
};
const ICE_SERVERS = [{ urls: 'stun:stun.l.google.com:19302' }];
// Add TURN servers to this ICE configuration when deploying beyond basic connectivity.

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

let roomCode = '';
let socket = null;
let localStream = null;
let localPeerId = null;
let reconnectTimer = null;
let manuallyLeaving = false;
const peerConnections = new Map();
const pendingIceCandidates = new Map();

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
  await connection.setLocalDescription(offer);
  send({ type: 'offer', target: peerId, description: connection.localDescription });
}

async function handleSignal(message) {
  if (message.type === 'joined') {
    localPeerId = message.peerId;
    closePeerConnections();
    setCallStatus(message.peers.length ? 'Connecting…' : 'Waiting for someone to join…', message.peers.length ? '' : 'waiting');
    // Chat signaling and room messaging can be added alongside these peer messages later.
    for (const peerId of message.peers) {
      if (localPeerId < peerId) await makeOffer(peerId);
      else createPeerConnection(peerId);
    }
  } else if (message.type === 'peer-joined') {
    if (localPeerId < message.peerId) await makeOffer(message.peerId);
    else createPeerConnection(message.peerId);
  } else if (message.type === 'offer') {
    const connection = createPeerConnection(message.from);
    await connection.setRemoteDescription(message.description);
    await applyPendingIce(message.from, connection);
    const answer = await connection.createAnswer();
    await connection.setLocalDescription(answer);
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

async function finishCall(notifyServer = true) {
  manuallyLeaving = true;
  clearTimeout(reconnectTimer);
  if (notifyServer) send({ type: 'leave' });
  if (socket) {
    socket.onclose = null;
    socket.close();
    socket = null;
  }
  closePeerConnections();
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
    localStream = await navigator.mediaDevices.getUserMedia({ audio: AUDIO_CONSTRAINTS, video: false });
    activeRoom.textContent = roomCode;
    joinScreen.hidden = true;
    callScreen.hidden = false;
    setCallStatus('Connecting…', '');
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

window.addEventListener('load', () => {
  try {
    if ('serviceWorker' in navigator) {
      navigator.serviceWorker.register('/sw.js').catch((error) => console.warn('Service worker registration failed:', error));
    }
  } catch (error) {
    console.warn('Service worker registration failed:', error);
  }
});
