'use strict';

// Друзья (этап A2). Состояние дружбы хранится в Firestore (коллекция friendships, документ на пару людей),
// клиент в базу не ходит: он держит постоянный WebSocket /ws/account, а сервер проверяет Firebase-токен,
// выполняет действия, ведёт онлайн-статус и сразу присылает обновлённые списки обоим участникам.

const { createLimiter } = require('./accounts');

const MAX_FRIENDSHIPS = 200;
const NICK_CACHE_MS = 60000;
const MAX_INCOMING_PENDING = 50; // сколько неотвеченных заявок может висеть у одного человека
const DECLINE_COOLDOWN_MS = 7 * 24 * 60 * 60 * 1000; // после отказа повторная заявка тому же человеку молча не доходит неделю
const INVITE_TTL_MS = 10 * 60 * 1000; // приглашение живёт 10 минут
const INVITE_COOLDOWN_MS = 20000; // одному и тому же другу не чаще раза в 20 секунд
const INVITE_MAX_PER_MINUTE = 10; // всего приглашений в минуту от одного человека
const INVITE_MAX_PENDING = 5; // сколько неотвеченных приглашений может висеть у одного человека
const INVITE_SWEEP_MS = 15000;

class HubError extends Error {
  constructor(code) { super(code); this.code = code; }
}

const pairId = (a, b) => [a, b].sort().join('_');

// rooms: { member(code, clientId) -> { code, name, hasPassword, locked, full } | null, exists(code) -> bool }.
// member() возвращает данные, только если у clientId сейчас есть живое соединение в этой комнате:
// clientId известен лишь самой вкладке и другим участникам не рассылается, так что это и есть доказательство, что человек в комнате.
// push (необязательно): { has(uid), notify(uid, kind, { nick, from }), register, unregister } из push.js; без него всё работает как раньше.
function createFriendHub({ db, accounts, rooms = null, push = null, now = Date.now }) {
  const sockets = new Map(); // uid -> Set<socket>
  const idsCache = new Map(); // uid -> Set<uid друзей>, нужен для рассылки онлайн-статуса
  const profileCache = new Map(); // uid -> { nick, avatar, at }
  const invites = new Map(); // id -> приглашение
  const lastInvite = new Map(); // 'от>кому' -> время последнего приглашения
  const inviteAllow = createLimiter(INVITE_MAX_PER_MINUTE, 60000, now);
  let inviteSeq = 0;

  function send(socket, message) {
    try { if (socket.readyState === undefined || socket.readyState === 1) socket.send(JSON.stringify(message)); } catch { /* сокет закрылся */ }
  }
  const isOnline = (uid) => (sockets.get(uid)?.size || 0) > 0;
  function sendUid(uid, message) { for (const socket of sockets.get(uid) || []) send(socket, message); }
  // «Активен»: есть сокет, у которого приложение на экране (клиент сообщает об этом сообщением visibility).
  // Свёрнутое приложение сокет не закрывает, но приглашение не увидит, поэтому ему нужен push.
  const isActive = (uid) => [...(sockets.get(uid) || [])].some((socket) => socket.appVisible !== false);
  function pushTo(uid, kind, from) {
    if (!push || isActive(uid)) return;
    profileOf(from)
      .then(({ nick }) => (nick ? push.notify(uid, kind, { nick, from }) : null))
      .catch((error) => console.log(`[push] ${kind} failed ${String(error.message).replace(/[\r\n]/g, ' ').slice(0, 100)}`));
  }

  // avatar — номер версии фото (время загрузки) или null; сами байты по сокету не ходят, клиент берёт их по /api/account/avatar/:uid?v=...
  async function profileOf(uid) {
    const cached = profileCache.get(uid);
    if (cached && now() - cached.at < NICK_CACHE_MS) return cached;
    const snap = await db.collection('users').doc(uid).get();
    const data = snap.exists ? snap.data() : null;
    const entry = { nick: data?.nick || null, avatar: data?.avatar ? (Number(data.avatarAt) || 1) : null, at: now() };
    profileCache.set(uid, entry);
    return entry;
  }
  const nickOf = async (uid) => (await profileOf(uid)).nick;

  // Вызывается сервером, когда человек сменил или убрал фото: друзьям онлайн сразу приходит новая версия.
  function avatarChanged(uid, avatar) {
    const cached = profileCache.get(uid);
    if (cached) profileCache.set(uid, { ...cached, avatar: avatar || null, at: now() });
    for (const friendId of idsCache.get(uid) || []) sendUid(friendId, { type: 'avatar', uid, avatar: avatar || null });
  }

  async function loadState(uid) {
    const snap = await db.collection('friendships').where('users', 'array-contains', uid).get();
    const entries = await Promise.all(snap.docs.map(async (doc) => {
      const row = doc.data();
      const other = row.users.find((id) => id !== uid);
      const profile = await profileOf(other);
      return { row, other, nick: profile.nick, avatar: profile.avatar };
    }));
    const friends = [];
    const incoming = [];
    const outgoing = [];
    const ids = new Set();
    for (const { row, other, nick, avatar } of entries) {
      if (!nick) continue;
      if (row.status === 'declined') continue;
      if (row.status === 'accepted') { friends.push({ uid: other, nick, avatar, online: isOnline(other) }); ids.add(other); }
      else if (row.from === uid) outgoing.push({ uid: other, nick, avatar });
      else incoming.push({ uid: other, nick, avatar });
    }
    idsCache.set(uid, ids);
    friends.sort((a, b) => Number(b.online) - Number(a.online) || a.nick.localeCompare(b.nick));
    return { friends, incoming, outgoing };
  }

  async function pushState(uid) {
    if (!isOnline(uid)) return;
    try { sendUid(uid, { type: 'friends', ...(await loadState(uid)) }); } catch (error) { console.log(`[friends] push failed ${String(error.message).slice(0, 100)}`); }
  }

  function broadcastPresence(uid, online) {
    for (const friendId of idsCache.get(uid) || []) sendUid(friendId, { type: 'presence', uid, online });
  }

  // ---------- действия ----------
  async function search(uid, rawQuery) {
    const query = String(rawQuery ?? '').trim().slice(0, 254);
    if (query.length < 3) throw new HubError('query-short');
    // Только по нику: поиск по почте позволял проверять, зарегистрирован ли адрес, поэтому убран.
    if (query.includes('@')) return [];
    const snap = await db.collection('nicks').doc(query.normalize('NFC').toLowerCase()).get();
    const targetUid = snap.exists ? snap.data().uid : null;
    if (!targetUid || targetUid === uid) return [];
    const { nick, avatar } = await profileOf(targetUid);
    if (!nick) return [];
    const pair = await db.collection('friendships').doc(pairId(uid, targetUid)).get();
    let relation = 'none';
    if (pair.exists) {
      const row = pair.data();
      relation = row.status === 'declined' ? (row.from === uid ? 'pending-out' : 'none') : row.status === 'accepted' ? 'friend' : row.from === uid ? 'pending-out' : 'pending-in';
    }
    return [{ uid: targetUid, nick, avatar, relation }];
  }

  async function request(uid, target) {
    if (typeof target !== 'string' || !target) throw new HubError('invalid');
    if (target === uid) throw new HubError('self');
    if (!(await nickOf(target))) throw new HubError('user-not-found');
    const mine = await db.collection('friendships').where('users', 'array-contains', uid).get();
    if (mine.docs.filter((doc) => doc.data().status !== 'declined').length >= MAX_FRIENDSHIPS) throw new HubError('friends-limit');
    let result = 'sent';
    let silent = false;
    await db.runTransaction(async (tx) => {
      result = 'sent';
      silent = false;
      const ref = db.collection('friendships').doc(pairId(uid, target));
      const snap = await tx.get(ref);
      const row = snap.exists ? snap.data() : null;
      // Отказ запоминаем (status declined), чтобы отклонённый не мог слать заявки снова и снова; тому, кто отказал, писать можно всегда.
      const coolingDown = row?.status === 'declined' && row.from === uid && now() - (row.declinedAt || 0) < DECLINE_COOLDOWN_MS;
      if (coolingDown) { silent = true; return; }
      if (!row || row.status === 'declined') {
        const incoming = await db.collection('friendships').where('users', 'array-contains', target).get();
        if (incoming.docs.filter((doc) => doc.data().status === 'pending' && doc.data().from !== target).length >= MAX_INCOMING_PENDING) { result = 'exists'; silent = true; return; }
        tx.set(ref, { users: [uid, target].sort(), status: 'pending', from: uid, createdAt: now() });
      } else {
        if (row.status === 'pending' && row.from === target) { tx.set(ref, { status: 'accepted', acceptedAt: now() }, { merge: true }); result = 'accepted'; }
        else result = row.status === 'accepted' ? 'friend' : 'exists';
      }
    });
    await Promise.all([pushState(uid), pushState(target)]);
    if (silent) return result;
    if (result === 'sent') pushTo(target, 'friend-request', uid);
    else if (result === 'accepted') pushTo(target, 'friend-accepted', uid);
    return result;
  }

  // Меняет существующую связь, если она в нужном состоянии (иначе not-found).
  async function change(uid, other, check, apply) {
    if (typeof other !== 'string' || !other || other === uid) throw new HubError('invalid');
    await db.runTransaction(async (tx) => {
      const ref = db.collection('friendships').doc(pairId(uid, other));
      const snap = await tx.get(ref);
      if (!snap.exists || !check(snap.data())) throw new HubError('not-found');
      apply(tx, ref);
    });
    await Promise.all([pushState(uid), pushState(other)]);
  }

  const accept = async (uid, from) => {
    await change(uid, from, (row) => row.status === 'pending' && row.from === from, (tx, ref) => tx.set(ref, { status: 'accepted', acceptedAt: now() }, { merge: true }));
    pushTo(from, 'friend-accepted', uid);
  };
  const decline = (uid, from) => change(uid, from, (row) => row.status === 'pending' && row.from === from, (tx, ref) => tx.set(ref, { status: 'declined', declinedAt: now() }, { merge: true }));
  const cancel = (uid, target) => change(uid, target, (row) => row.status === 'pending' && row.from === uid, (tx, ref) => tx.delete(ref));
  const remove = async (uid, other) => {
    await change(uid, other, (row) => row.status === 'accepted', (tx, ref) => tx.delete(ref));
    dropInvites((invite) => (invite.from === uid && invite.to === other) || (invite.from === other && invite.to === uid), 'unfriended');
  };

  // ---------- приглашения в комнату ----------
  const publicInvite = (invite) => ({
    id: invite.id, from: invite.from, nick: invite.nick, avatar: invite.avatar || null, roomCode: invite.roomCode, roomName: invite.roomName,
    hasPassword: invite.hasPassword, expiresInMs: Math.max(0, invite.expiresAt - now())
  });

  function dropInvite(invite, reason) {
    if (!invites.delete(invite.id)) return;
    sendUid(invite.to, { type: 'invite-cancel', id: invite.id, reason });
  }
  function dropInvites(predicate, reason) {
    for (const invite of [...invites.values()]) if (predicate(invite)) dropInvite(invite, reason);
  }
  const invitesFor = (uid) => [...invites.values()].filter((invite) => invite.to === uid && invite.expiresAt > now());

  // Убирает просроченные приглашения и приглашения в комнаты, которых уже нет.
  function sweepInvites() {
    const time = now();
    for (const invite of [...invites.values()]) {
      if (invite.expiresAt <= time) dropInvite(invite, 'expired');
      else if (rooms && !rooms.exists(invite.roomCode)) dropInvite(invite, 'closed');
    }
    for (const [key, at] of lastInvite) if (time - at >= INVITE_COOLDOWN_MS) lastInvite.delete(key);
  }
  const sweepTimer = setInterval(sweepInvites, INVITE_SWEEP_MS);
  sweepTimer.unref?.();

  // Комната закрыта (в ней никого не осталось): приглашения в неё больше не нужны.
  function roomClosed(code) { dropInvites((invite) => invite.roomCode === code, 'closed'); }

  async function sendInvite(uid, target, roomCode, clientId) {
    if (!rooms) throw new HubError('invalid');
    if (typeof target !== 'string' || !target || target === uid) throw new HubError('invalid');
    if (typeof roomCode !== 'string' || !roomCode.trim() || roomCode.length > 64) throw new HubError('invalid');
    if (typeof clientId !== 'string' || !clientId || clientId.length > 128) throw new HubError('invalid');
    if (!inviteAllow(uid)) throw new HubError('rate-limit');
    const roomError = (info) => {
      if (!info) return new HubError('not-in-room');
      if (info.locked) return new HubError('room-locked');
      if (info.full) return new HubError('room-full');
      return null;
    };
    const early = roomError(rooms.member(roomCode, clientId));
    if (early) throw early;
    const pair = await db.collection('friendships').doc(pairId(uid, target)).get();
    if (!pair.exists || pair.data().status !== 'accepted') throw new HubError('not-friends');
    // Друг не в сети, но у него есть устройство для push: приглашение всё равно можно отправить (оно ждёт его 10 минут).
    let canPush = false;
    if (!isOnline(target)) {
      canPush = Boolean(push) && await push.has(target).catch(() => false);
      if (!canPush) throw new HubError('friend-offline');
    }
    const { nick, avatar } = await profileOf(uid);
    if (!nick) throw new HubError('profile-incomplete');
    // Всё, что дальше, выполняется без пауз: состояние комнаты проверяем заново, пока шли запросы к базе.
    const info = rooms.member(roomCode, clientId);
    const late = roomError(info);
    if (late) throw late;
    if (!isOnline(target) && !canPush) throw new HubError('friend-offline');
    const key = `${uid}>${target}`;
    const last = lastInvite.get(key);
    if (last !== undefined && now() - last < INVITE_COOLDOWN_MS) throw new HubError('invite-cooldown');
    dropInvites((invite) => invite.from === uid && invite.to === target, 'replaced');
    if (invitesFor(target).length >= INVITE_MAX_PENDING) throw new HubError('friend-busy');
    inviteSeq += 1;
    const invite = {
      id: `${now().toString(36)}${inviteSeq.toString(36)}`, from: uid, to: target, nick, avatar,
      roomCode: info.code, roomName: info.name, hasPassword: Boolean(info.hasPassword), expiresAt: now() + INVITE_TTL_MS
    };
    invites.set(invite.id, invite);
    lastInvite.set(key, now());
    sendUid(target, { type: 'invite', invite: publicInvite(invite) });
    pushTo(target, 'invite', uid);
    return 'sent';
  }

  function declineInvite(uid, id) {
    const invite = typeof id === 'string' ? invites.get(id) : null;
    if (!invite || invite.to !== uid) throw new HubError('not-found');
    dropInvite(invite, 'declined');
  }

  // ---------- соединение ----------
  function handleConnection(socket) {
    let uid = null;
    let authing = false;
    const allow = createLimiter(40, 60000, now);

    async function authenticate(message) {
      if (uid || authing) return;
      authing = true;
      try {
        const user = await accounts.verifyToken(typeof message.token === 'string' ? message.token : '');
        if (!user.emailVerified) throw new HubError('email-not-verified');
        const profile = await accounts.getProfile(user);
        if (!profile.nick) throw new HubError('profile-incomplete');
        uid = user.uid;
        socket.authed = true;
        profileCache.set(uid, { nick: profile.nick, avatar: profile.avatar || null, at: now() });
        const first = !isOnline(uid);
        if (!sockets.has(uid)) sockets.set(uid, new Set());
        sockets.get(uid).add(socket);
        const state = await loadState(uid);
        if (first) broadcastPresence(uid, true);
        send(socket, { type: 'auth-ok', uid, nick: profile.nick });
        send(socket, { type: 'friends', ...state });
        const pending = invitesFor(uid);
        if (pending.length) send(socket, { type: 'invites', invites: pending.map(publicInvite) });
      } catch (error) {
        send(socket, { type: 'auth-error', code: error.code || 'server-error' });
      }
      authing = false;
    }

    socket.on('message', async (raw) => {
      let message;
      try { message = JSON.parse(raw.toString()); } catch { return; }
      if (!message || typeof message.type !== 'string') return;
      if (message.type === 'ping') return send(socket, { type: 'pong' });
      if (message.type === 'pong') return;
      // Клиент закрывает вкладку или приложение: не ждём, пока оборвётся TCP или сработает heartbeat.
      if (message.type === 'bye') { detach(); try { socket.close?.(1000); } catch { /* уже закрыт */ } return; }
      if (message.type === 'auth') return authenticate(message);
      // Приложение свернули или развернули: от этого зависит, нужен ли push (см. isActive).
      if (message.type === 'visibility') { socket.appVisible = message.visible !== false; return; }
      if (!uid) return send(socket, { type: 'error', code: 'not-authed', ref: message.type });
      if (!allow(uid)) return send(socket, { type: 'error', code: 'rate-limit', ref: message.type });
      try {
        if (message.type === 'friends-get') send(socket, { type: 'friends', ...(await loadState(uid)) });
        else if (message.type === 'friends-search') send(socket, { type: 'search-result', id: message.id, results: await search(uid, message.query) });
        else if (message.type === 'friend-request') send(socket, { type: 'friend-result', action: 'request', result: await request(uid, message.uid) });
        else if (message.type === 'friend-accept') await accept(uid, message.uid);
        else if (message.type === 'friend-decline') await decline(uid, message.uid);
        else if (message.type === 'friend-cancel') await cancel(uid, message.uid);
        else if (message.type === 'friend-remove') await remove(uid, message.uid);
        else if (message.type === 'invite-send') send(socket, { type: 'invite-result', uid: message.uid, result: await sendInvite(uid, message.uid, message.roomCode, message.clientId) });
        else if (message.type === 'invite-decline') declineInvite(uid, message.id);
        else if (message.type === 'push-register') await push?.register(uid, message.token, message.lang);
        else if (message.type === 'push-unregister') await push?.unregister(uid, message.token);
        else send(socket, { type: 'error', code: 'invalid', ref: message.type });
      } catch (error) {
        if (!(error instanceof HubError)) console.log(`[friends] ${message.type} failed ${String(error.message).replace(/[\r\n]/g, ' ').slice(0, 120)}`);
        send(socket, { type: 'error', code: error instanceof HubError ? error.code : 'server-error', ref: message.type });
      }
    });

    // Снимаем сокет с учёта и, если это было последнее соединение пользователя, сразу сообщаем друзьям «офлайн».
    // Вызывается и по явному «bye», и по close: повторный вызов ничего не делает.
    let detached = false;
    function detach() {
      if (!uid || detached) return;
      detached = true;
      const set = sockets.get(uid);
      set?.delete(socket);
      if (set && set.size === 0) { sockets.delete(uid); broadcastPresence(uid, false); }
    }

    socket.on('close', detach);
  }

  // Аккаунт удалён (см. accounts.deleteAccount): закрываем его соединения, убираем приглашения, друзьям обновляем список.
  function accountDeleted(uid) {
    const friendIds = [...(idsCache.get(uid) || [])];
    dropInvites((invite) => invite.from === uid || invite.to === uid, 'unfriended');
    for (const socket of [...(sockets.get(uid) || [])]) {
      send(socket, { type: 'account-deleted' });
      try { socket.close?.(1000); } catch { /* уже закрыт */ }
    }
    sockets.delete(uid);
    idsCache.delete(uid);
    profileCache.delete(uid);
    for (const friendId of friendIds) pushState(friendId);
  }

  function close() { clearInterval(sweepTimer); }

  return { handleConnection, isOnline, search, request, accept, decline, cancel, remove, loadState, sendInvite, declineInvite, sweepInvites, roomClosed, avatarChanged, accountDeleted, close };
}

module.exports = { createFriendHub, HubError, pairId };
