const path = require('path');
const http = require('http');
const { randomUUID } = require('crypto');
const express = require('express');
const WebSocket = require('ws');

const MAX_ROOM_SIZE = 4;
const app = express();
const server = http.createServer(app);
const wss = new WebSocket.Server({ server });
const rooms = new Map();

function sanitizeDisplayName(value) {
  const cleaned = typeof value === 'string'
    ? Array.from(value.replace(/[\u0000-\u001f\u007f-\u009f]/g, '').trim()).slice(0, 20).join('').trim()
    : '';
  return cleaned || `Guest ${Math.floor(100 + Math.random() * 900)}`;
}

app.get('/sw.js', (_req, res) => {
  res.set('Cache-Control', 'no-cache');
  res.type('application/javascript').sendFile(path.join(__dirname, 'public', 'sw.js'));
});
app.get('/manifest.webmanifest', (_req, res) => {
  res.type('application/manifest+json').sendFile(path.join(__dirname, 'public', 'manifest.webmanifest'));
});
app.use(express.static(path.join(__dirname, 'public')));
app.get('/health', (_req, res) => res.type('text').send('ok'));

function send(socket, message) {
  if (socket.readyState === WebSocket.OPEN) socket.send(JSON.stringify(message));
}

function removeFromRoom(socket, reason = 'disconnect') {
  if (!socket.roomCode || !socket.peerId) return;
  const room = rooms.get(socket.roomCode);
  if (room) {
    if (room.get(socket.peerId) === socket) {
      room.delete(socket.peerId);
      for (const peer of room.values()) send(peer, { type: 'peer-left', peerId: socket.peerId, reason });
      if (room.size === 0) rooms.delete(socket.roomCode);
    }
  }
  socket.roomCode = null;
  socket.peerId = null;
}

wss.on('connection', (socket) => {
  socket.peerId = randomUUID();
  socket.roomCode = null;
  socket.clientId = null;
  socket.isAlive = true;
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

    if (message.type === 'join') {
      const roomCode = typeof message.roomCode === 'string' ? message.roomCode.trim() : '';
      if (!roomCode || roomCode.length > 64) {
        return send(socket, { type: 'error', message: 'Enter a room code (up to 64 characters).' });
      }
      if (socket.roomCode === roomCode) return;
      removeFromRoom(socket, 'leave');

      const suppliedClientId = typeof message.clientId === 'string' ? message.clientId.trim() : '';
      const clientId = suppliedClientId && suppliedClientId.length <= 128
        ? suppliedClientId
        : randomUUID();
      socket.clientId = clientId;

      let room = rooms.get(roomCode);
      if (!room) {
        room = new Map();
        rooms.set(roomCode, room);
      }
      const oldEntry = Array.from(room.entries()).find(([, peer]) => peer.clientId === clientId);
      const resumed = Boolean(oldEntry);
      if (resumed) {
        const [oldPeerId, oldSocket] = oldEntry;
        socket.peerId = oldPeerId;
        oldSocket.roomCode = null;
        oldSocket.peerId = null;
        oldSocket.clientId = null;
        if (oldSocket.readyState === WebSocket.OPEN) oldSocket.close(4001, 'Replaced by reconnect');
      } else socket.peerId = randomUUID();

      if (!resumed && room.size >= MAX_ROOM_SIZE) {
        if (room.size === 0) rooms.delete(roomCode);
        return send(socket, { type: 'error', message: `This room is full (maximum ${MAX_ROOM_SIZE} people).` });
      }

      socket.displayName = sanitizeDisplayName(message.name);
      const existingPeers = Array.from(room, ([id, peer]) => ({ id, peerId: id, name: peer.displayName })).filter((peer) => peer.id !== socket.peerId);
      const firstPeerId = room.keys().next().value || socket.peerId;
      socket.roomCode = roomCode;
      room.set(socket.peerId, socket);
      const safeRoomCode = roomCode.replace(/[\u0000-\u001f\u007f-\u009f]/g, ' ').slice(0, 64);
      console.log(`[room] join ${safeRoomCode} ${String(socket.peerId).slice(0, 12)}${resumed ? ' (resumed)' : ''}`);
      send(socket, { type: 'joined', peerId: socket.peerId, name: socket.displayName, peers: existingPeers, firstPeerId, resumed });
      for (const [id, peer] of room) {
        if (peer !== socket && !resumed) send(peer, { type: 'peer-joined', id: socket.peerId, peerId: socket.peerId, name: socket.displayName, firstPeerId });
      }
      return;
    }

    if (message.type === 'leave') {
      if (socket.roomCode) console.log(`[room] leave ${socket.roomCode} ${String(socket.peerId).slice(0, 12)}`);
      removeFromRoom(socket, 'leave');
      return;
    }

    if (['offer', 'answer', 'ice'].includes(message.type)) {
      if (!socket.roomCode) return send(socket, { type: 'error', message: 'Join a room before signaling.' });
      const target = typeof message.target === 'string' ? message.target : '';
      const peer = rooms.get(socket.roomCode)?.get(target);
      if (!peer || peer === socket) return;
      send(peer, {
        type: message.type,
        from: socket.peerId,
        ...(message.description ? { description: message.description } : {}),
        ...(message.candidate ? { candidate: message.candidate } : {})
      });
      return;
    }

    send(socket, { type: 'error', message: 'Unknown message type.' });
  });

  socket.on('close', (code, reason) => {
    const safeReason = reason.toString().replace(/[\r\n]/g, ' ').slice(0, 120);
    console.log(`[ws] close ${socket.peerId ? String(socket.peerId).slice(0, 12) : 'unjoined'} code=${code}${safeReason ? ` reason=${JSON.stringify(safeReason)}` : ''}`);
    removeFromRoom(socket);
  });
  socket.on('error', (error) => {
    console.log(`[ws] error ${socket.peerId ? String(socket.peerId).slice(0, 12) : 'unjoined'} ${error.message.replace(/[\r\n]/g, ' ').slice(0, 120)}`);
    removeFromRoom(socket);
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
