const path = require('path');
const http = require('http');
const { randomUUID, randomBytes, randomInt, scryptSync, timingSafeEqual } = require('crypto');
const express = require('express');
const WebSocket = require('ws');

const MAX_ROOM_SIZE = 4;
const HOST_GRACE_MS = 30000;
const PASSWORD_ATTEMPT_LIMIT = 5;
const PASSWORD_COOLDOWN_MS = 30000;
const MUSIC_MAX_SECONDS = 86400;
const MUSIC_STATE_MIN_INTERVAL_MS = 150;
const ROOM_CODE_ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
const app = express();
const server = http.createServer(app);
const wss = new WebSocket.Server({ server });
const rooms = new Map();

function sanitizeDisplayName(value) {
  const cleaned = Array.from(value.replace(/[\u0000-\u001f\u007f-\u009f]/g, '').trim()).slice(0, 20).join('').trim();
  return cleaned || `Guest ${Math.floor(100 + Math.random() * 900)}`;
}

function normalizeRoomCode(value) {
  return value.trim().toUpperCase();
}

function sanitizeRoomName(value, roomCode) {
  const cleaned = Array.from(value.replace(/[\u0000-\u001f\u007f-\u009f]/g, '').trim()).slice(0, 40).join('').trim();
  return cleaned || `Room ${roomCode}`;
}

function makePasswordHash(password) {
  const salt = randomBytes(16);
  const hash = scryptSync(password, salt, 64);
  return { salt: salt.toString('hex'), hash: hash.toString('hex') };
}

function verifyPassword(password, stored) {
  if (!stored) return true;
  const candidate = scryptSync(password, Buffer.from(stored.salt, 'hex'), 64);
  return timingSafeEqual(candidate, Buffer.from(stored.hash, 'hex'));
}

function generateRoomCode() {
  return Array.from({ length: 6 }, () => ROOM_CODE_ALPHABET[randomInt(ROOM_CODE_ALPHABET.length)]).join('');
}

function onlineMembers(room) {
  return Array.from(room.members.values()).filter((member) => member.socket?.readyState === WebSocket.OPEN);
}

function publicRoomSettings(room) {
  const host = room.members.get(room.hostId);
  return {
    name: room.name,
    maxParticipants: room.maxParticipants,
    hasPassword: Boolean(room.password),
    locked: room.locked,
    defaultMode: room.defaultMode,
    hostId: room.hostId,
    hostName: host?.name || 'Host',
    participantCount: onlineMembers(room).length
  };
}

function cleanMusicText(value, max) {
  if (typeof value !== 'string') return '';
  return Array.from(value.replace(/[\u0000-\u001f\u007f-\u009f]/g, '').trim()).slice(0, max).join('').trim();
}

function clampNumber(value, min, max) {
  return Number.isFinite(value) ? Math.min(max, Math.max(min, value)) : min;
}

// Only the DJ's playback status lives on the server (no audio, no file names beyond the title).
function sanitizeMusicState(raw) {
  if (!raw || typeof raw !== 'object') return null;
  return {
    title: cleanMusicText(raw.title, 120),
    nextTitle: cleanMusicText(raw.nextTitle, 120),
    playing: raw.playing === true,
    position: clampNumber(raw.position, 0, MUSIC_MAX_SECONDS),
    duration: clampNumber(raw.duration, 0, MUSIC_MAX_SECONDS),
    index: Math.floor(clampNumber(raw.index, 0, 999)),
    queueCount: Math.floor(clampNumber(raw.queueCount, 0, 999)),
    updatedAt: Date.now()
  };
}

function publicMusic(room) {
  const dj = room.music.djId ? room.members.get(room.music.djId) : null;
  let state = room.music.state;
  if (!dj || !state) state = null;
  else if (state.playing) state = { ...state, position: Math.min(state.duration || MUSIC_MAX_SECONDS, state.position + (Date.now() - state.updatedAt) / 1000) };
  if (state) { state = { ...state }; delete state.updatedAt; }
  return { djId: dj ? dj.peerId : null, djName: dj ? dj.name : '', state };
}

function broadcastMusicDj(room) {
  const message = { type: 'music-dj', music: publicMusic(room) };
  for (const member of onlineMembers(room)) send(member.socket, message);
}

app.get('/sw.js', (_req, res) => {
  res.set('Cache-Control', 'no-cache');
  res.type('application/javascript').sendFile(path.join(__dirname, 'public', 'sw.js'));
});
app.get('/manifest.webmanifest', (_req, res) => {
  res.type('application/manifest+json').sendFile(path.join(__dirname, 'public', 'manifest.webmanifest'));
});
app.get('/api/rooms/:code', (req, res) => {
  const roomCode = normalizeRoomCode(req.params.code || '');
  const room = rooms.get(roomCode);
  res.set('Cache-Control', 'no-store');
  if (!room) return res.status(404).json({ error: 'Room not found.' });
  res.json({ roomCode, settings: publicRoomSettings(room) });
});
app.use(express.static(path.join(__dirname, 'public')));
app.get('/health', (_req, res) => res.type('text').send('ok'));

function send(socket, message) {
  if (socket.readyState === WebSocket.OPEN) socket.send(JSON.stringify(message));
}

function broadcastRoomSettings(room, summary = '', changedBy = null, summaryItems = []) {
  const message = { type: 'room-settings', settings: publicRoomSettings(room), summary, summaryItems, changedBy };
  for (const member of onlineMembers(room)) send(member.socket, message);
}

function transferHostIfNeeded(room) {
  if (room.hostId && room.members.has(room.hostId)) return '';
  const members = Array.from(room.members.values());
  const nextHost = members.find((member) => member.socket?.readyState === WebSocket.OPEN) || members[0];
  room.hostId = nextHost?.peerId || null;
  return nextHost ? `Host role passed to ${nextHost.name}.` : '';
}

function removeRoomMember(room, peerId, reason = 'leave', { notify = true } = {}) {
  const member = room.members.get(peerId);
  if (!member) return;
  clearTimeout(member.disconnectTimer);
  room.members.delete(peerId);
  if (member.socket) {
    member.socket.roomCode = null;
    member.socket.peerId = null;
    member.socket.clientId = null;
  }
  if (notify) {
    for (const peer of onlineMembers(room)) send(peer.socket, { type: 'peer-left', peerId, reason });
  }
  if (room.members.size === 0) {
    rooms.delete(room.code);
    return;
  }
  const djLeft = room.music.djId === peerId;
  if (djLeft) room.music = { djId: null, state: null };
  const hostSummary = transferHostIfNeeded(room);
  broadcastRoomSettings(room, hostSummary);
  if (djLeft) broadcastMusicDj(room);
}

function removeFromRoom(socket, reason = 'leave') {
  if (!socket.roomCode || !socket.peerId) return;
  const room = rooms.get(socket.roomCode);
  if (room?.members.get(socket.peerId)?.socket === socket) removeRoomMember(room, socket.peerId, reason);
  socket.roomCode = null;
  socket.peerId = null;
  socket.clientId = null;
}

function markDisconnected(socket) {
  if (!socket.roomCode || !socket.peerId) return;
  const room = rooms.get(socket.roomCode);
  const member = room?.members.get(socket.peerId);
  if (!room || !member || member.socket !== socket) return;
  member.socket = null;
  member.disconnectedAt = Date.now();
  socket.roomCode = null;
  socket.peerId = null;
  socket.clientId = null;
  for (const peer of onlineMembers(room)) send(peer.socket, { type: 'peer-left', peerId: member.peerId, reason: 'disconnect' });
  broadcastRoomSettings(room);
  clearTimeout(member.disconnectTimer);
  member.disconnectTimer = setTimeout(() => {
    const current = room.members.get(member.peerId);
    if (current !== member || current.socket || Date.now() - current.disconnectedAt < HOST_GRACE_MS) return;
    removeRoomMember(room, member.peerId, 'disconnect-expired', { notify: false });
  }, HOST_GRACE_MS);
  member.disconnectTimer.unref?.();
}

function socketMember(socket) {
  if (!socket.roomCode || !socket.peerId) return null;
  const room = rooms.get(socket.roomCode);
  const member = room?.members.get(socket.peerId);
  return room && member?.socket === socket ? { room, member } : null;
}

function createRoomRecord(code, options, hostId) {
  return {
    code,
    name: sanitizeRoomName(options.name, code),
    maxParticipants: options.maxParticipants,
    password: options.password ? makePasswordHash(options.password) : null,
    locked: false,
    defaultMode: options.defaultMode,
    hostId,
    music: { djId: null, state: null },
    members: new Map()
  };
}

function joinMessage(room, member, peers, resumed, created = false) {
  return {
    type: created ? 'created' : 'joined',
    roomCode: room.code,
    peerId: member.peerId,
    name: member.name,
    peers: peers.map((peer) => ({ id: peer.peerId, peerId: peer.peerId, name: peer.name })),
    firstPeerId: room.members.keys().next().value || member.peerId,
    resumed,
    settings: publicRoomSettings(room),
    music: publicMusic(room)
  };
}

function validateMemberInput(message) {
  if (message.name !== undefined && typeof message.name !== 'string') return 'Your name must be text.';
  if (message.password !== undefined && typeof message.password !== 'string') return 'Password must be text.';
  if (typeof message.password === 'string' && message.password.trim().length > 128) return 'Password must be 128 characters or fewer.';
  return '';
}

function ensureClientId(socket, message) {
  const supplied = typeof message.clientId === 'string' ? message.clientId.trim() : '';
  socket.clientId = supplied && supplied.length <= 128 ? supplied : randomUUID();
}

function handleCreateRoom(socket, message) {
  if (socket.roomCode) return send(socket, { type: 'error', code: 'invalid-input', message: 'Leave the current room before creating another.' });
  const memberError = validateMemberInput(message);
  if (memberError) return send(socket, { type: 'error', code: 'invalid-input', message: memberError });
  if (message.name !== undefined && typeof message.name !== 'string') return send(socket, { type: 'error', code: 'invalid-input', message: 'Room name must be text.' });
  if (!Number.isInteger(message.maxParticipants) || message.maxParticipants < 2 || message.maxParticipants > MAX_ROOM_SIZE) {
    return send(socket, { type: 'error', code: 'invalid-input', message: 'Participant limit must be 2, 3 or 4.' });
  }
  if (typeof message.defaultMode !== 'string' || !['voice', 'highQuality'].includes(message.defaultMode)) {
    return send(socket, { type: 'error', code: 'invalid-input', message: 'Choose Voice or High quality as the default audio mode.' });
  }
  if (message.roomName !== undefined && (typeof message.roomName !== 'string' || message.roomName.trim().length > 40)) {
    return send(socket, { type: 'error', code: 'invalid-input', message: 'Room name must be text and 40 characters or fewer.' });
  }

  ensureClientId(socket, message);
  const priorRoom = Array.from(rooms.values()).find((candidate) => Array.from(candidate.members.values()).some((member) => member.clientId === socket.clientId));
  const priorMember = priorRoom && Array.from(priorRoom.members.values()).find((member) => member.clientId === socket.clientId);
  if (priorRoom && priorMember && (!priorMember.disconnectedAt || Date.now() - priorMember.disconnectedAt < HOST_GRACE_MS)) {
    if (priorMember.socket && priorMember.socket !== socket) {
      priorMember.socket.roomCode = null;
      priorMember.socket.peerId = null;
      priorMember.socket.clientId = null;
      priorMember.socket.close(4001, 'Replaced by reconnect');
    }
    clearTimeout(priorMember.disconnectTimer);
    priorMember.socket = socket;
    priorMember.disconnectedAt = null;
    socket.peerId = priorMember.peerId;
    socket.roomCode = priorRoom.code;
    socket.displayName = priorMember.name;
    const peers = onlineMembers(priorRoom).filter((peer) => peer.peerId !== priorMember.peerId);
    send(socket, joinMessage(priorRoom, priorMember, peers, true, true));
    broadcastRoomSettings(priorRoom);
    return;
  }

  let code = generateRoomCode();
  while (rooms.has(code)) code = generateRoomCode();
  socket.peerId = randomUUID();
  socket.displayName = sanitizeDisplayName(message.name || '');
  const password = typeof message.password === 'string' ? message.password.trim() : '';
  const room = createRoomRecord(code, {
    name: message.roomName === undefined ? '' : message.roomName,
    maxParticipants: message.maxParticipants,
    password,
    defaultMode: message.defaultMode
  }, socket.peerId);

  const member = {
    peerId: socket.peerId,
    clientId: socket.clientId,
    name: socket.displayName,
    socket,
    joinedAt: Date.now(),
    disconnectedAt: null,
    disconnectTimer: null
  };
  room.members.set(member.peerId, member);
  rooms.set(code, room);
  socket.roomCode = code;
  send(socket, joinMessage(room, member, [], false, true));
  console.log(`[room] create ${code} ${String(socket.peerId).slice(0, 12)}`);
}

function handleJoinRoom(socket, message) {
  const memberError = validateMemberInput(message);
  if (memberError) return send(socket, { type: 'error', code: 'invalid-input', message: memberError });
  const rawCode = typeof message.roomCode === 'string' ? message.roomCode.trim() : '';
  if (!rawCode || rawCode.length > 64) return send(socket, { type: 'error', code: 'invalid-input', message: 'Enter a room code (up to 64 characters).' });
  const roomCode = normalizeRoomCode(rawCode);
  if (socket.roomCode === roomCode) return;
  let room = rooms.get(roomCode);
  if (!room) return send(socket, { type: 'error', code: 'room-not-found', message: 'Room not found.' });

  ensureClientId(socket, message);
  let existingMember = Array.from(room.members.values()).find((member) => member.clientId === socket.clientId);
  if (existingMember?.disconnectedAt && Date.now() - existingMember.disconnectedAt >= HOST_GRACE_MS) {
    removeRoomMember(room, existingMember.peerId, 'disconnect-expired', { notify: false });
    room = rooms.get(roomCode);
    existingMember = room ? Array.from(room.members.values()).find((member) => member.clientId === socket.clientId) : null;
    if (!room) return send(socket, { type: 'error', code: 'room-not-found', message: 'Room not found.' });
  }

  const resumed = Boolean(existingMember);
  const wasDisconnected = Boolean(existingMember && !existingMember.socket);
  if (!resumed) {
    if (room.locked) return send(socket, { type: 'error', code: 'room-locked', message: 'This room is locked. Nobody new can join right now.' });
    if (room.members.size >= room.maxParticipants) return send(socket, { type: 'error', code: 'room-full', message: `This room is full (maximum ${room.maxParticipants} people).`, params: { max: room.maxParticipants } });
    if (room.password) {
      if (Date.now() < socket.passwordBlockedUntil) return send(socket, { type: 'error', code: 'password-cooldown', message: 'Too many incorrect passwords. Wait 30 seconds before trying again.' });
      const password = typeof message.password === 'string' ? message.password.trim() : '';
      if (!password || !verifyPassword(password, room.password)) {
        socket.failedPasswordAttempts += 1;
        if (socket.failedPasswordAttempts >= PASSWORD_ATTEMPT_LIMIT) socket.passwordBlockedUntil = Date.now() + PASSWORD_COOLDOWN_MS;
        return send(socket, { type: 'error', code: password ? 'wrong-password' : 'password-required', message: password ? 'Wrong password.' : 'This room requires a password.' });
      }
    }
  } else if (existingMember.socket && existingMember.socket !== socket) {
    const oldSocket = existingMember.socket;
    oldSocket.roomCode = null;
    oldSocket.peerId = null;
    oldSocket.clientId = null;
    oldSocket.close(4001, 'Replaced by reconnect');
  }

  const clientId = socket.clientId;
  if (socket.roomCode) removeFromRoom(socket, 'leave');
  socket.clientId = clientId;
  room = rooms.get(roomCode);
  if (!room) return send(socket, { type: 'error', code: 'room-not-found', message: 'Room not found.' });

  let member = existingMember;
  if (resumed) {
    clearTimeout(member.disconnectTimer);
    member.socket = socket;
    member.disconnectedAt = null;
    member.name = sanitizeDisplayName(message.name || member.name);
    socket.peerId = member.peerId;
  } else {
    socket.peerId = randomUUID();
    member = {
      peerId: socket.peerId,
      clientId: socket.clientId,
      name: sanitizeDisplayName(message.name || ''),
      socket,
      joinedAt: Date.now(),
      disconnectedAt: null,
      disconnectTimer: null
    };
    room.members.set(member.peerId, member);
    if (!room.hostId) room.hostId = member.peerId;
  }
  socket.displayName = member.name;
  socket.roomCode = roomCode;
  socket.passwordBlockedUntil = 0;
  socket.failedPasswordAttempts = 0;
  const peers = onlineMembers(room).filter((peer) => peer.peerId !== member.peerId);
  send(socket, joinMessage(room, member, peers, resumed));
  if (!resumed) {
    for (const peer of peers) send(peer.socket, { type: 'peer-joined', id: member.peerId, peerId: member.peerId, name: member.name, firstPeerId: room.members.keys().next().value });
  } else if (wasDisconnected && peers.length) {
    // Peers may have discarded an old connection while this session was away.
    for (const peer of peers) send(peer.socket, { type: 'peer-joined', id: member.peerId, peerId: member.peerId, name: member.name, firstPeerId: room.members.keys().next().value, resumed: true });
  }
  broadcastRoomSettings(room);
  console.log(`[room] join ${roomCode} ${String(member.peerId).slice(0, 12)}${resumed ? ' (resumed)' : ''}`);
}

function handleRoomSettings(socket, message) {
  const context = socketMember(socket);
  if (!context) return send(socket, { type: 'error', code: 'not-in-room', message: 'Join a room before changing settings.' });
  const { room, member } = context;
  if (room.hostId !== member.peerId) return send(socket, { type: 'error', code: 'not-host', message: 'Only the room host can change settings.' });
  if (Object.hasOwn(message, 'password') && (typeof message.password !== 'string' || message.password.trim().length > 128)) {
    return send(socket, { type: 'error', code: 'invalid-input', message: 'Password must be text and 128 characters or fewer.' });
  }

  const next = {};
  if (Object.hasOwn(message, 'name')) {
    if (typeof message.name !== 'string' || message.name.trim().length > 40) return send(socket, { type: 'error', code: 'invalid-input', message: 'Room name must be text and 40 characters or fewer.' });
    next.name = sanitizeRoomName(message.name, room.code);
  }
  if (Object.hasOwn(message, 'maxParticipants')) {
    if (!Number.isInteger(message.maxParticipants) || message.maxParticipants < 2 || message.maxParticipants > MAX_ROOM_SIZE) return send(socket, { type: 'error', code: 'invalid-input', message: 'Participant limit must be 2, 3 or 4.' });
    if (message.maxParticipants < room.members.size) return send(socket, { type: 'error', code: 'limit-too-small', message: `The limit cannot be lower than the current ${room.members.size} participants.`, params: { count: room.members.size } });
    next.maxParticipants = message.maxParticipants;
  }
  if (Object.hasOwn(message, 'locked')) {
    if (typeof message.locked !== 'boolean') return send(socket, { type: 'error', code: 'invalid-input', message: 'Room lock must be true or false.' });
    next.locked = message.locked;
  }
  if (Object.hasOwn(message, 'defaultMode')) {
    if (typeof message.defaultMode !== 'string' || !['voice', 'highQuality'].includes(message.defaultMode)) return send(socket, { type: 'error', code: 'invalid-input', message: 'Choose Voice or High quality as the default audio mode.' });
    next.defaultMode = message.defaultMode;
  }
  let nextPassword = room.password;
  if (Object.hasOwn(message, 'passwordAction')) {
    if (!['keep', 'set', 'remove'].includes(message.passwordAction)) return send(socket, { type: 'error', code: 'invalid-input', message: 'Invalid password action.' });
    if (message.passwordAction === 'remove') nextPassword = null;
    if (message.passwordAction === 'set') {
      if (typeof message.password !== 'string' || !message.password.trim() || message.password.trim().length > 128) return send(socket, { type: 'error', code: 'invalid-input', message: 'Enter a password of 1 to 128 characters.' });
      nextPassword = makePasswordHash(message.password.trim());
    }
    if (message.passwordAction === 'keep' && Object.hasOwn(message, 'password') && typeof message.password !== 'string') return send(socket, { type: 'error', code: 'invalid-input', message: 'Password must be text.' });
  }

  const summaries = [];
  const summaryItems = [];
  if (next.name !== undefined && next.name !== room.name) { room.name = next.name; summaries.push('Host changed the room name.'); summaryItems.push({ code: 'name' }); }
  if (next.maxParticipants !== undefined && next.maxParticipants !== room.maxParticipants) { room.maxParticipants = next.maxParticipants; summaries.push(`Host changed the room limit to ${next.maxParticipants}.`); summaryItems.push({ code: 'limit', value: next.maxParticipants }); }
  if (next.locked !== undefined && next.locked !== room.locked) { room.locked = next.locked; summaries.push(`Host ${room.locked ? 'locked' : 'unlocked'} the room.`); summaryItems.push({ code: room.locked ? 'locked' : 'unlocked' }); }
  if (next.defaultMode !== undefined && next.defaultMode !== room.defaultMode) { room.defaultMode = next.defaultMode; summaries.push(`Host changed the default audio mode to ${next.defaultMode === 'voice' ? 'Voice' : 'High quality'}.`); summaryItems.push({ code: next.defaultMode === 'voice' ? 'mode-voice' : 'mode-high' }); }
  if (nextPassword !== room.password) {
    room.password = nextPassword;
    summaries.push(room.password ? 'Host changed the room password.' : 'Host removed the room password.');
    summaryItems.push({ code: room.password ? 'password-set' : 'password-removed' });
  }
  if (!summaries.length) { summaries.push('Room settings saved.'); summaryItems.push({ code: 'saved' }); }
  console.log(`[room] settings ${room.code} ${String(member.peerId).slice(0, 12)} ${summaries.join(' ')}`);
  broadcastRoomSettings(room, summaries.join(' '), member.peerId, summaryItems);
}

function handleKick(socket, message) {
  const context = socketMember(socket);
  if (!context) return send(socket, { type: 'error', code: 'not-in-room', message: 'Join a room before removing participants.' });
  const { room, member } = context;
  if (room.hostId !== member.peerId) return send(socket, { type: 'error', code: 'not-host', message: 'Only the room host can remove participants.' });
  const targetId = typeof message.target === 'string' ? message.target : '';
  const target = room.members.get(targetId);
  if (!targetId || targetId === member.peerId || !target?.socket) return send(socket, { type: 'error', code: 'invalid-input', message: 'Choose a connected participant to remove.' });
  send(target.socket, { type: 'kicked', message: 'The host removed you from this room.' });
  const targetSocket = target.socket;
  removeRoomMember(room, targetId, 'kick');
  targetSocket.close(4003, 'Removed by host');
  console.log(`[room] kick ${room.code} ${String(targetId).slice(0, 12)} by=${String(member.peerId).slice(0, 12)}`);
}

function handleMusicClaim(socket) {
  const context = socketMember(socket);
  if (!context) return send(socket, { type: 'error', code: 'not-in-room', message: 'Join a room before using music.' });
  const { room, member } = context;
  const current = room.music.djId ? room.members.get(room.music.djId) : null;
  const currentOnline = Boolean(current?.socket);
  if (current && currentOnline && current.peerId !== member.peerId && room.hostId !== member.peerId) {
    return send(socket, { type: 'error', code: 'dj-taken', message: `${current.name} is already the DJ.`, params: { name: current.name } });
  }
  if (current?.peerId === member.peerId) return broadcastMusicDj(room);
  room.music = { djId: member.peerId, state: null };
  console.log(`[music] dj ${room.code} ${String(member.peerId).slice(0, 12)}`);
  broadcastMusicDj(room);
}

function handleMusicRelease(socket) {
  const context = socketMember(socket);
  if (!context) return;
  const { room, member } = context;
  if (room.music.djId !== member.peerId) return;
  room.music = { djId: null, state: null };
  console.log(`[music] release ${room.code} ${String(member.peerId).slice(0, 12)}`);
  broadcastMusicDj(room);
}

function handleMusicState(socket, message) {
  const context = socketMember(socket);
  if (!context) return;
  const { room, member } = context;
  if (room.music.djId !== member.peerId) return;
  const now = Date.now();
  if (socket.lastMusicStateAt && now - socket.lastMusicStateAt < MUSIC_STATE_MIN_INTERVAL_MS) return;
  socket.lastMusicStateAt = now;
  const state = sanitizeMusicState(message.state);
  if (!state) return;
  room.music.state = state;
  const relay = publicMusic(room).state;
  for (const peer of onlineMembers(room)) {
    if (peer.peerId !== member.peerId) send(peer.socket, { type: 'music-state', state: relay });
  }
}

wss.on('connection', (socket) => {
  socket.peerId = randomUUID();
  socket.roomCode = null;
  socket.clientId = null;
  socket.isAlive = true;
  socket.failedPasswordAttempts = 0;
  socket.passwordBlockedUntil = 0;
  socket.on('pong', () => { socket.isAlive = true; });

  socket.on('message', (raw) => {
    let message;
    try {
      message = JSON.parse(raw.toString());
    } catch {
      return send(socket, { type: 'error', message: 'Invalid JSON message.' });
    }

    if (!message || typeof message.type !== 'string') {
      return send(socket, { type: 'error', message: 'Message type is required.' });
    }

    if (message.type === 'ping') {
      send(socket, { type: 'pong' });
      return;
    }
    if (message.type === 'pong') {
      socket.isAlive = true;
      return;
    }
    if (message.type === 'create-room') return handleCreateRoom(socket, message);
    if (message.type === 'join') return handleJoinRoom(socket, message);
    if (message.type === 'update-room-settings') return handleRoomSettings(socket, message);
    if (message.type === 'kick') return handleKick(socket, message);
    if (message.type === 'music-claim') return handleMusicClaim(socket);
    if (message.type === 'music-release') return handleMusicRelease(socket);
    if (message.type === 'music-state') return handleMusicState(socket, message);
    if (message.type === 'leave') {
      if (socket.roomCode) console.log(`[room] leave ${socket.roomCode} ${String(socket.peerId).slice(0, 12)}`);
      removeFromRoom(socket, 'leave');
      return;
    }
    if (['offer', 'answer', 'ice'].includes(message.type)) {
      const context = socketMember(socket);
      if (!context) return send(socket, { type: 'error', code: 'not-in-room', message: 'Join a room before signaling.' });
      const targetId = typeof message.target === 'string' ? message.target : '';
      const target = context.room.members.get(targetId);
      if (!target?.socket || target.socket === socket) return;
      send(target.socket, {
        type: message.type,
        from: socket.peerId,
        ...(message.description ? { description: message.description } : {}),
        ...(message.candidate ? { candidate: message.candidate } : {})
      });
      return;
    }
    send(socket, { type: 'error', code: 'invalid-input', message: 'Unknown message type.' });
  });

  socket.on('close', (code, reason) => {
    const safeReason = reason.toString().replace(/[\r\n]/g, ' ').slice(0, 120);
    console.log(`[ws] close ${socket.peerId ? String(socket.peerId).slice(0, 12) : 'unjoined'} code=${code}${safeReason ? ` reason=${JSON.stringify(safeReason)}` : ''}`);
    markDisconnected(socket);
  });
  socket.on('error', (error) => {
    console.log(`[ws] error ${socket.peerId ? String(socket.peerId).slice(0, 12) : 'unjoined'} ${error.message.replace(/[\r\n]/g, ' ').slice(0, 120)}`);
    markDisconnected(socket);
  });
});

const heartbeatTimer = setInterval(() => {
  for (const socket of wss.clients) {
    if (socket.isAlive === false) {
      console.log(`[ws] terminate heartbeat ${socket.peerId ? String(socket.peerId).slice(0, 12) : 'unjoined'}`);
      socket.terminate();
      continue;
    }
    socket.isAlive = false;
    if (socket.readyState === WebSocket.OPEN) socket.ping();
  }
}, 25000);
heartbeatTimer.unref?.();
wss.on('close', () => clearInterval(heartbeatTimer));

const port = Number(process.env.PORT) || 3000;
server.listen(port, '0.0.0.0', () => console.log(`Voice call app listening on port ${port}`));
