const path = require('path');
const http = require('http');
const { randomUUID, randomBytes, randomInt, scrypt, timingSafeEqual } = require('crypto');
const express = require('express');
const WebSocket = require('ws');
const { setupAccounts, createLimiter } = require('./accounts');
const { createFriendHub } = require('./friends');
const { createPush } = require('./push');
const { setupAppLinks } = require('./applinks');
const { createIceProvider } = require('./ice');
const { getClientIp } = require('./clientip');
const { createRateBucket } = require('./ratelimit');
const { reactionIsAllowed } = require('./public/reactions-core.js');
const { createSecurityHeaders, isOriginAllowed, parseAllowedOrigins } = require('./security');

const MAX_ROOM_SIZE = 8;
const HOST_GRACE_MS = 30000;
const PASSWORD_ATTEMPT_LIMIT = 5;
const PASSWORD_COOLDOWN_MS = 30000;
const PASSWORD_MIN_LENGTH = 4;
// Лимит на всю комнату: переподключение его не обнуляет.
// Неверные пароли считаем отдельно по IP, чтобы один человек не мог закрыть комнату для остальных; общий потолок защищает от перебора с многих адресов.
const ROOM_PASSWORD_FAIL_PER_IP = 10;
const ROOM_PASSWORD_FAIL_LIMIT = 60;
const ROOM_PASSWORD_FAIL_WINDOW_MS = 5 * 60 * 1000;
// Самые большие сообщения: SDP в комнате и токен Firebase в аккаунте.
const ROOM_MAX_PAYLOAD = 64 * 1024;
const ACCOUNT_MAX_PAYLOAD = 8 * 1024;
// Лимиты соединений (комната и аккаунт считаются вместе; у одного клиента обычно два сокета).
// Можно поменять на Render через переменные окружения MAX_CONNECTIONS и MAX_CONNECTIONS_PER_IP.
const MAX_CONNECTIONS = Number(process.env.MAX_CONNECTIONS) || 300;
const MAX_CONNECTIONS_PER_IP = Number(process.env.MAX_CONNECTIONS_PER_IP) || 20;
const TRUSTED_PROXY_HOPS = Math.max(1, Number(process.env.TRUSTED_PROXY_HOPS) || 1);
// Создание комнат: с одного IP не чаще N в минуту (комната с паролем ещё и считает хеш).
const ROOM_CREATE_PER_MIN = Math.max(1, Math.floor(Number(process.env.ROOM_CREATE_PER_MIN)) || 6);
const MUSIC_MAX_SECONDS = 86400;
const MUSIC_STATE_MIN_INTERVAL_MS = 150;
const MUSIC_MAX_QUEUE = 60;
const CHAT_HISTORY_LIMIT = 100;
// Files in chat live in server memory only while the room is alive (nothing is written to disk).
const CHAT_FILE_MAX_BYTES = 8 * 1024 * 1024;
const CHAT_FILES_PER_ROOM_MAX = 25;
const CHAT_FILES_ROOM_BYTES = 40 * 1024 * 1024;
const CHAT_FILES_TOTAL_BYTES = (Number(process.env.CHAT_FILES_TOTAL_MB) || 150) * 1024 * 1024;
const CHAT_FILE_ORPHAN_MS = 2 * 60 * 1000;
// Shared whiteboard: slides with strokes in normalized 0..1 coordinates, kept in memory while the room is alive.
const BOARD_MAX_SLIDES = 20;
const BOARD_MAX_STROKES = 400;
const BOARD_MAX_ROOM_POINTS = 60000;
const BOARD_MAX_STROKE_POINTS = 2500;
const BOARD_MAX_CHUNK_POINTS = 80;
const BOARD_ACTIVITY_QUIET_MS = 90 * 1000;
const BOARD_MAX_OBJECTS = 60;
const BOARD_MAX_ROOM_OBJECTS = 300;
const BOARD_OBJECT_KINDS = new Set(['rect', 'ellipse', 'text', 'sticker']);
const CHAT_MAX_LENGTH = 500;
const CHAT_RATE_WINDOW_MS = 10000;
const CHAT_RATE_MAX = 6;
// Модерация: повторные нарушения в чате (слишком часто / одно и то же) дают временный мьют чата.
const CHAT_STRIKES_MAX = 3;
const CHAT_STRIKE_WINDOW_MS = 60000;
const CHAT_MUTE_MS = 60000;
const CHAT_DUPLICATE_WINDOW_MS = 10000;
// Удалённых хозяином запоминаем на время жизни комнаты; жалоб не больше 5 в минуту с одного соединения.
const ROOM_BANS_MAX = 50;
// Бан по IP живёт недолго: за одним мобильным IP (CGNAT) сидят многие. По clientId и аккаунту бан держится, пока жива комната.
const IP_BAN_MS = 10 * 60 * 1000;
const REPORT_RATE_WINDOW_MS = 60000;
const REPORT_RATE_MAX = 5;
// Один человек не может занять всю общую очередь музыки.
const MUSIC_MAX_PER_MEMBER = 30;
// Общий лимит сообщений на одно WebSocket-соединение (сигналинг звонка шлёт пачки, поэтому запас большой).
const WS_RATE_BURST = Number(process.env.WS_RATE_BURST) || 300;
const WS_RATE_PER_SEC = Number(process.env.WS_RATE_PER_SEC) || 50;
const WS_RATE_MAX_DROPS = Number(process.env.WS_RATE_MAX_DROPS) || 200;
// Демонстрация экрана: сам поток идёт напрямую между участниками (как голос и музыка), сервер хранит только
// «кто сейчас показывает экран» и пересылает просьбу зрителя «не присылай мне картинку» (screen-watch).
// Показывать экран может каждый; одновременно в комнате не больше MAX_SCREEN_SHARES показов (у каждого показа своя нагрузка на сеть).
const MAX_SCREEN_SHARES = Math.max(1, Math.floor(Number(process.env.MAX_SCREEN_SHARES)) || 4);
const REACTION_RATE_WINDOW_MS = 5000;
const REACTION_RATE_MAX = 8;
const HAND_RATE_WINDOW_MS = 10000;
const HAND_RATE_MAX = 10;
const SCREEN_RATE_WINDOW_MS = 10000;
const SCREEN_RATE_MAX = 20;
// Камера: как и показ экрана, видео идёт напрямую между участниками; сервер хранит только «у кого включена камера»
// и пересылает просьбу зрителя «не присылай мне картинку» (camera-watch). Звук камеры не нужен: голос идёт своим каналом.
// Лимит нужен потому, что в полной сетке каждая камера грузит исходящий канал на каждого зрителя.
const MAX_CAMERAS = Math.max(1, Math.floor(Number(process.env.MAX_CAMERAS)) || 6);
const CAMERA_RATE_WINDOW_MS = 10000;
const CAMERA_RATE_MAX = 20;
const ROOM_CODE_ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
const app = express();
app.disable('x-powered-by');
app.use(createSecurityHeaders());
// Доп. разрешённые Origin для WebSocket (через запятую), если клиент открывается с другого адреса, чем сервер.
const ALLOWED_ORIGINS = parseAllowedOrigins(process.env.ALLOWED_ORIGINS);
const server = http.createServer(app);
const wss = new WebSocket.Server({ noServer: true, maxPayload: ROOM_MAX_PAYLOAD });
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

// scrypt считается в пуле потоков (не блокирует сервер: раньше scryptSync замирал на ~30 мс при каждой проверке).
function scryptAsync(password, salt) {
  return new Promise((resolve, reject) => scrypt(password, salt, 64, (error, key) => (error ? reject(error) : resolve(key))));
}

async function makePasswordHash(password) {
  const salt = randomBytes(16);
  const hash = await scryptAsync(password, salt);
  return { salt: salt.toString('hex'), hash: hash.toString('hex') };
}

async function verifyPassword(password, stored) {
  if (!stored) return true;
  const candidate = await scryptAsync(password, Buffer.from(stored.salt, 'hex'));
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

// Stage 8b: the room keeps one shared queue in memory (no audio, only titles). Every item points at
// the participant who added it (by clientId, so it re-attaches if they come back) and plays from that
// participant's device: the server tells the owner which of their local tracks to load and play.
function newMusic() {
  return { controlMode: 'host', queue: [], currentId: null, playing: false, position: 0, duration: 0, updatedAt: 0 };
}

function isOnline(member) {
  return Boolean(member?.socket) && member.socket.readyState === WebSocket.OPEN;
}

function memberByClientId(room, clientId) {
  if (!clientId) return null;
  for (const member of room.members.values()) if (member.clientId === clientId) return member;
  return null;
}

function musicItemOwner(room, item) { return memberByClientId(room, item.ownerKey); }
function musicItemAvailable(room, item) { return !item.failed && isOnline(musicItemOwner(room, item)); }
function musicCurrentItem(room) { return room.music.queue.find((item) => item.id === room.music.currentId) || null; }
function musicPlayer(room) { const item = musicCurrentItem(room); return item ? musicItemOwner(room, item) : null; }
function canControlMusic(room, member) { return room.music.controlMode === 'all' || room.hostId === member.peerId; }

function musicPosition(room) {
  const music = room.music;
  if (!music.playing) return music.position;
  const moved = music.position + (Date.now() - music.updatedAt) / 1000;
  return music.duration > 0 ? Math.min(music.duration, moved) : moved;
}

function publicMusic(room) {
  const music = room.music;
  const player = musicPlayer(room);
  return {
    controlMode: music.controlMode,
    currentId: music.currentId,
    playerId: player ? player.peerId : null,
    playing: music.playing,
    position: musicPosition(room),
    duration: music.duration,
    queue: music.queue.map((item) => {
      const owner = musicItemOwner(room, item);
      return {
        id: item.id,
        trackId: item.trackId,
        kind: item.kind,
        title: item.title,
        duration: item.duration,
        ownerId: owner ? owner.peerId : null,
        ownerName: owner ? owner.name : item.ownerName,
        available: musicItemAvailable(room, item)
      };
    })
  };
}

function broadcastMusic(room) {
  const message = { type: 'music', music: publicMusic(room) };
  for (const member of onlineMembers(room)) send(member.socket, message);
}

// Список показов экрана в комнате: только peerId, наличие звука и время начала (названия окон не передаются).
function publicScreens(room) {
  const list = [];
  for (const member of room.members.values()) {
    if (member.screen) list.push({ peerId: member.peerId, audio: member.screen.audio, startedAt: member.screen.startedAt });
  }
  return list.sort((a, b) => a.startedAt - b.startedAt);
}

function broadcastScreens(room) {
  const message = { type: 'screens', screens: publicScreens(room), max: MAX_SCREEN_SHARES };
  for (const member of onlineMembers(room)) send(member.socket, message);
}

// Список включённых камер в комнате: только peerId и время включения (что именно снимает камера, сервер не знает).
function publicCameras(room) {
  const list = [];
  for (const member of room.members.values()) {
    if (member.camera) list.push({ peerId: member.peerId, startedAt: member.camera.startedAt });
  }
  return list.sort((a, b) => a.startedAt - b.startedAt);
}

function broadcastCameras(room) {
  const message = { type: 'cameras', cameras: publicCameras(room), max: MAX_CAMERAS };
  for (const member of onlineMembers(room)) send(member.socket, message);
}

function musicError(socket, code, message, params) {
  send(socket, { type: 'error', code, message, ...(params ? { params } : {}) });
}

// Stops whatever is playing: the owner's device releases the music track.
function musicStopCurrent(room) {
  const music = room.music;
  const player = musicPlayer(room);
  if (isOnline(player)) send(player.socket, { type: 'music-stop' });
  music.currentId = null;
  music.playing = false;
  music.position = 0;
  music.duration = 0;
  music.updatedAt = Date.now();
}

// The item must be available (owner online). The owner's device loads it; the previous owner's device lets go.
function musicStartItem(room, item, autoplay) {
  const music = room.music;
  const owner = musicItemOwner(room, item);
  const previous = musicPlayer(room);
  if (isOnline(previous) && previous !== owner) send(previous.socket, { type: 'music-stop' });
  music.currentId = item.id;
  music.playing = autoplay;
  music.position = 0;
  music.duration = item.duration || 0;
  music.updatedAt = Date.now();
  if (isOnline(owner)) send(owner.socket, { type: 'music-load', itemId: item.id, trackId: item.trackId, kind: item.kind, autoplay, position: 0 });
}

function musicFindNext(room, fromIndex) {
  const { queue } = room.music;
  for (let index = fromIndex + 1; index < queue.length; index += 1) if (musicItemAvailable(room, queue[index])) return queue[index];
  return null;
}

function musicFindPrevious(room, fromIndex) {
  const { queue } = room.music;
  for (let index = fromIndex - 1; index >= 0; index -= 1) if (musicItemAvailable(room, queue[index])) return queue[index];
  return null;
}

// Current track finished (or failed): continue with the next playable one, or stay on this one, paused at 0.
function musicAdvanceAfterEnd(room) {
  const music = room.music;
  const index = music.queue.findIndex((item) => item.id === music.currentId);
  const next = musicFindNext(room, index);
  if (next) return musicStartItem(room, next, true);
  music.playing = false;
  music.position = 0;
  music.updatedAt = Date.now();
}

function musicRemoveItem(room, item) {
  const music = room.music;
  const index = music.queue.indexOf(item);
  if (index < 0) return;
  const wasCurrent = item.id === music.currentId;
  const wasPlaying = wasCurrent && music.playing;
  if (wasCurrent) musicStopCurrent(room);
  music.queue.splice(index, 1);
  if (wasPlaying) {
    const next = music.queue.slice(index).find((candidate) => musicItemAvailable(room, candidate));
    if (next) musicStartItem(room, next, true);
  }
}

// A member left the room: their items go away on leave/kick, and stay (unavailable) when they only lost connection.
function musicOnMemberGone(room, member, reason) {
  const music = room.music;
  if (!music.queue.some((item) => item.ownerKey === member.clientId)) return;
  const currentIndex = music.queue.findIndex((item) => item.id === music.currentId);
  const wasCurrentMine = currentIndex >= 0 && music.queue[currentIndex].ownerKey === member.clientId;
  const wasPlaying = wasCurrentMine && music.playing;
  const after = music.queue.slice(currentIndex + 1).filter((item) => item.ownerKey !== member.clientId);
  const dropItems = reason === 'leave' || reason === 'kick';
  if (dropItems) music.queue = music.queue.filter((item) => item.ownerKey !== member.clientId);
  if (wasCurrentMine) {
    music.playing = false;
    music.updatedAt = Date.now();
    if (dropItems) { music.currentId = null; music.position = 0; music.duration = 0; }
    if (wasPlaying) {
      const next = after.find((item) => musicItemAvailable(room, item));
      if (next) musicStartItem(room, next, true);
    }
  }
}

// A returning owner of the current track gets it loaded again, paused at the room's position.
function musicResyncPlayer(room, member) {
  const item = musicCurrentItem(room);
  if (!item || item.failed || item.ownerKey !== member.clientId || !isOnline(member)) return;
  send(member.socket, { type: 'music-load', itemId: item.id, trackId: item.trackId, kind: item.kind, autoplay: false, position: musicPosition(room), resume: true });
}

app.get('/sw.js', (_req, res) => {
  res.set('Cache-Control', 'no-cache');
  res.type('application/javascript').sendFile(path.join(__dirname, 'public', 'sw.js'));
});
app.get('/manifest.webmanifest', (_req, res) => {
  res.type('application/manifest+json').sendFile(path.join(__dirname, 'public', 'manifest.webmanifest'));
});
// Android App Links: ссылка-приглашение открывается в приложении (ANDROID_CERT_SHA256 = отпечаток release.jks).
setupAppLinks(app);
// TURN: клиент спрашивает временные данные для relay-соединений (ключи Cloudflare остаются на сервере).
const iceProvider = createIceProvider();
const iceHits = new Map();
// Логины TURN живут 6 часов, клиент обновляет их раз в 30 минут; чужой сайт получить их через браузер посетителя не может (проверка Origin).
const ICE_PER_MIN = 60; // запас: за одним мобильным IP (CGNAT) сидят многие, а TURN нужен именно им
app.get('/api/ice', async (req, res) => {
  res.set('Cache-Control', 'no-store');
  if (!isOriginAllowed(req.headers.origin, req.headers.host, ALLOWED_ORIGINS) || String(req.headers['sec-fetch-site'] || '') === 'cross-site') {
    return res.status(403).json({ error: 'Forbidden.' });
  }
  const ip = clientIp(req);
  const nowMs = Date.now();
  const recent = (iceHits.get(ip) || []).filter((time) => nowMs - time < 60000);
  if (recent.length >= ICE_PER_MIN) return res.status(429).json({ error: 'Too many requests.' });
  recent.push(nowMs);
  iceHits.set(ip, recent);
  if (iceHits.size > 5000) for (const [key, times] of iceHits) if (!times.some((time) => nowMs - time < 60000)) iceHits.delete(key);
  res.json(await iceProvider.get());
});
// Лимит на проверку комнаты по коду: иначе коды можно перебирать (30 запросов в минуту с одного IP).
const roomLookupAllow = createLimiter(30, 60000);
const roomCreateAllow = createLimiter(ROOM_CREATE_PER_MIN, 60000);
app.get('/api/rooms/:code', (req, res) => {
  if (!roomLookupAllow(clientIp(req))) {
    res.set('Cache-Control', 'no-store');
    return res.status(429).json({ error: 'Too many requests.' });
  }
  const roomCode = normalizeRoomCode(req.params.code || '');
  const room = rooms.get(roomCode);
  res.set('Cache-Control', 'no-store');
  if (!room) return res.status(404).json({ error: 'Room not found.' });
  res.json({ roomCode, settings: publicRoomSettings(room) });
});
const accounts = setupAccounts(app, express);

// Два WebSocket на одном порту: комнаты (путь /) и аккаунт с друзьями (путь /ws/account, только если аккаунты включены).
const accountWss = new WebSocket.Server({ noServer: true, maxPayload: ACCOUNT_MAX_PAYLOAD });
// Приглашения в комнату (A3): хаб спрашивает у сервера комнат, есть ли у clientId живое соединение в комнате.
function roomMemberForInvite(rawCode, clientId) {
  if (typeof rawCode !== 'string' || typeof clientId !== 'string') return null;
  const room = rooms.get(normalizeRoomCode(rawCode));
  const member = room ? memberByClientId(room, clientId) : null;
  if (!room || !member || member.socket?.readyState !== WebSocket.OPEN) return null;
  return { code: room.code, name: room.name, hasPassword: Boolean(room.password), locked: room.locked, full: room.members.size >= room.maxParticipants };
}
// Push (пункт 5): работает, если в проекте Firebase есть Cloud Messaging; иначе всё как раньше.
const push = accounts?.messaging ? createPush({ db: accounts.db, messaging: accounts.messaging }) : null;
if (accounts) console.log(`[push] ${push ? 'enabled' : 'disabled (firebase-admin messaging is not available)'}`);
const friendHub = accounts ? createFriendHub({
  db: accounts.db,
  accounts,
  push,
  rooms: { member: roomMemberForInvite, exists: (code) => rooms.has(normalizeRoomCode(String(code))) }
}) : null;
if (accounts && friendHub) accounts.onAvatarChange = (uid, avatar) => { friendHub.avatarChanged(uid, avatar); roomsAvatarChanged(uid, avatar); };
// Адрес аватарки участника комнаты: по коду комнаты и peerId (случайный UUID, виден только в этой комнате), без раскрытия uid.
if (accounts) {
  app.get('/api/room-avatar/:code/:peerId', async (req, res) => {
    try {
      const room = rooms.get(normalizeRoomCode(String(req.params.code || '')));
      const member = room?.members.get(String(req.params.peerId || ''));
      if (!member?.uid || !member.avatar) return res.status(404).json({ error: 'not-found' });
      await accounts.sendAvatar(req, res, member.uid);
    } catch (error) {
      if (res.headersSent) return;
      res.status(error.status || 500).json({ error: error.code || 'server-error' });
    }
  });
}
if (accounts && friendHub) accounts.onAccountDeleted = (uid) => friendHub.accountDeleted(uid);
accountWss.on('connection', (socket) => {
  socket.isAlive = true;
  socket.on('pong', () => { socket.isAlive = true; });
  // Без этого обработчика ошибка кадра (например, слишком большое сообщение) роняет весь сервер.
  socket.on('error', (error) => console.log(`[account-ws] error ${error.message.slice(0, 120)}`));
  // Лимит сообщений на соединение (как у комнат) и таймаут: сокет, который не прислал auth, не занимает место вечно.
  const bucket = createRateBucket({ burst: 60, perSecond: 10, maxDrops: 100 });
  socket.prependListener('message', () => { if (bucket.take() === 'close') socket.close(1008, 'Too many messages'); });
  const authTimer = setTimeout(() => { if (!socket.authed) socket.close(4008, 'Auth timeout'); }, ACCOUNT_AUTH_TIMEOUT_MS);
  authTimer.unref?.();
  socket.once('close', () => clearTimeout(authTimer));
  friendHub.handleConnection(socket);
});
const ACCOUNT_AUTH_TIMEOUT_MS = Number(process.env.ACCOUNT_AUTH_TIMEOUT_MS) || 15000;
const connectionsByIp = new Map();
let totalConnections = 0;
let lastLimitLogAt = 0;
function clientIp(req) { return getClientIp(req, TRUSTED_PROXY_HOPS); }
function rejectUpgrade(socket, status, text, reason, ip) {
  if (Date.now() - lastLimitLogAt > 10000) {
    lastLimitLogAt = Date.now();
    console.log(`[ws] rejected ${reason} ip=${ip} total=${totalConnections}`);
  }
  socket.end(`HTTP/1.1 ${status} ${text}\r\nConnection: close\r\nContent-Length: 0\r\n\r\n`);
}
function acceptUpgrade(wsServer, req, socket, head) {
  const ip = clientIp(req);
  if (!isOriginAllowed(req.headers.origin, req.headers.host, ALLOWED_ORIGINS)) return rejectUpgrade(socket, 403, 'Forbidden', `origin ${String(req.headers.origin).slice(0, 80).replace(/[\r\n]/g, ' ')}`, ip);
  if (totalConnections >= MAX_CONNECTIONS) return rejectUpgrade(socket, 503, 'Service Unavailable', 'total', ip);
  if ((connectionsByIp.get(ip) || 0) >= MAX_CONNECTIONS_PER_IP) return rejectUpgrade(socket, 429, 'Too Many Requests', 'per-ip', ip);
  wsServer.handleUpgrade(req, socket, head, (ws) => {
    totalConnections += 1;
    connectionsByIp.set(ip, (connectionsByIp.get(ip) || 0) + 1);
    ws.once('close', () => {
      totalConnections -= 1;
      const left = (connectionsByIp.get(ip) || 1) - 1;
      if (left > 0) connectionsByIp.set(ip, left); else connectionsByIp.delete(ip);
    });
    ws.remoteIp = ip;
    wsServer.emit('connection', ws, req);
  });
}
server.on('upgrade', (req, socket, head) => {
  let pathname = '/';
  try { pathname = new URL(req.url, 'http://localhost').pathname; } catch { /* путь по умолчанию */ }
  if (pathname === '/ws/account') {
    if (!friendHub) return socket.destroy();
    return acceptUpgrade(accountWss, req, socket, head);
  }
  acceptUpgrade(wss, req, socket, head);
});


// ---------- whiteboard ----------
function boardOf(room) {
  if (!room.board) room.board = { slides: [{ id: randomUUID().slice(0, 8), owner: null, strokes: [], objects: [] }], points: 0, presenter: null };
  return room.board;
}

function boardSlidePoints(slide) {
  return slide.strokes.reduce((sum, stroke) => sum + stroke.points.length, 0);
}

function boardSend(room, payload, exceptPeerId) {
  for (const peer of onlineMembers(room)) if (peer.peerId !== exceptPeerId) send(peer.socket, payload);
}

function boardCanManage(room, member, slide) {
  return room.hostId === member.peerId || slide.owner === member.peerId;
}

function handleBoardSync(socket) {
  const context = socketMember(socket);
  if (!context) return;
  const board = boardOf(context.room);
  send(socket, { type: 'board-state', slides: board.slides, present: board.presenter?.slide || null });
}

// First change after a quiet minute and a half: tell the others once, so they know someone started working on the board.
function boardActivity(room, member) {
  const board = boardOf(room);
  const now = Date.now();
  if (!board.lastAt || now - board.lastAt > BOARD_ACTIVITY_QUIET_MS) boardSend(room, { type: 'board-activity', name: member.name }, member.peerId);
  board.lastAt = now;
}

function boardFindSlide(board, id) {
  return typeof id === 'string' ? board.slides.find((item) => item.id === id) : null;
}

// Objects (shapes, text, stickers) use the same 0..1 coordinates as strokes. Everything is clamped here, never trusted.
function boardCleanObject(raw, base) {
  const kind = base ? base.kind : raw.kind;
  if (!BOARD_OBJECT_KINDS.has(kind)) return null;
  const num = (value, min, max, fallback) => (Number.isFinite(Number(value)) && value !== null && value !== '' ? Math.round(Math.min(max, Math.max(min, Number(value))) * 10000) / 10000 : fallback);
  const source = { ...(base || {}), ...raw };
  const object = { id: base ? base.id : raw.id, owner: base ? base.owner : raw.owner, kind, cx: num(source.cx, 0, 1, 0.5), cy: num(source.cy, 0, 1, 0.5), color: typeof source.color === 'string' && /^#[0-9a-f]{6}$/i.test(source.color) ? source.color.toLowerCase() : '#ffffff' };
  if (kind === 'rect' || kind === 'ellipse') {
    object.w = num(source.w, 0.03, 1, 0.2);
    object.h = num(source.h, 0.03, 1, 0.14);
  } else if (kind === 'text') {
    const text = typeof source.text === 'string' ? source.text.replace(/[\u0000-\u001f\u007f]/g, ' ').trim().slice(0, 80) : '';
    if (!text) return null;
    object.text = text;
    object.size = num(source.size, 0.03, 0.25, 0.08);
  } else {
    const emoji = typeof source.emoji === 'string' ? Array.from(source.emoji.replace(/[\u0000-\u001f\u007f\s]/g, '')).slice(0, 8).join('') : '';
    if (!emoji) return null;
    object.emoji = emoji;
    object.size = num(source.size, 0.05, 0.4, 0.14);
  }
  return object;
}

function boardObjectsTotal(board) {
  return board.slides.reduce((sum, slide) => sum + slide.objects.length, 0);
}

function handleBoardObjectAdd(socket, message) {
  const context = socketMember(socket);
  if (!context) return;
  const { room, member } = context;
  const board = boardOf(room);
  const slide = boardFindSlide(board, message.slide);
  const raw = message.object;
  if (!slide || !raw || typeof raw !== 'object' || typeof raw.id !== 'string' || !raw.id || raw.id.length > 40) return;
  if (slide.objects.some((item) => item.id === raw.id)) return;
  if (slide.objects.length >= BOARD_MAX_OBJECTS || boardObjectsTotal(board) >= BOARD_MAX_ROOM_OBJECTS) return send(socket, { type: 'error', code: 'board-full', message: 'The board is full: clear a slide or remove one.' });
  const object = boardCleanObject({ ...raw, owner: member.peerId });
  if (!object) return;
  slide.objects.push(object);
  boardActivity(room, member);
  boardSend(room, { type: 'board-object', slide: slide.id, object }, member.peerId);
}

// Move, resize, recolor or edit: only the person who made the object or the host.
function handleBoardObjectUpdate(socket, message) {
  const context = socketMember(socket);
  if (!context) return;
  const { room, member } = context;
  const slide = boardFindSlide(boardOf(room), message.slide);
  const current = slide && typeof message.id === 'string' ? slide.objects.find((item) => item.id === message.id) : null;
  if (!current || !message.patch || typeof message.patch !== 'object' || (room.hostId !== member.peerId && current.owner !== member.peerId)) return;
  const patch = {};
  for (const key of ['cx', 'cy', 'w', 'h', 'size', 'color', 'text', 'emoji']) if (message.patch[key] !== undefined) patch[key] = message.patch[key];
  const object = boardCleanObject(patch, current);
  if (!object) return;
  slide.objects[slide.objects.indexOf(current)] = object;
  boardSend(room, { type: 'board-object', slide: slide.id, object }, member.peerId);
}

function handleBoardObjectRemove(socket, message) {
  const context = socketMember(socket);
  if (!context) return;
  const { room, member } = context;
  const slide = boardFindSlide(boardOf(room), message.slide);
  const index = slide && typeof message.id === 'string' ? slide.objects.findIndex((item) => item.id === message.id) : -1;
  if (index < 0 || (room.hostId !== member.peerId && slide.objects[index].owner !== member.peerId)) return;
  slide.objects.splice(index, 1);
  boardSend(room, { type: 'board-object-remove', slide: slide.id, id: message.id });
}

// Presentation: the host shows one slide to everyone (it appears behind the call). Only the host starts, moves or stops it.
function handleBoardPresent(socket, message) {
  const context = socketMember(socket);
  if (!context) return;
  const { room, member } = context;
  if (room.hostId !== member.peerId) return;
  const board = boardOf(room);
  if (message.on === false) return boardStopPresenting(room);
  const slide = boardFindSlide(board, message.slide);
  if (!slide) return;
  board.presenter = { peerId: member.peerId, slide: slide.id };
  boardSend(room, { type: 'board-present', slide: slide.id, by: member.peerId });
}

function boardStopPresenting(room) {
  const board = room.board;
  if (!board?.presenter) return;
  board.presenter = null;
  boardSend(room, { type: 'board-present', slide: null });
}

// The presentation ends together with the person who runs it: they left, lost the connection or are no longer the host.
function boardCheckPresenter(room) {
  const presenter = room.board?.presenter;
  if (!presenter) return;
  const member = room.members.get(presenter.peerId);
  if (!member || !isOnline(member) || room.hostId !== presenter.peerId) boardStopPresenting(room);
}

function handleBoardStroke(socket, message) {
  const context = socketMember(socket);
  if (!context) return;
  const { room, member } = context;
  const board = boardOf(room);
  const slide = typeof message.slide === 'string' ? board.slides.find((item) => item.id === message.slide) : null;
  if (!slide || typeof message.id !== 'string' || message.id.length > 40 || !Array.isArray(message.points)) return;
  const points = [];
  for (const point of message.points.slice(0, BOARD_MAX_CHUNK_POINTS)) {
    if (!Array.isArray(point) || !Number.isFinite(point[0]) || !Number.isFinite(point[1])) continue;
    points.push([Math.round(Math.min(1, Math.max(0, point[0])) * 10000) / 10000, Math.round(Math.min(1, Math.max(0, point[1])) * 10000) / 10000]);
  }
  if (!points.length) return;
  let stroke = slide.strokes.find((item) => item.id === message.id);
  if (stroke && stroke.peerId !== member.peerId) return;
  const full = () => send(socket, { type: 'error', code: 'board-full', message: 'The board is full: clear a slide or remove one.' });
  if (!stroke) {
    if (slide.strokes.length >= BOARD_MAX_STROKES) return full();
    const width = Number(message.width);
    stroke = { id: message.id, peerId: member.peerId, color: typeof message.color === 'string' && /^#[0-9a-f]{6}$/i.test(message.color) ? message.color.toLowerCase() : '#ffffff', width: Number.isFinite(width) ? Math.min(0.04, Math.max(0.002, width)) : 0.006, erase: message.erase === true, points: [] };
    slide.strokes.push(stroke);
  }
  if (stroke.points.length + points.length > BOARD_MAX_STROKE_POINTS || board.points + points.length > BOARD_MAX_ROOM_POINTS) return full();
  stroke.points.push(...points);
  board.points += points.length;
  // First stroke after a quiet minute and a half: tell the others once, so they know someone started drawing.
  boardActivity(room, member);
  boardSend(room, { type: 'board-stroke', slide: slide.id, stroke: { id: stroke.id, peerId: stroke.peerId, color: stroke.color, width: stroke.width, erase: stroke.erase }, points }, member.peerId);
}

// Remove my last stroke on a slide.
function handleBoardUndo(socket, message) {
  const context = socketMember(socket);
  if (!context) return;
  const { room, member } = context;
  const board = boardOf(room);
  const slide = typeof message.slide === 'string' ? board.slides.find((item) => item.id === message.slide) : null;
  if (!slide) return;
  let index = -1;
  for (let i = slide.strokes.length - 1; i >= 0; i -= 1) if (slide.strokes[i].peerId === member.peerId) { index = i; break; }
  if (index < 0) return;
  const [removed] = slide.strokes.splice(index, 1);
  board.points -= removed.points.length;
  boardSend(room, { type: 'board-stroke-remove', slide: slide.id, id: removed.id });
}

// Clear a slide: the host or the person who made the slide.
function handleBoardClear(socket, message) {
  const context = socketMember(socket);
  if (!context) return;
  const { room, member } = context;
  const board = boardOf(room);
  const slide = typeof message.slide === 'string' ? board.slides.find((item) => item.id === message.slide) : null;
  if (!slide || !boardCanManage(room, member, slide)) return;
  board.points -= boardSlidePoints(slide);
  slide.strokes = [];
  slide.objects = [];
  boardSend(room, { type: 'board-clear', slide: slide.id });
}

function handleBoardSlideAdd(socket) {
  const context = socketMember(socket);
  if (!context) return;
  const { room, member } = context;
  const board = boardOf(room);
  if (board.slides.length >= BOARD_MAX_SLIDES) return send(socket, { type: 'error', code: 'board-full', message: 'The board is full: clear a slide or remove one.' });
  const slide = { id: randomUUID().slice(0, 8), owner: member.peerId, strokes: [], objects: [] };
  board.slides.push(slide);
  boardSend(room, { type: 'board-slide', slide, by: member.peerId });
}

// Remove a slide (host or its maker); the last slide is only cleared.
function handleBoardSlideRemove(socket, message) {
  const context = socketMember(socket);
  if (!context) return;
  const { room, member } = context;
  const board = boardOf(room);
  const index = typeof message.slide === 'string' ? board.slides.findIndex((item) => item.id === message.slide) : -1;
  if (index < 0 || !boardCanManage(room, member, board.slides[index])) return;
  if (board.slides.length === 1) return handleBoardClear(socket, message);
  const [removed] = board.slides.splice(index, 1);
  board.points -= boardSlidePoints(removed);
  boardSend(room, { type: 'board-slide-remove', id: removed.id });
  // The slide on show was removed: the presentation moves to the neighbour.
  if (board.presenter?.slide === removed.id) {
    board.presenter.slide = board.slides[Math.min(index, board.slides.length - 1)].id;
    boardSend(room, { type: 'board-present', slide: board.presenter.slide });
  }
}

// ---------- files in chat (HTTP upload, kept in memory while the room is alive) ----------
const chatUploadIpAllow = createLimiter(20, 60000);
const chatUploadPeerAllow = createLimiter(8, 60000);
const chatDownloadAllow = createLimiter(240, 60000);

function chatFileKind(buffer, mime) {
  const at = (offset, text) => buffer.length >= offset + text.length && buffer.toString('latin1', offset, offset + text.length) === text;
  if (/^image\/(jpeg|png|gif|webp)$/.test(mime)) {
    const ok = (mime === 'image/jpeg' && buffer[0] === 0xff && buffer[1] === 0xd8 && buffer[2] === 0xff)
      || (mime === 'image/png' && at(1, 'PNG'))
      || (mime === 'image/gif' && at(0, 'GIF8'))
      || (mime === 'image/webp' && at(0, 'RIFF') && at(8, 'WEBP'));
    if (ok) return { kind: 'image', mime };
  }
  if (mime === 'video/mp4' && at(4, 'ftyp')) return { kind: 'video', mime };
  if (mime === 'video/webm' && buffer[0] === 0x1a && buffer[1] === 0x45 && buffer[2] === 0xdf && buffer[3] === 0xa3) return { kind: 'video', mime };
  return { kind: 'file', mime: 'application/octet-stream' };
}

function cleanFileName(value) {
  let name = '';
  try { name = decodeURIComponent(String(value || '')); } catch { name = ''; }
  name = Array.from(name.replace(/[\u0000-\u001f\u007f-\u009f\\/:*?"<>|]/g, '').trim()).slice(0, 100).join('').trim();
  return name || 'file';
}

function chatFilesBytes(room) {
  let total = 0;
  for (const file of room.files.values()) total += file.size;
  return total;
}

function chatFilesTotalBytes() {
  let total = 0;
  for (const room of rooms.values()) total += chatFilesBytes(room);
  return total;
}

function dropOrphanFiles(room) {
  const now = Date.now();
  for (const [id, file] of room.files) if (!file.attached && now - file.at > CHAT_FILE_ORPHAN_MS) room.files.delete(id);
}

// Checks who is uploading BEFORE the body is read, so strangers cannot make the server buffer megabytes.
function chatUploadGate(req, res, next) {
  const fail = (status, error) => { res.set('Cache-Control', 'no-store'); return res.status(status).json({ error }); };
  if (!chatUploadIpAllow(clientIp(req))) return fail(429, 'rate-limited');
  const room = rooms.get(normalizeRoomCode(String(req.params.code || '')));
  const peerId = String(req.get('x-peer-id') || '');
  const clientId = String(req.get('x-client-id') || '');
  const member = room?.members.get(peerId);
  if (!room || !member || !clientId || member.clientId !== clientId) return fail(403, 'forbidden');
  if (!chatUploadPeerAllow(`${room.code}:${peerId}`)) return fail(429, 'rate-limited');
  const length = Number(req.get('content-length'));
  if (!Number.isFinite(length) || length <= 0) return fail(411, 'length-required');
  if (length > CHAT_FILE_MAX_BYTES) return fail(413, 'too-big');
  dropOrphanFiles(room);
  if (room.files.size >= CHAT_FILES_PER_ROOM_MAX || chatFilesBytes(room) + length > CHAT_FILES_ROOM_BYTES || chatFilesTotalBytes() + length > CHAT_FILES_TOTAL_BYTES) return fail(413, 'storage-full');
  if (Array.from(room.files.values()).filter((file) => file.owner === peerId && !file.attached).length >= 3) return fail(429, 'rate-limited');
  req.chatRoom = room;
  req.chatMember = member;
  next();
}

app.post('/api/chat-file/:code', chatUploadGate, express.raw({ type: () => true, limit: CHAT_FILE_MAX_BYTES }), (req, res) => {
  res.set('Cache-Control', 'no-store');
  const body = req.body;
  if (!Buffer.isBuffer(body) || !body.length) return res.status(400).json({ error: 'empty' });
  const room = req.chatRoom;
  const { kind, mime } = chatFileKind(body, String(req.get('content-type') || '').split(';')[0].trim().toLowerCase());
  const file = { id: randomUUID(), owner: req.chatMember.peerId, name: cleanFileName(req.get('x-file-name')), kind, mime, size: body.length, data: body, at: Date.now(), attached: false };
  room.files.set(file.id, file);
  console.log(`[chat-file] ${room.code} ${kind} ${body.length}B`);
  res.json({ id: file.id, kind, name: file.name, size: file.size });
});

app.use((error, req, res, next) => {
  if (req.path.startsWith('/api/chat-file/')) return res.status(error.status === 413 ? 413 : 400).json({ error: error.status === 413 ? 'too-big' : 'bad-request' });
  return next(error);
});

// Download: the room code plus the random file id act as the key (like the room avatar address). Range is supported for video.
app.get('/api/chat-file/:code/:id', (req, res) => {
  if (!chatDownloadAllow(clientIp(req))) return res.status(429).json({ error: 'rate-limited' });
  const room = rooms.get(normalizeRoomCode(String(req.params.code || '')));
  const file = room?.files.get(String(req.params.id || ''));
  if (!file || !file.attached) return res.status(404).json({ error: 'not-found' });
  const inline = file.kind === 'image' || file.kind === 'video';
  res.set({
    'Content-Type': file.mime,
    'Accept-Ranges': 'bytes',
    'Cache-Control': 'private, max-age=3600',
    'Content-Security-Policy': "default-src 'none'; sandbox",
    'Content-Disposition': `${inline ? 'inline' : 'attachment'}; filename*=UTF-8''${encodeURIComponent(file.name).replace(/['()*]/g, (char) => `%${char.charCodeAt(0).toString(16).toUpperCase()}`)}`
  });
  const range = /^bytes=(\d*)-(\d*)$/.exec(String(req.headers.range || ''));
  if (range && (range[1] || range[2])) {
    let start = range[1] ? Number(range[1]) : Math.max(0, file.size - Number(range[2]));
    let end = range[1] && range[2] ? Number(range[2]) : file.size - 1;
    end = Math.min(end, file.size - 1);
    if (start > end || start >= file.size) { res.set('Content-Range', `bytes */${file.size}`); return res.status(416).end(); }
    res.status(206).set({ 'Content-Range': `bytes ${start}-${end}/${file.size}`, 'Content-Length': String(end - start + 1) });
    return res.end(file.data.subarray(start, end + 1));
  }
  res.set('Content-Length', String(file.size));
  res.end(file.data);
});

app.use(express.static(path.join(__dirname, 'public')));
// /health отвечают клиенты (экран ожидания) и внешний «будильник» Render; no-store, чтобы ответ не брался из кэша перед сервером.
app.get('/health', (_req, res) => { res.set('Cache-Control', 'no-store'); res.type('text').send('ok'); });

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

// Модерация. Бан хранится в комнате (по clientId и, если он не общий с кем-то из участников, по IP).
function publicBans(room) {
  return Array.from(room.bans.values()).map((ban) => ({ id: ban.id, name: ban.name }));
}

function sendBansToHost(room) {
  const host = room.members.get(room.hostId);
  if (isOnline(host)) send(host.socket, { type: 'bans', bans: publicBans(room) });
}

function isBanned(room, clientId, ip, uid = null) {
  for (const ban of room.bans.values()) {
    if (ban.clientId === clientId || (ban.ip && ban.ip === ip && Date.now() - ban.at < IP_BAN_MS) || (uid && ban.uid === uid)) return true;
  }
  return false;
}

function reportCounts(room) {
  const counts = {};
  for (const member of room.members.values()) {
    const reporters = room.reports.get(member.clientId);
    if (reporters?.size) counts[member.peerId] = reporters.size;
  }
  return counts;
}

function removeRoomMember(room, peerId, reason = 'leave', { notify = true } = {}) {
  const member = room.members.get(peerId);
  if (!member) return;
  clearTimeout(member.disconnectTimer);
  const hadScreen = Boolean(member.screen);
  const hadCamera = Boolean(member.camera);
  member.screen = null;
  member.camera = null;
  room.members.delete(peerId);
  room.reports.delete(member.clientId);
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
    friendHub?.roomClosed(room.code);
    return;
  }
  musicOnMemberGone(room, member, reason);
  const hostSummary = transferHostIfNeeded(room);
  boardCheckPresenter(room);
  broadcastRoomSettings(room, hostSummary);
  if (hostSummary) {
    sendBansToHost(room);
    sendChatMutesToHost(room);
    const newHost = room.members.get(room.hostId);
    if (isOnline(newHost)) send(newHost.socket, { type: 'reports', reports: reportCounts(room) });
  }
  broadcastMusic(room);
  if (hadScreen) broadcastScreens(room);
  if (hadCamera) broadcastCameras(room);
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
  boardCheckPresenter(room);
  broadcastRoomSettings(room);
  if (room.music.queue.some((item) => item.ownerKey === member.clientId)) broadcastMusic(room);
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
    password: options.passwordHash || null,
    passwordFailures: [],
    locked: false,
    defaultMode: options.defaultMode,
    hostId,
    music: newMusic(),
    chat: [],
    files: new Map(),
    bans: new Map(),
    reports: new Map(),
    chatState: new Map(),
    members: new Map()
  };
}

function joinMessage(room, member, peers, resumed, created = false) {
  return {
    type: created ? 'created' : 'joined',
    roomCode: room.code,
    peerId: member.peerId,
    name: member.name,
    peers: peers.map((peer) => ({ id: peer.peerId, peerId: peer.peerId, name: peer.name, muted: peer.muted === true, hand: peer.handRaised === true, ...(peer.avatar ? { avatar: peer.avatar } : {}) })),
    firstPeerId: room.members.keys().next().value || member.peerId,
    resumed,
    settings: publicRoomSettings(room),
    music: publicMusic(room),
    screens: publicScreens(room),
    screenMax: MAX_SCREEN_SHARES,
    cameras: publicCameras(room),
    cameraMax: MAX_CAMERAS,
    chat: room.chat,
    boardPresent: room.board?.presenter?.slide || null,
    ...(room.hostId === member.peerId ? { bans: publicBans(room), reports: reportCounts(room), chatMutes: chatHostMutedPeers(room) } : {})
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

function handleCreateRoom(socket, message, passwordHash = null) {
  if (socket.roomCode) return send(socket, { type: 'error', code: 'invalid-input', message: 'Leave the current room before creating another.' });
  const memberError = validateMemberInput(message);
  if (memberError) return send(socket, { type: 'error', code: 'invalid-input', message: memberError });
  if (message.name !== undefined && typeof message.name !== 'string') return send(socket, { type: 'error', code: 'invalid-input', message: 'Room name must be text.' });
  if (!Number.isInteger(message.maxParticipants) || message.maxParticipants < 2 || message.maxParticipants > MAX_ROOM_SIZE) {
    return send(socket, { type: 'error', code: 'invalid-input', message: 'Participant limit must be between 2 and 8.' });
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
    broadcastMusic(priorRoom);
    musicResyncPlayer(priorRoom, priorMember);
    return;
  }

  const password = typeof message.password === 'string' ? message.password.trim() : '';
  if (password && password.length < PASSWORD_MIN_LENGTH) return send(socket, { type: 'error', code: 'invalid-input', message: 'Password must be at least 4 characters.' });
  if (!passwordHash) {
    // Первый проход: лимит считаем один раз, до дорогого хеша.
    if (!roomCreateAllow(socket.remoteIp || 'unknown')) return send(socket, { type: 'error', code: 'rate-limit', message: 'Too many messages. Slow down.' });
    if (password) return { hash: password };
  }
  let code = generateRoomCode();
  while (rooms.has(code)) code = generateRoomCode();
  socket.peerId = randomUUID();
  socket.displayName = sanitizeDisplayName(message.name || '');
  const room = createRoomRecord(code, {
    name: message.roomName === undefined ? '' : message.roomName,
    maxParticipants: message.maxParticipants,
    passwordHash,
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

function handleJoinRoom(socket, message, check = null) {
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
    if (isBanned(room, socket.clientId, socket.remoteIp)) return send(socket, { type: 'error', code: 'banned', message: 'The host removed you from this room. You cannot rejoin.' });
    if (room.locked) return send(socket, { type: 'error', code: 'room-locked', message: 'This room is locked. Nobody new can join right now.' });
    if (room.members.size >= room.maxParticipants) return send(socket, { type: 'error', code: 'room-full', message: `This room is full (maximum ${room.maxParticipants} people).`, params: { max: room.maxParticipants } });
    if (room.password) {
      if (Date.now() < socket.passwordBlockedUntil) return send(socket, { type: 'error', code: 'password-cooldown', message: 'Too many incorrect passwords. Wait 30 seconds before trying again.' });
      const password = typeof message.password === 'string' ? message.password.trim() : '';
      room.passwordFailures = room.passwordFailures.filter((entry) => Date.now() - entry.at < ROOM_PASSWORD_FAIL_WINDOW_MS);
      const ipFailures = room.passwordFailures.filter((entry) => entry.ip === socket.remoteIp).length;
      if (password && (ipFailures >= ROOM_PASSWORD_FAIL_PER_IP || room.passwordFailures.length >= ROOM_PASSWORD_FAIL_LIMIT)) return send(socket, { type: 'error', code: 'password-cooldown', message: 'Too many incorrect passwords for this room. Try again in a few minutes.' });
      let passwordOk = false;
      if (password) {
        // Хеш считается асинхронно: просим обёртку проверить пароль и вызвать нас ещё раз (все проверки выше пройдут заново).
        if (!check || check.stored !== room.password) return { verify: { password, stored: room.password } };
        passwordOk = check.ok;
      }
      if (!passwordOk) {
        if (password) room.passwordFailures.push({ at: Date.now(), ip: socket.remoteIp || '' });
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
  // The app was closed and reopened: the old audio connections are dead, so everyone builds new ones.
  const restarted = resumed && message.fresh === true;
  if (restarted) for (const peer of peers) send(peer.socket, { type: 'peer-left', peerId: member.peerId, reason: 'leave' });
  // The app was reopened: whatever this person was sharing before is gone.
  if (restarted) member.handRaised = false;
  const lostScreen = restarted && Boolean(member.screen);
  if (lostScreen) member.screen = null;
  const lostCamera = restarted && Boolean(member.camera);
  if (lostCamera) member.camera = null;
  send(socket, joinMessage(room, member, peers, resumed && !restarted));
  if (!resumed || restarted) {
    for (const peer of peers) send(peer.socket, { type: 'peer-joined', id: member.peerId, peerId: member.peerId, name: member.name, muted: member.muted === true, hand: member.handRaised === true, ...(member.avatar ? { avatar: member.avatar } : {}), firstPeerId: room.members.keys().next().value });
  } else if (wasDisconnected && peers.length) {
    // Peers may have discarded an old connection while this session was away.
    for (const peer of peers) send(peer.socket, { type: 'peer-joined', id: member.peerId, peerId: member.peerId, name: member.name, muted: member.muted === true, hand: member.handRaised === true, ...(member.avatar ? { avatar: member.avatar } : {}), firstPeerId: room.members.keys().next().value, resumed: true });
  }
  broadcastRoomSettings(room);
  broadcastMusic(room);
  if (lostScreen) broadcastScreens(room);
  if (lostCamera) broadcastCameras(room);
  musicResyncPlayer(room, member);
  console.log(`[room] join ${roomCode} ${String(member.peerId).slice(0, 12)}${resumed ? ' (resumed)' : ''}`);
}

function handleRoomSettings(socket, message, hashed = null) {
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
    if (!Number.isInteger(message.maxParticipants) || message.maxParticipants < 2 || message.maxParticipants > MAX_ROOM_SIZE) return send(socket, { type: 'error', code: 'invalid-input', message: 'Participant limit must be between 2 and 8.' });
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
      if (message.password.trim().length < PASSWORD_MIN_LENGTH) return send(socket, { type: 'error', code: 'invalid-input', message: 'Password must be at least 4 characters.' });
      if (!hashed) return { hash: message.password.trim() };
      nextPassword = hashed;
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
    room.passwordFailures = [];
    summaries.push(room.password ? 'Host changed the room password.' : 'Host removed the room password.');
    summaryItems.push({ code: room.password ? 'password-set' : 'password-removed' });
  }
  if (!summaries.length) { summaries.push('Room settings saved.'); summaryItems.push({ code: 'saved' }); }
  console.log(`[room] settings ${room.code} ${String(member.peerId).slice(0, 12)} ${summaries.join(' ')}`);
  broadcastRoomSettings(room, summaries.join(' '), member.peerId, summaryItems);
}

// Участник включил или выключил свой микрофон: остальные показывают у него значок «замьючен». Звук от этого не меняется.
function handleMute(socket, message) {
  const context = socketMember(socket);
  if (!context || typeof message.muted !== 'boolean') return;
  const { room, member } = context;
  if ((member.muted === true) === message.muted) return;
  member.muted = message.muted;
  for (const peer of onlineMembers(room)) if (peer.peerId !== member.peerId) send(peer.socket, { type: 'peer-muted', peerId: member.peerId, muted: member.muted });
}

// Реакция-эмодзи: сервер пропускает только значки из общего списка и пересылает остальным, ничего не храня.
function handleReaction(socket, message) {
  const context = socketMember(socket);
  if (!context || !reactionIsAllowed(message.emoji)) return;
  const { room, member } = context;
  const now = Date.now();
  socket.reactionTimes = (socket.reactionTimes || []).filter((time) => now - time < REACTION_RATE_WINDOW_MS);
  if (socket.reactionTimes.length >= REACTION_RATE_MAX) return send(socket, { type: 'error', code: 'rate-limit', message: 'Too many messages. Slow down.' });
  socket.reactionTimes.push(now);
  for (const peer of onlineMembers(room)) if (peer.peerId !== member.peerId) send(peer.socket, { type: 'peer-reaction', peerId: member.peerId, emoji: message.emoji });
}

// Поднятая рука: просто флажок участника, остальным уходит peer-hand. Частые переключения режем, чтобы не засыпать комнату уведомлениями.
function handleHand(socket, message) {
  const context = socketMember(socket);
  if (!context || typeof message.raised !== 'boolean') return;
  const { room, member } = context;
  if ((member.handRaised === true) === message.raised) return;
  const now = Date.now();
  socket.handTimes = (socket.handTimes || []).filter((time) => now - time < HAND_RATE_WINDOW_MS);
  if (socket.handTimes.length >= HAND_RATE_MAX) return send(socket, { type: 'error', code: 'rate-limit', message: 'Too many messages. Slow down.' });
  socket.handTimes.push(now);
  member.handRaised = message.raised;
  for (const peer of onlineMembers(room)) if (peer.peerId !== member.peerId) send(peer.socket, { type: 'peer-hand', peerId: member.peerId, raised: member.handRaised });
}

// Аватарка в комнате. Комната анонимна, поэтому клиент после входа присылает Firebase-токен (сообщение identify):
// сервер сам проверяет его и берёт версию фото из профиля. uid другим участникам НЕ раскрывается, им уходит только номер версии,
// а картинка берётся по адресу /api/room-avatar/<комната>/<peerId> (см. ниже).
const AVATAR_IDENTIFY_MAX = 10; // попыток identify на одно соединение
function broadcastAvatar(room, member) {
  const message = { type: 'peer-avatar', peerId: member.peerId, avatar: member.avatar || null };
  for (const peer of onlineMembers(room)) send(peer.socket, message);
}

async function handleIdentify(socket, message) {
  const context = socketMember(socket);
  if (!context || !accounts || typeof message.token !== 'string' || !message.token) return;
  socket.identifyCount = (socket.identifyCount || 0) + 1;
  if (socket.identifyCount > AVATAR_IDENTIFY_MAX) return;
  const { room, member } = context;
  let user;
  let profile;
  try {
    user = await accounts.verifyToken(message.token);
    if (!user.emailVerified) return;
    profile = await accounts.getProfile(user);
  } catch { return; }
  if (room.members.get(member.peerId) !== member) return; // пока проверяли, человек вышел
  member.uid = user.uid;
  // Бан по аккаунту: clientId человек меняет за секунду, а uid подтверждён токеном Firebase.
  if (isBanned(room, null, null, user.uid)) {
    send(socket, { type: 'kicked', message: 'The host removed you from this room.' });
    const targetSocket = member.socket;
    removeRoomMember(room, member.peerId, 'kick');
    targetSocket?.close(4003, 'Removed by host');
    return;
  }
  const avatar = profile.avatar || null;
  if (member.avatar === avatar && member.avatarSent) { send(socket, { type: 'peer-avatar', peerId: member.peerId, avatar }); return; } // то же фото: напоминаем только этому клиенту (например, после переподключения)
  member.avatar = avatar;
  member.avatarSent = true;
  broadcastAvatar(room, member);
}

// Фото сменили или убрали в аккаунте: обновляем во всех комнатах, где этот человек сейчас сидит.
function roomsAvatarChanged(uid, avatar) {
  for (const room of rooms.values()) {
    for (const member of room.members.values()) {
      if (member.uid !== uid) continue;
      member.avatar = avatar || null;
      member.avatarSent = true;
      broadcastAvatar(room, member);
    }
  }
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
  // Удаление = бан на время жизни комнаты. IP не баним, если с него сидит кто-то ещё из комнаты (общая сеть).
  const targetIp = targetSocket.remoteIp || '';
  const sharedIp = Boolean(targetIp) && Array.from(room.members.values()).some((other) => other !== target && other.socket?.remoteIp === targetIp);
  for (const [banId, ban] of room.bans) if (ban.clientId === target.clientId || (target.uid && ban.uid === target.uid)) room.bans.delete(banId);
  if (room.bans.size >= ROOM_BANS_MAX) room.bans.delete(room.bans.keys().next().value);
  const ban = { id: randomUUID(), clientId: target.clientId, uid: target.uid || null, ip: sharedIp ? '' : targetIp, name: target.name, at: Date.now() };
  room.bans.set(ban.id, ban);
  removeRoomMember(room, targetId, 'kick');
  targetSocket.close(4003, 'Removed by host');
  sendBansToHost(room);
  console.log(`[room] kick ${room.code} ${String(targetId).slice(0, 12)} by=${String(member.peerId).slice(0, 12)} ban`);
}

function handleUnban(socket, message) {
  const context = socketMember(socket);
  if (!context) return send(socket, { type: 'error', code: 'not-in-room', message: 'Join a room before changing the removed list.' });
  const { room, member } = context;
  if (room.hostId !== member.peerId) return send(socket, { type: 'error', code: 'not-host', message: 'Only the room host can allow removed participants back.' });
  const banId = typeof message.id === 'string' ? message.id : '';
  if (!room.bans.delete(banId)) return;
  console.log(`[room] unban ${room.code} by=${String(member.peerId).slice(0, 12)}`);
  sendBansToHost(room);
}

// Жалоба на участника: уходит хозяину комнаты, один человек жалуется на другого один раз. Решает хозяин.
function handleReport(socket, message) {
  const context = socketMember(socket);
  if (!context) return send(socket, { type: 'error', code: 'not-in-room', message: 'Join a room before reporting.' });
  const { room, member } = context;
  const now = Date.now();
  socket.reportTimes = (socket.reportTimes || []).filter((time) => now - time < REPORT_RATE_WINDOW_MS);
  if (socket.reportTimes.length >= REPORT_RATE_MAX) return send(socket, { type: 'error', code: 'rate-limit', message: 'Too many messages. Slow down.' });
  socket.reportTimes.push(now);
  const target = room.members.get(typeof message.target === 'string' ? message.target : '');
  if (!target || target === member || target.peerId === room.hostId || room.hostId === member.peerId) {
    return send(socket, { type: 'error', code: 'invalid-input', message: 'Choose another participant to report.' });
  }
  let reporters = room.reports.get(target.clientId);
  if (!reporters) { reporters = new Set(); room.reports.set(target.clientId, reporters); }
  if (reporters.has(member.clientId)) return send(socket, { type: 'error', code: 'already-reported', message: 'You already reported this person.' });
  reporters.add(member.clientId);
  send(socket, { type: 'report-ok', target: target.peerId });
  const host = room.members.get(room.hostId);
  if (isOnline(host)) send(host.socket, { type: 'report', target: target.peerId, name: target.name, count: reporters.size });
  console.log(`[room] report ${room.code} ${String(target.peerId).slice(0, 12)} by=${String(member.peerId).slice(0, 12)} total=${reporters.size}`);
}

// Состояние чата хранится в комнате по clientId, а не на участнике/сокете: выход и вход или реконнект его не сбрасывают.
const CHAT_STATE_MAX = 200;
function chatStateFor(room, clientId) {
  let state = room.chatState.get(clientId);
  if (!state) {
    if (room.chatState.size >= CHAT_STATE_MAX) room.chatState.delete(room.chatState.keys().next().value);
    state = { times: [], strikes: [], mutedUntil: 0, last: null, hostMuted: false };
    room.chatState.set(clientId, state);
  }
  return state;
}

function chatMutedError(socket, state, now) {
  const seconds = Math.max(1, Math.ceil((state.mutedUntil - now) / 1000));
  send(socket, { type: 'error', code: 'chat-muted', message: `You are muted in chat for ${seconds} seconds because of spam.`, params: { seconds } });
}

// Нарушение лимита чата: 3 за минуту = мьют чата на минуту.
function chatViolation(socket, member, state, now, code, message) {
  state.strikes = state.strikes.filter((time) => now - time < CHAT_STRIKE_WINDOW_MS);
  state.strikes.push(now);
  if (state.strikes.length >= CHAT_STRIKES_MAX) {
    state.strikes = [];
    state.mutedUntil = now + CHAT_MUTE_MS;
    console.log(`[chat] mute ${socket.roomCode} ${String(member.peerId).slice(0, 12)}`);
    return chatMutedError(socket, state, now);
  }
  send(socket, { type: 'error', code, message });
}

// Мьют чата хозяином: живёт в состоянии чата комнаты (по clientId), поэтому выход и вход его не снимают.
function chatHostMutedPeers(room) {
  const ids = [];
  for (const member of room.members.values()) if (room.chatState.get(member.clientId)?.hostMuted) ids.push(member.peerId);
  return ids;
}

function sendChatMutesToHost(room) {
  const host = room.members.get(room.hostId);
  if (isOnline(host)) send(host.socket, { type: 'chat-mutes', peers: chatHostMutedPeers(room) });
}

function handleChatMute(socket, message) {
  const context = socketMember(socket);
  if (!context) return send(socket, { type: 'error', code: 'not-in-room', message: 'Join a room before moderating.' });
  const { room, member } = context;
  if (room.hostId !== member.peerId) return send(socket, { type: 'error', code: 'not-host', message: 'Only the room host can turn off chat for someone.' });
  if (typeof message.muted !== 'boolean') return;
  const target = room.members.get(typeof message.target === 'string' ? message.target : '');
  if (!target || target === member) return send(socket, { type: 'error', code: 'invalid-input', message: 'Choose another participant.' });
  const state = chatStateFor(room, target.clientId);
  if (state.hostMuted === message.muted) return;
  state.hostMuted = message.muted;
  if (message.muted) { state.strikes = []; }
  if (isOnline(target)) send(target.socket, { type: 'chat-host-muted', muted: message.muted });
  console.log(`[chat] host-${message.muted ? 'mute' : 'unmute'} ${room.code} ${String(target.peerId).slice(0, 12)} by=${String(member.peerId).slice(0, 12)}`);
  sendChatMutesToHost(room);
}

const CHAT_REACTIONS = ['👍', '❤️', '😂', '😮', '😢', '🙏'];
const POLL_MAX_OPTIONS = 6;
const POLL_QUESTION_MAX = 200;
const POLL_OPTION_MAX = 80;

function trimChat(room) {
  if (room.chat.length <= CHAT_HISTORY_LIMIT) return;
  for (const removed of room.chat.splice(0, room.chat.length - CHAT_HISTORY_LIMIT)) if (removed.file) room.files.delete(removed.file.id);
}

function cleanChatText(value) {
  if (typeof value !== 'string') return '';
  return Array.from(value.replace(/[\u0000-\u0008\u000b-\u001f\u007f-\u009f]/g, '').trim()).slice(0, CHAT_MAX_LENGTH).join('').trim();
}

function broadcastChat(room, payload) {
  for (const peer of onlineMembers(room)) send(peer.socket, payload);
}

// Edit own message (text only).
function handleChatEdit(socket, message) {
  const context = socketMember(socket);
  if (!context) return send(socket, { type: 'error', code: 'not-in-room', message: 'Join a room before chatting.' });
  const { room, member } = context;
  const entry = typeof message.id === 'string' ? room.chat.find((item) => item.id === message.id) : null;
  const text = cleanChatText(message.text);
  if (!entry || entry.poll || entry.from !== member.peerId || !text) return;
  const now = Date.now();
  const state = chatStateFor(room, member.clientId);
  if (state.hostMuted) return send(socket, { type: 'error', code: 'chat-host-muted', message: 'The host turned off your chat.' });
  if (state.mutedUntil > now) return chatMutedError(socket, state, now);
  state.times = state.times.filter((time) => now - time < CHAT_RATE_WINDOW_MS);
  if (state.times.length >= CHAT_RATE_MAX) return chatViolation(socket, member, state, now, 'chat-rate', 'You are sending messages too fast. Wait a few seconds.');
  state.times.push(now);
  if (text === entry.text) return;
  entry.text = text;
  entry.edited = now;
  broadcastChat(room, { type: 'chat-update', message: entry });
}

// Delete own message; the host can delete anyone's.
function handleChatDelete(socket, message) {
  const context = socketMember(socket);
  if (!context) return;
  const { room, member } = context;
  const index = typeof message.id === 'string' ? room.chat.findIndex((item) => item.id === message.id) : -1;
  if (index < 0) return;
  if (room.chat[index].from !== member.peerId && room.hostId !== member.peerId) return;
  const [removed] = room.chat.splice(index, 1);
  if (removed.file) room.files.delete(removed.file.id);
  broadcastChat(room, { type: 'chat-delete', id: removed.id });
}

// Toggle a reaction (one of a fixed set) on a message.
function handleChatReact(socket, message) {
  const context = socketMember(socket);
  if (!context) return;
  const { room, member } = context;
  const entry = typeof message.id === 'string' ? room.chat.find((item) => item.id === message.id) : null;
  if (!entry || !CHAT_REACTIONS.includes(message.emoji)) return;
  const now = Date.now();
  const state = chatStateFor(room, member.clientId);
  state.reactTimes = (state.reactTimes || []).filter((time) => now - time < CHAT_RATE_WINDOW_MS);
  if (state.reactTimes.length >= 12) return;
  state.reactTimes.push(now);
  entry.reactions = entry.reactions || {};
  const people = entry.reactions[message.emoji] || [];
  const at = people.indexOf(member.peerId);
  if (at >= 0) people.splice(at, 1); else people.push(member.peerId);
  if (people.length) entry.reactions[message.emoji] = people; else delete entry.reactions[message.emoji];
  if (!Object.keys(entry.reactions).length) delete entry.reactions;
  broadcastChat(room, { type: 'chat-update', message: entry });
}

// A poll is a chat message with a question and 2-6 options; everyone in the room can vote.
function handleChatPoll(socket, message) {
  const context = socketMember(socket);
  if (!context) return send(socket, { type: 'error', code: 'not-in-room', message: 'Join a room before chatting.' });
  const { room, member } = context;
  const question = Array.from(cleanChatText(message.question)).slice(0, POLL_QUESTION_MAX).join('').trim();
  const rawOptions = Array.isArray(message.options) ? message.options.slice(0, POLL_MAX_OPTIONS) : [];
  const options = rawOptions.map((option) => Array.from(cleanChatText(option)).slice(0, POLL_OPTION_MAX).join('').trim()).filter(Boolean);
  if (!question || options.length < 2) return send(socket, { type: 'error', code: 'invalid-input', message: 'A poll needs a question and at least two options.' });
  const now = Date.now();
  const state = chatStateFor(room, member.clientId);
  if (state.hostMuted) return send(socket, { type: 'error', code: 'chat-host-muted', message: 'The host turned off your chat.' });
  if (state.mutedUntil > now) return chatMutedError(socket, state, now);
  state.times = state.times.filter((time) => now - time < CHAT_RATE_WINDOW_MS);
  if (state.times.length >= CHAT_RATE_MAX) return chatViolation(socket, member, state, now, 'chat-rate', 'You are sending messages too fast. Wait a few seconds.');
  state.times.push(now);
  const entry = { id: randomUUID(), from: member.peerId, name: member.name, text: question, at: now, poll: { multi: message.multi === true, options: options.map((text) => ({ text, votes: [] })) } };
  room.chat.push(entry);
  trimChat(room);
  broadcastChat(room, { type: 'chat', message: entry });
}

function handleChatVote(socket, message) {
  const context = socketMember(socket);
  if (!context) return;
  const { room, member } = context;
  const entry = typeof message.id === 'string' ? room.chat.find((item) => item.id === message.id) : null;
  if (!entry?.poll || !Number.isInteger(message.option) || message.option < 0 || message.option >= entry.poll.options.length) return;
  const now = Date.now();
  const state = chatStateFor(room, member.clientId);
  state.reactTimes = (state.reactTimes || []).filter((time) => now - time < CHAT_RATE_WINDOW_MS);
  if (state.reactTimes.length >= 12) return;
  state.reactTimes.push(now);
  const chosen = entry.poll.options[message.option];
  const had = chosen.votes.includes(member.peerId);
  if (!entry.poll.multi) for (const option of entry.poll.options) option.votes = option.votes.filter((id) => id !== member.peerId);
  if (had) chosen.votes = chosen.votes.filter((id) => id !== member.peerId);
  else if (!chosen.votes.includes(member.peerId)) chosen.votes.push(member.peerId);
  broadcastChat(room, { type: 'chat-update', message: entry });
}

// Stage 9: room chat. Text only, kept in memory (last messages) while the room is alive.
function handleChat(socket, message) {
  const context = socketMember(socket);
  if (!context) return send(socket, { type: 'error', code: 'not-in-room', message: 'Join a room before chatting.' });
  const { room, member } = context;
  if (typeof message.text !== 'string') return send(socket, { type: 'error', code: 'invalid-input', message: 'Message must be text.' });
  const text = cleanChatText(message.text);
  // An attachment was uploaded over HTTP first; here it is tied to a message (only by the person who uploaded it).
  const file = typeof message.file === 'string' ? room.files.get(message.file) : null;
  if (typeof message.file === 'string' && (!file || file.owner !== member.peerId || file.attached)) return send(socket, { type: 'error', code: 'invalid-input', message: 'The file is not available.' });
  if (!text && !file) return;
  const now = Date.now();
  const state = chatStateFor(room, member.clientId);
  if (state.hostMuted) return send(socket, { type: 'error', code: 'chat-host-muted', message: 'The host turned off your chat.' });
  if (state.mutedUntil > now) return chatMutedError(socket, state, now);
  state.times = state.times.filter((time) => now - time < CHAT_RATE_WINDOW_MS);
  if (state.times.length >= CHAT_RATE_MAX) return chatViolation(socket, member, state, now, 'chat-rate', 'You are sending messages too fast. Wait a few seconds.');
  if (!file && state.last && state.last.text === text && now - state.last.at < CHAT_DUPLICATE_WINDOW_MS) return chatViolation(socket, member, state, now, 'chat-duplicate', 'Do not repeat the same message.');
  state.times.push(now);
  state.last = { text, at: now };
  const entry = { id: randomUUID(), from: member.peerId, name: member.name, text, at: now };
  if (file) { file.attached = true; entry.file = { id: file.id, name: file.name, kind: file.kind, size: file.size }; }
  // Reply: keep a short snapshot of the original so the quote survives if it is deleted later.
  const original = typeof message.replyTo === 'string' ? room.chat.find((item) => item.id === message.replyTo) : null;
  if (original) entry.replyTo = { id: original.id, name: original.name, text: Array.from(original.text || (original.file ? `📎 ${original.file.name}` : '')).slice(0, 80).join('') };
  room.chat.push(entry);
  trimChat(room);
  const out = { type: 'chat', message: entry };
  for (const peer of onlineMembers(room)) send(peer.socket, out);
}

// A client asks who is in the room now (a safety net: a card that was missed gets added).
function handlePeersSync(socket) {
  const context = socketMember(socket);
  if (!context) return;
  const { room, member } = context;
  const peers = onlineMembers(room).filter((peer) => peer.peerId !== member.peerId)
    .map((peer) => ({ id: peer.peerId, peerId: peer.peerId, name: peer.name, muted: peer.muted === true, hand: peer.handRaised === true, ...(peer.avatar ? { avatar: peer.avatar } : {}) }));
  send(socket, { type: 'peers', peers });
}

function handleMusicAdd(socket, message) {
  const context = socketMember(socket);
  if (!context) return musicError(socket, 'not-in-room', 'Join a room before using music.');
  const { room, member } = context;
  const music = room.music;
  // kind 'pc' is live sound captured on the owner's computer (no file, no duration, no seeking).
  const kind = message.kind === 'pc' ? 'pc' : 'file';
  const trackId = kind === 'pc' ? 'pc-audio' : (typeof message.trackId === 'string' ? message.trackId.trim() : '');
  if (!trackId || trackId.length > 80) return musicError(socket, 'invalid-input', 'Unknown track.');
  if (music.queue.length >= MUSIC_MAX_QUEUE) return musicError(socket, 'queue-full', `The queue is full (maximum ${MUSIC_MAX_QUEUE} tracks).`, { max: MUSIC_MAX_QUEUE });
  if (music.queue.filter((entry) => entry.ownerKey === member.clientId).length >= MUSIC_MAX_PER_MEMBER) return musicError(socket, 'queue-member-limit', `You can add up to ${MUSIC_MAX_PER_MEMBER} tracks to the queue.`, { max: MUSIC_MAX_PER_MEMBER });
  if (kind === 'pc' && music.queue.some((entry) => entry.kind === 'pc' && entry.ownerKey === member.clientId)) return musicError(socket, 'invalid-input', 'Your computer sound is already in the queue.');
  const item = {
    id: randomUUID(),
    ownerKey: member.clientId,
    ownerName: member.name,
    trackId,
    kind,
    title: cleanMusicText(message.title, 120) || (kind === 'pc' ? 'Computer sound' : 'Track'),
    duration: kind === 'pc' ? 0 : clampNumber(message.duration, 0, MUSIC_MAX_SECONDS),
    failed: false
  };
  music.queue.push(item);
  if (message.playNow === true && canControlMusic(room, member)) musicStartItem(room, item, true);
  console.log(`[music] add ${room.code} ${String(member.peerId).slice(0, 12)}`);
  broadcastMusic(room);
}

function handleMusicCmd(socket, message) {
  const context = socketMember(socket);
  if (!context) return musicError(socket, 'not-in-room', 'Join a room before using music.');
  const { room, member } = context;
  const music = room.music;
  const action = typeof message.action === 'string' ? message.action : '';
  const item = typeof message.itemId === 'string' ? music.queue.find((candidate) => candidate.id === message.itemId) : null;
  const controller = canControlMusic(room, member);

  if (action === 'remove') {
    if (!item) return;
    if (item.ownerKey !== member.clientId && !controller) return musicError(socket, 'music-not-allowed', 'Only the host can control the music in this room.');
    musicRemoveItem(room, item);
    return broadcastMusic(room);
  }
  if (!controller) return musicError(socket, 'music-not-allowed', 'Only the host can control the music in this room.');

  const currentIndex = music.queue.findIndex((candidate) => candidate.id === music.currentId);
  const current = currentIndex >= 0 ? music.queue[currentIndex] : null;
  const player = musicPlayer(room);

  if (action === 'play') {
    if (!item) return;
    if (!musicItemAvailable(room, item)) return musicError(socket, 'music-unavailable', 'This track is not available right now because its owner is away.');
    musicStartItem(room, item, true);
  } else if (action === 'pause') {
    if (!current || !music.playing) return;
    music.position = musicPosition(room);
    music.playing = false;
    music.updatedAt = Date.now();
    if (isOnline(player)) send(player.socket, { type: 'music-control', op: 'pause' });
  } else if (action === 'resume') {
    if (!current) {
      const first = musicFindNext(room, -1);
      if (!first) return musicError(socket, 'music-unavailable', 'This track is not available right now because its owner is away.');
      musicStartItem(room, first, true);
    } else {
      if (!musicItemAvailable(room, current)) return musicError(socket, 'music-unavailable', 'This track is not available right now because its owner is away.');
      music.position = musicPosition(room);
      music.playing = true;
      music.updatedAt = Date.now();
      send(player.socket, { type: 'music-control', op: 'resume' });
    }
  } else if (action === 'next') {
    const next = musicFindNext(room, currentIndex);
    if (!next) return musicError(socket, 'music-last', 'This is the last track in the queue.');
    musicStartItem(room, next, true);
  } else if (action === 'prev') {
    if (current && musicPosition(room) > 3) {
      music.position = 0;
      music.updatedAt = Date.now();
      if (isOnline(player)) send(player.socket, { type: 'music-control', op: 'seek', position: 0 });
    } else {
      const previous = current ? musicFindPrevious(room, currentIndex) : null;
      if (previous) musicStartItem(room, previous, music.playing);
      else if (current && isOnline(player)) {
        music.position = 0;
        music.updatedAt = Date.now();
        send(player.socket, { type: 'music-control', op: 'seek', position: 0 });
      }
    }
  } else if (action === 'seek') {
    if (!current || !isOnline(player) || current.kind === 'pc') return;
    const position = clampNumber(message.position, 0, music.duration > 0 ? music.duration : MUSIC_MAX_SECONDS);
    music.position = position;
    music.updatedAt = Date.now();
    send(player.socket, { type: 'music-control', op: 'seek', position });
  } else if (action === 'clear') {
    musicStopCurrent(room);
    music.queue = [];
  } else if (action === 'move') {
    if (!item || (message.delta !== -1 && message.delta !== 1)) return;
    const from = music.queue.indexOf(item);
    const to = from + message.delta;
    if (to < 0 || to >= music.queue.length) return;
    [music.queue[from], music.queue[to]] = [music.queue[to], music.queue[from]];
  } else {
    return musicError(socket, 'invalid-input', 'Unknown music action.');
  }
  console.log(`[music] ${action} ${room.code} ${String(member.peerId).slice(0, 12)}`);
  broadcastMusic(room);
}

function handleMusicControlMode(socket, message) {
  const context = socketMember(socket);
  if (!context) return musicError(socket, 'not-in-room', 'Join a room before using music.');
  const { room, member } = context;
  if (room.hostId !== member.peerId) return musicError(socket, 'not-host', 'Only the room host can change settings.');
  if (message.mode !== 'host' && message.mode !== 'all') return musicError(socket, 'invalid-input', 'Unknown music setting.');
  room.music.controlMode = message.mode;
  console.log(`[music] control ${room.code} ${message.mode}`);
  broadcastMusic(room);
}

// The owner's device reports what it is really doing; the server mirrors it to everyone else.
function handleMusicState(socket, message) {
  const context = socketMember(socket);
  if (!context) return;
  const { room, member } = context;
  const music = room.music;
  if (musicPlayer(room) !== member || message.itemId !== music.currentId) return;
  const playing = message.playing === true;
  const now = Date.now();
  if (playing === music.playing && socket.lastMusicStateAt && now - socket.lastMusicStateAt < MUSIC_STATE_MIN_INTERVAL_MS) return;
  socket.lastMusicStateAt = now;
  music.playing = playing;
  music.position = clampNumber(message.position, 0, MUSIC_MAX_SECONDS);
  const duration = clampNumber(message.duration, 0, MUSIC_MAX_SECONDS);
  if (duration > 0) music.duration = duration;
  music.updatedAt = now;
  const relay = { type: 'music-state', state: { itemId: music.currentId, playing: music.playing, position: music.position, duration: music.duration } };
  for (const peer of onlineMembers(room)) if (peer.peerId !== member.peerId) send(peer.socket, relay);
}

// 'ended' and 'error' both come from the owner's device for the current track.
function handleMusicEnded(socket, message, failed) {
  const context = socketMember(socket);
  if (!context) return;
  const { room, member } = context;
  const music = room.music;
  const item = musicCurrentItem(room);
  if (!item || musicPlayer(room) !== member || message.itemId !== item.id) return;
  if (failed) {
    item.failed = true;
    const notice = { type: 'music-notice', code: 'track-failed', params: { title: item.title } };
    for (const peer of onlineMembers(room)) send(peer.socket, notice);
  }
  if (failed && !music.playing) {
    music.updatedAt = Date.now();
  } else {
    musicAdvanceAfterEnd(room);
  }
  broadcastMusic(room);
}

// Screen sharing. A person starts or stops sharing; the picture itself goes peer to peer.
function screenRateLimited(socket) {
  const now = Date.now();
  socket.screenTimes = (socket.screenTimes || []).filter((time) => now - time < SCREEN_RATE_WINDOW_MS);
  if (socket.screenTimes.length >= SCREEN_RATE_MAX) return true;
  socket.screenTimes.push(now);
  return false;
}

function handleScreenStart(socket, message) {
  const context = socketMember(socket);
  if (!context) return send(socket, { type: 'error', code: 'not-in-room', message: 'Join a room before sharing your screen.' });
  const { room, member } = context;
  if (screenRateLimited(socket)) return send(socket, { type: 'error', code: 'rate-limit', message: 'Too many messages. Slow down.' });
  const audio = message.audio === true;
  if (!member.screen) {
    const active = Array.from(room.members.values()).filter((candidate) => candidate.screen).length;
    if (active >= MAX_SCREEN_SHARES) {
      send(socket, { type: 'screens', screens: publicScreens(room), max: MAX_SCREEN_SHARES });
      return send(socket, { type: 'error', code: 'screen-limit', message: `Only ${MAX_SCREEN_SHARES} people can share their screen at the same time.`, params: { max: MAX_SCREEN_SHARES } });
    }
    member.screen = { audio, startedAt: Date.now() };
  } else {
    // Already sharing: this only updates the sound flag (the person switched to another window).
    if (member.screen.audio === audio) return;
    member.screen.audio = audio;
  }
  console.log(`[screen] start ${room.code} ${String(member.peerId).slice(0, 12)} audio=${audio}`);
  broadcastScreens(room);
}

function handleScreenStop(socket) {
  const context = socketMember(socket);
  if (!context) return;
  const { room, member } = context;
  if (!member.screen) return;
  member.screen = null;
  console.log(`[screen] stop ${room.code} ${String(member.peerId).slice(0, 12)}`);
  broadcastScreens(room);
}

// Хозяин останавливает чужую демонстрацию экрана (человек остаётся в комнате).
function handleScreenKick(socket, message) {
  const context = socketMember(socket);
  if (!context) return send(socket, { type: 'error', code: 'not-in-room', message: 'Join a room before moderating.' });
  const { room, member } = context;
  if (room.hostId !== member.peerId) return send(socket, { type: 'error', code: 'not-host', message: 'Only the room host can stop a shared screen.' });
  if (screenRateLimited(socket)) return send(socket, { type: 'error', code: 'rate-limit', message: 'Too many messages. Slow down.' });
  const target = room.members.get(typeof message.target === 'string' ? message.target : '');
  if (!target || target === member || !target.screen) return;
  target.screen = null;
  if (isOnline(target)) send(target.socket, { type: 'screen-stopped-by-host' });
  console.log(`[screen] host-stop ${room.code} ${String(target.peerId).slice(0, 12)} by=${String(member.peerId).slice(0, 12)}`);
  broadcastScreens(room);
}

// A viewer asks the sharer to stop (or resume) sending the picture to them; the sharer's browser does the rest.
function handleScreenWatch(socket, message) {
  const context = socketMember(socket);
  if (!context) return;
  const { room, member } = context;
  if (typeof message.target !== 'string' || typeof message.watching !== 'boolean') return;
  if (screenRateLimited(socket)) return;
  const target = room.members.get(message.target);
  if (!target?.socket || !target.screen || target === member) return;
  send(target.socket, { type: 'screen-watch', from: member.peerId, watching: message.watching });
}

// Камера. Человек включает или выключает свою камеру; само видео идёт напрямую между участниками.
function cameraRateLimited(socket) {
  const now = Date.now();
  socket.cameraTimes = (socket.cameraTimes || []).filter((time) => now - time < CAMERA_RATE_WINDOW_MS);
  if (socket.cameraTimes.length >= CAMERA_RATE_MAX) return true;
  socket.cameraTimes.push(now);
  return false;
}

function handleCameraStart(socket) {
  const context = socketMember(socket);
  if (!context) return send(socket, { type: 'error', code: 'not-in-room', message: 'Join a room before turning on your camera.' });
  const { room, member } = context;
  if (cameraRateLimited(socket)) return send(socket, { type: 'error', code: 'rate-limit', message: 'Too many messages. Slow down.' });
  if (member.camera) return; // уже включена: повтор ничего не меняет
  const active = Array.from(room.members.values()).filter((candidate) => candidate.camera).length;
  if (active >= MAX_CAMERAS) {
    send(socket, { type: 'cameras', cameras: publicCameras(room), max: MAX_CAMERAS });
    return send(socket, { type: 'error', code: 'camera-limit', message: `Only ${MAX_CAMERAS} cameras can be on at the same time.`, params: { max: MAX_CAMERAS } });
  }
  member.camera = { startedAt: Date.now() };
  console.log(`[camera] start ${room.code} ${String(member.peerId).slice(0, 12)}`);
  broadcastCameras(room);
}

function handleCameraStop(socket) {
  const context = socketMember(socket);
  if (!context) return;
  const { room, member } = context;
  if (!member.camera) return;
  member.camera = null;
  console.log(`[camera] stop ${room.code} ${String(member.peerId).slice(0, 12)}`);
  broadcastCameras(room);
}

// Хозяин выключает чужую камеру (человек остаётся в комнате).
function handleCameraKick(socket, message) {
  const context = socketMember(socket);
  if (!context) return send(socket, { type: 'error', code: 'not-in-room', message: 'Join a room before moderating.' });
  const { room, member } = context;
  if (room.hostId !== member.peerId) return send(socket, { type: 'error', code: 'not-host', message: 'Only the room host can turn off a camera.' });
  if (cameraRateLimited(socket)) return send(socket, { type: 'error', code: 'rate-limit', message: 'Too many messages. Slow down.' });
  const target = room.members.get(typeof message.target === 'string' ? message.target : '');
  if (!target || target === member || !target.camera) return;
  target.camera = null;
  if (isOnline(target)) send(target.socket, { type: 'camera-stopped-by-host' });
  console.log(`[camera] host-stop ${room.code} ${String(target.peerId).slice(0, 12)} by=${String(member.peerId).slice(0, 12)}`);
  broadcastCameras(room);
}

// Зритель просит владельца камеры не слать ему картинку (или снова слать); остальное делает браузер владельца.
function handleCameraWatch(socket, message) {
  const context = socketMember(socket);
  if (!context) return;
  const { room, member } = context;
  if (typeof message.target !== 'string' || typeof message.watching !== 'boolean') return;
  if (cameraRateLimited(socket)) return;
  const target = room.members.get(message.target);
  if (!target?.socket || !target.camera || target === member) return;
  send(target.socket, { type: 'camera-watch', from: member.peerId, watching: message.watching });
}

// Ошибка в обработчике одного сообщения не должна ронять сервер и все чужие звонки: логируем и отвечаем этому клиенту.
function reportHandlerError(socket, error) {
  console.log(`[ws] handler error ${String(error?.message || error).replace(/[\r\n]/g, ' ').slice(0, 160)}`);
  send(socket, { type: 'error', code: 'server-error', message: 'Something went wrong. Please try again.' });
}
function guard(socket, result) {
  Promise.resolve(result).catch((error) => reportHandlerError(socket, error));
}

// Обёртки для действий с паролем: асинхронный хеш, на время которого сокет не принимает второе такое же действие.
async function withPasswordWork(socket, flag, run, finish) {
  if (socket[flag]) return;
  const first = run(null);
  if (!first) return;
  socket[flag] = true;
  try {
    const result = await finish(first);
    if (socket.readyState !== WebSocket.OPEN) return;
    run(result);
  } finally { socket[flag] = false; }
}
function startCreateRoom(socket, message) {
  return withPasswordWork(socket, 'createPending', (hash) => handleCreateRoom(socket, message, hash), (first) => makePasswordHash(first.hash));
}
function startJoinRoom(socket, message) {
  return withPasswordWork(socket, 'joinPending', (ok) => handleJoinRoom(socket, message, ok), async (first) => ({ stored: first.verify.stored, ok: await verifyPassword(first.verify.password, first.verify.stored) }));
}
function startRoomSettings(socket, message) {
  return withPasswordWork(socket, 'settingsPending', (hash) => handleRoomSettings(socket, message, hash), (first) => makePasswordHash(first.hash));
}

wss.on('connection', (socket) => {
  socket.peerId = randomUUID();
  socket.roomCode = null;
  socket.clientId = null;
  socket.isAlive = true;
  socket.failedPasswordAttempts = 0;
  socket.passwordBlockedUntil = 0;
  socket.on('pong', () => { socket.isAlive = true; });

  socket.rateBucket = createRateBucket({ burst: WS_RATE_BURST, perSecond: WS_RATE_PER_SEC, maxDrops: WS_RATE_MAX_DROPS });
  socket.on('message', (raw) => {
    try { processMessage(raw); } catch (error) { reportHandlerError(socket, error); }
  });
  const processMessage = (raw) => {
    const verdict = socket.rateBucket.take();
    if (verdict === 'close') {
      console.log(`[ws] closing flooding socket ${String(socket.peerId || '').slice(0, 12)}`);
      return socket.close(1008, 'Too many messages');
    }
    if (verdict === 'drop') {
      if (socket.rateBucket.shouldWarn()) send(socket, { type: 'error', code: 'rate-limit', message: 'Too many messages. Slow down.' });
      return;
    }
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
    if (message.type === 'create-room') return guard(socket, startCreateRoom(socket, message));
    if (message.type === 'join') return guard(socket, startJoinRoom(socket, message));
    if (message.type === 'update-room-settings') return guard(socket, startRoomSettings(socket, message));
    if (message.type === 'kick') return handleKick(socket, message);
    if (message.type === 'unban') return handleUnban(socket, message);
    if (message.type === 'report') return handleReport(socket, message);
    if (message.type === 'mute') return handleMute(socket, message);
    if (message.type === 'hand') return handleHand(socket, message);
    if (message.type === 'reaction') return handleReaction(socket, message);
    if (message.type === 'identify') return guard(socket, handleIdentify(socket, message));
    if (message.type === 'peers') return handlePeersSync(socket);
    if (message.type === 'chat') return handleChat(socket, message);
    if (message.type === 'chat-mute') return handleChatMute(socket, message);
    if (message.type === 'chat-edit') return handleChatEdit(socket, message);
    if (message.type === 'chat-delete') return handleChatDelete(socket, message);
    if (message.type === 'chat-react') return handleChatReact(socket, message);
    if (message.type === 'board-sync') return handleBoardSync(socket);
    if (message.type === 'board-stroke') return handleBoardStroke(socket, message);
    if (message.type === 'board-undo') return handleBoardUndo(socket, message);
    if (message.type === 'board-clear') return handleBoardClear(socket, message);
    if (message.type === 'board-slide-add') return handleBoardSlideAdd(socket);
    if (message.type === 'board-slide-remove') return handleBoardSlideRemove(socket, message);
    if (message.type === 'board-object-add') return handleBoardObjectAdd(socket, message);
    if (message.type === 'board-object-update') return handleBoardObjectUpdate(socket, message);
    if (message.type === 'board-object-remove') return handleBoardObjectRemove(socket, message);
    if (message.type === 'board-present') return handleBoardPresent(socket, message);
    if (message.type === 'chat-poll') return handleChatPoll(socket, message);
    if (message.type === 'chat-vote') return handleChatVote(socket, message);
    if (message.type === 'music-add') return handleMusicAdd(socket, message);
    if (message.type === 'music-cmd') return handleMusicCmd(socket, message);
    if (message.type === 'music-control-mode') return handleMusicControlMode(socket, message);
    if (message.type === 'music-state') return handleMusicState(socket, message);
    if (message.type === 'music-ended') return handleMusicEnded(socket, message, false);
    if (message.type === 'music-error') return handleMusicEnded(socket, message, true);
    if (message.type === 'screen-start') return handleScreenStart(socket, message);
    if (message.type === 'screen-stop') return handleScreenStop(socket);
    if (message.type === 'screen-watch') return handleScreenWatch(socket, message);
    if (message.type === 'screen-kick') return handleScreenKick(socket, message);
    if (message.type === 'camera-start') return handleCameraStart(socket);
    if (message.type === 'camera-stop') return handleCameraStop(socket);
    if (message.type === 'camera-watch') return handleCameraWatch(socket, message);
    if (message.type === 'camera-kick') return handleCameraKick(socket, message);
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
  };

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

// Комнаты: интервал 25 с (звонок не должен рваться из-за кратковременной тишины сети).
// Аккаунт и друзья: интервал короче, чтобы статус «офлайн» у друзей появлялся быстро даже при внезапном обрыве
// (мёртвый сокет снимается за 1–2 интервала, то есть за ~8–16 с вместо ~25–50 с).
const ACCOUNT_HEARTBEAT_MS = 8000;
const accountHeartbeatTimer = setInterval(() => {
  for (const socket of accountWss.clients) {
    if (socket.isAlive === false) { socket.terminate(); continue; }
    socket.isAlive = false;
    if (socket.readyState === WebSocket.OPEN) socket.ping();
  }
}, ACCOUNT_HEARTBEAT_MS);
accountHeartbeatTimer.unref?.();
wss.on('close', () => clearInterval(accountHeartbeatTimer));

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

// Последняя линия обороны: неожиданная ошибка пишется в лог, а сервер продолжает работу (все комнаты хранятся в памяти).
process.on('uncaughtException', (error) => console.error(`[fatal] uncaughtException ${String(error?.stack || error).slice(0, 600)}`));
process.on('unhandledRejection', (reason) => console.error(`[fatal] unhandledRejection ${String(reason?.stack || reason).slice(0, 600)}`));

// Render при деплое шлёт SIGTERM: просим клиентов переподключиться (код 1012) и выходим, а не обрываем звонки молча.
let shuttingDown = false;
function shutdown(signal) {
  if (shuttingDown) return;
  shuttingDown = true;
  console.log(`[server] ${signal}: closing`);
  for (const wsServer of [wss, accountWss]) for (const client of wsServer.clients) { try { client.close(1012, 'Server restarting'); } catch { /* уже закрыт */ } }
  server.close();
  setTimeout(() => process.exit(0), 1500).unref?.();
}
process.on('SIGTERM', () => shutdown('SIGTERM'));
process.on('SIGINT', () => shutdown('SIGINT'));
