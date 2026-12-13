// Друзья (этап A2) и приглашения в комнату (A3): постоянное соединение /ws/account для вошедшего пользователя с ником.
// Сервер присылает списки друзей, входящие и исходящие запросы, онлайн-статус и приглашения; все действия идут через него.
'use strict';

(() => {
  const $ = (selector) => document.querySelector(selector);
  const openButton = $('#friends-open');
  if (!openButton) return;
  const el = {
    badge: $('#friends-badge'), sheet: $('#friends-sheet'), form: $('#friends-search-form'), input: $('#friends-search-input'),
    results: $('#friends-search-results'), status: $('#friends-status'),
    incomingGroup: $('#friends-incoming-group'), incoming: $('#friends-incoming'),
    list: $('#friends-list'), empty: $('#friends-empty'),
    outgoingGroup: $('#friends-outgoing-group'), outgoing: $('#friends-outgoing'),
    inviteBox: $('#invite-toasts'), inviteOpen: $('#invite-friend-open')
  };
  const room = () => window.SocialkaRoom || { code: () => '', busy: () => false, join: () => false, clientId: '' };
  const ERRORS = {
    'query-short': 'Enter at least 3 characters.',
    self: 'You cannot add yourself.',
    'user-not-found': 'This user was not found.',
    'friends-limit': 'Friend limit reached.',
    'not-found': 'This request no longer exists.',
    'rate-limit': 'Too many requests. Wait a minute.',
    'not-authed': 'Connecting to the server…',
    'not-in-room': 'Join a room first.',
    'not-friends': 'You are no longer friends.',
    'friend-offline': 'Your friend is offline.',
    'invite-cooldown': 'You invited this friend a moment ago. Wait a bit.',
    'room-locked': 'The room is locked, nobody can join.',
    'room-full': 'The room is full.',
    'friend-busy': 'This friend has too many pending invitations.'
  };
  const INVITE_COOLDOWN_MS = 20000;
  const RECONNECT_DELAYS = [1000, 2000, 4000, 8000, 15000];

  let socket = null;
  let authed = false;
  let currentUid = null;
  let attempt = 0;
  let reconnectTimer = null;
  let pingTimer = null;
  let forceToken = false;
  let searchId = 0;
  let lastResults = [];
  let state = { friends: [], incoming: [], outgoing: [] };
  let confirmUid = null;
  let confirmTimer = null;
  const invites = new Map(); // id -> { ...приглашение, localExpiresAt }
  const invitedAt = new Map(); // uid друга -> когда я его позвал

  function setStatus(text, ok = false) {
    el.status.textContent = text || '';
    el.status.classList.toggle('ok', ok);
  }

  function shouldConnect() {
    const profile = window.SocialkaAccount?.profile?.();
    return profile?.nick && profile.emailVerified && profile.uid ? profile.uid : null;
  }

  function disconnect() {
    clearTimeout(reconnectTimer);
    clearInterval(pingTimer);
    const old = socket;
    socket = null;
    authed = false;
    if (old) { try { old.close(); } catch { /* уже закрыт */ } }
  }

  // Закрытие вкладки или приложения: говорим серверу «выхожу» явно, чтобы друзья увидели «офлайн» сразу,
  // а не после обрыва соединения и проверки heartbeat.
  function sayBye() {
    const ws = socket;
    if (!ws || ws.readyState !== WebSocket.OPEN) return;
    try { ws.send(JSON.stringify({ type: 'bye' })); } catch { /* страница уже закрывается */ }
  }
  window.addEventListener('pagehide', sayBye);
  window.addEventListener('beforeunload', sayBye);
  // Страница вернулась из кэша (bfcache) после «bye»: соединения уже нет, поднимаем заново.
  window.addEventListener('pageshow', (event) => {
    if (event.persisted && currentUid && !socket) { clearTimeout(reconnectTimer); attempt = 0; connect(); }
  });

  // Для push.js: отправка по уже авторизованному сокету.
  window.SocialkaFriendsLink = {
    send(message) {
      if (!authed || !socket || socket.readyState !== WebSocket.OPEN) return false;
      socket.send(JSON.stringify(message));
      return true;
    }
  };

  function resetState() {
    state = { friends: [], incoming: [], outgoing: [] };
    lastResults = [];
    invites.clear();
    invitedAt.clear();
    renderInvites();
    el.input.value = '';
    setStatus('');
    render();
  }

  function sync() {
    const uid = shouldConnect();
    openButton.hidden = !uid;
    if (el.inviteOpen) el.inviteOpen.hidden = !uid;
    if (uid === currentUid) return;
    // Человек выходит из аккаунта: push.js успевает снять токен этого устройства, пока сокет ещё открыт.
    if (currentUid) document.dispatchEvent(new CustomEvent('socialka:account-leaving'));
    currentUid = uid;
    disconnect();
    resetState();
    attempt = 0;
    if (uid) connect();
    else closeSheet();
  }

  function scheduleReconnect() {
    clearTimeout(reconnectTimer);
    if (!currentUid) return;
    reconnectTimer = setTimeout(connect, RECONNECT_DELAYS[Math.min(attempt, RECONNECT_DELAYS.length - 1)]);
    attempt += 1;
  }

  async function connect() {
    if (!currentUid || socket) return;
    let token;
    try { token = await window.SocialkaAccount.getToken(forceToken); }
    catch { forceToken = true; return scheduleReconnect(); }
    if (!currentUid || socket) return;
    const scheme = location.protocol === 'https:' ? 'wss:' : 'ws:';
    let ws;
    try { ws = new WebSocket(`${scheme}//${location.host}/ws/account`); }
    catch { return scheduleReconnect(); }
    socket = ws;
    ws.addEventListener('open', () => {
      if (socket !== ws) return;
      ws.send(JSON.stringify({ type: 'auth', token }));
      clearInterval(pingTimer);
      pingTimer = setInterval(() => { if (socket === ws && ws.readyState === WebSocket.OPEN) ws.send(JSON.stringify({ type: 'ping' })); }, 25000);
    });
    ws.addEventListener('message', (event) => {
      if (socket !== ws) return;
      let message;
      try { message = JSON.parse(event.data); } catch { return; }
      handle(message);
    });
    ws.addEventListener('close', () => {
      if (socket !== ws) return;
      socket = null;
      authed = false;
      clearInterval(pingTimer);
      scheduleReconnect();
    });
    ws.addEventListener('error', () => { try { ws.close(); } catch { /* уже закрыт */ } });
  }

  function handle(message) {
    if (message.type === 'auth-ok') {
      authed = true;
      attempt = 0;
      forceToken = false;
      setStatus('');
      document.dispatchEvent(new CustomEvent('socialka:account-ready'));
    } else if (message.type === 'auth-error') {
      authed = false;
      forceToken = message.code === 'bad-token'; // токен мог истечь: в следующий раз просим свежий
    } else if (message.type === 'friends') {
      state = { friends: message.friends || [], incoming: message.incoming || [], outgoing: message.outgoing || [] };
      // Результаты поиска обновляем по новому состоянию (например, запрос уже отправлен).
      lastResults = lastResults.map((item) => ({ ...item, relation: relationOf(item.uid, item.relation) }));
      render();
    } else if (message.type === 'presence') {
      const friend = state.friends.find((item) => item.uid === message.uid);
      if (friend) { friend.online = Boolean(message.online); render(); }
    } else if (message.type === 'avatar') {
      // Друг сменил или убрал фото: обновляем версию везде, где он показан.
      for (const item of [...state.friends, ...state.incoming, ...state.outgoing, ...lastResults]) if (item.uid === message.uid) item.avatar = message.avatar || null;
      render();
    } else if (message.type === 'search-result') {
      if (message.id !== searchId) return;
      lastResults = message.results || [];
      setStatus(lastResults.length ? '' : t('Nobody found. Check the nickname.'));
      render();
    } else if (message.type === 'invites') {
      invites.clear();
      for (const invite of message.invites || []) addInvite(invite);
      renderInvites();
    } else if (message.type === 'invite') {
      if (message.invite && addInvite(message.invite)) {
        try { navigator.vibrate?.([120, 60, 120]); } catch { /* вибрации может не быть */ }
      }
      renderInvites();
    } else if (message.type === 'invite-cancel') {
      if (invites.delete(message.id)) renderInvites();
    } else if (message.type === 'invite-result') {
      invitedAt.set(message.uid, Date.now());
      setStatus(t('Invitation sent.'), true);
      setTimeout(render, INVITE_COOLDOWN_MS + 100);
      render();
    } else if (message.type === 'friend-result') {
      if (message.result === 'sent') setStatus(t('Request sent.'), true);
      else if (message.result === 'accepted') setStatus(t('You are now friends.'), true);
    } else if (message.type === 'error') {
      if (String(message.ref || '').startsWith('push-')) return; // push необязателен: его ошибки человеку не показываем
      setStatus(t(ERRORS[message.code] || 'Something went wrong. Try again.'));
    }
  }

  function relationOf(uid, fallback) {
    if (state.friends.some((item) => item.uid === uid)) return 'friend';
    if (state.outgoing.some((item) => item.uid === uid)) return 'pending-out';
    if (state.incoming.some((item) => item.uid === uid)) return 'pending-in';
    return fallback === 'friend' || fallback === 'pending-out' || fallback === 'pending-in' ? 'none' : fallback;
  }

  function act(type, uid) {
    if (!authed || !socket || socket.readyState !== WebSocket.OPEN) return setStatus(t('Connecting to the server…'));
    setStatus('');
    socket.send(JSON.stringify({ type, uid }));
  }

  // ---------- приглашения ----------
  function addInvite(invite) {
    if (!invite || typeof invite.id !== 'string' || typeof invite.roomCode !== 'string') return false;
    for (const [id, other] of invites) if (other.from === invite.from) invites.delete(id); // новое приглашение от того же друга заменяет старое
    invites.set(invite.id, { ...invite, localExpiresAt: Date.now() + Math.max(0, Number(invite.expiresInMs) || 0) });
    return true;
  }

  function dismissInvite(id, notifyServer = true) {
    if (!invites.delete(id)) return;
    if (notifyServer && authed && socket?.readyState === WebSocket.OPEN) socket.send(JSON.stringify({ type: 'invite-decline', id }));
    renderInvites();
  }

  function renderInvites() {
    const current = room().code();
    for (const invite of [...invites.values()]) {
      if (invite.localExpiresAt <= Date.now()) invites.delete(invite.id);
      else if (current && invite.roomCode === current) dismissInvite(invite.id); // уже в этой комнате
    }
    const busy = room().busy();
    el.inviteBox.replaceChildren(...[...invites.values()].map((invite) => {
      const card = document.createElement('div');
      card.className = 'invite-toast';
      const head = document.createElement('div');
      head.className = 'invite-toast-head';
      const text = document.createElement('div');
      const title = document.createElement('strong');
      title.textContent = t('{nick} invites you to a room', { nick: invite.nick });
      const sub = document.createElement('small');
      sub.textContent = invite.hasPassword ? `${invite.roomName} · ${t('Password required')}` : invite.roomName;
      text.append(title, sub);
      head.append(face({ uid: invite.from, nick: invite.nick, avatar: invite.avatar }), text);
      card.appendChild(head);
      if (busy) {
        const hint = document.createElement('span');
        hint.className = 'invite-toast-hint';
        hint.textContent = t('Leave your current room to join.');
        card.appendChild(hint);
      }
      const actions = document.createElement('div');
      actions.className = 'invite-toast-actions';
      const join = button(t('Join'), 'accept', () => {
        closeSheet();
        if (room().join(invite.roomCode)) dismissInvite(invite.id);
      });
      join.disabled = busy;
      actions.append(join, button(t('Decline'), '', () => dismissInvite(invite.id)));
      card.appendChild(actions);
      return card;
    }));
  }

  function inviteFriend(uid) {
    const code = room().code();
    if (!code) return setStatus(t('Join a room first.'));
    if (!authed || !socket || socket.readyState !== WebSocket.OPEN) return setStatus(t('Connecting to the server…'));
    setStatus('');
    socket.send(JSON.stringify({ type: 'invite-send', uid, roomCode: code, clientId: room().clientId }));
  }

  function inviteButton(item) {
    if (!room().code() || !item.online) return null;
    const recent = Date.now() - (invitedAt.get(item.uid) || 0) < INVITE_COOLDOWN_MS;
    const node = button(recent ? t('Invited') : t('Invite to room'), recent ? '' : 'accept', () => inviteFriend(item.uid));
    node.disabled = recent;
    return node;
  }

  // ---------- отрисовка ----------
  function button(label, className, onClick) {
    const node = document.createElement('button');
    node.type = 'button';
    node.className = `small-action ${className || ''}`.trim();
    node.textContent = label;
    node.addEventListener('click', onClick);
    return node;
  }

  // Круглая аватарка (фото или буква). Для друзей на ней маленькая точка: онлайн или нет.
  function face(person, online) {
    const wrap = document.createElement('span');
    wrap.className = 'friend-face';
    const picture = document.createElement('span');
    picture.className = 'friend-avatar';
    picture.setAttribute('aria-hidden', 'true');
    window.SocialkaAvatar.fill(picture, { uid: person.uid || person.from, version: person.avatar, name: person.nick });
    wrap.appendChild(picture);
    if (online !== undefined) {
      const dot = document.createElement('span');
      dot.className = `friend-dot${online ? ' online' : ''}`;
      dot.title = online ? t('Online') : t('Offline');
      wrap.appendChild(dot);
    }
    return wrap;
  }

  function row(person, { online, actions = [], note = '' }) {
    const node = document.createElement('div');
    node.className = 'friend-row';
    node.appendChild(face(person, online));
    const name = document.createElement('span');
    name.className = 'friend-name';
    name.textContent = person.nick;
    node.appendChild(name);
    const box = document.createElement('div');
    box.className = 'friend-actions';
    if (note) { const small = document.createElement('span'); small.className = 'friend-note'; small.textContent = note; box.appendChild(small); }
    for (const action of actions) box.appendChild(action);
    node.appendChild(box);
    return node;
  }

  function removeButton(uid) {
    const sure = confirmUid === uid;
    return button(sure ? t('Sure?') : t('Remove'), '', () => {
      clearTimeout(confirmTimer);
      if (confirmUid === uid) { confirmUid = null; act('friend-remove', uid); return; }
      confirmUid = uid;
      confirmTimer = setTimeout(() => { confirmUid = null; render(); }, 3000);
      render();
    });
  }

  function render() {
    el.results.replaceChildren(...lastResults.map((item) => {
      const relation = relationOf(item.uid, item.relation);
      if (relation === 'friend') return row(item, { note: t('Already friends') });
      if (relation === 'pending-out') return row(item, { note: t('Request sent') });
      if (relation === 'pending-in') return row(item, { actions: [button(t('Accept'), 'accept', () => act('friend-accept', item.uid))] });
      return row(item, { actions: [button(t('Add'), 'accept', () => act('friend-request', item.uid))] });
    }));
    el.incoming.replaceChildren(...state.incoming.map((item) => row(item, {
      actions: [button(t('Accept'), 'accept', () => act('friend-accept', item.uid)), button(t('Decline'), '', () => act('friend-decline', item.uid))]
    })));
    el.incomingGroup.hidden = !state.incoming.length;
    el.list.replaceChildren(...state.friends.map((item) => row(item, { online: item.online, actions: [inviteButton(item), removeButton(item.uid)].filter(Boolean) })));
    el.empty.hidden = state.friends.length > 0;
    el.outgoing.replaceChildren(...state.outgoing.map((item) => row(item, { actions: [button(t('Cancel'), '', () => act('friend-cancel', item.uid))] })));
    el.outgoingGroup.hidden = !state.outgoing.length;
    el.badge.hidden = !state.incoming.length;
    el.badge.textContent = String(state.incoming.length);
  }

  function openSheet() {
    el.sheet.hidden = false;
    render();
    if (authed && socket?.readyState === WebSocket.OPEN) socket.send(JSON.stringify({ type: 'friends-get' }));
    else setStatus(t('Connecting to the server…'));
  }
  function closeSheet() { el.sheet.hidden = true; }

  el.form.addEventListener('submit', (event) => {
    event.preventDefault();
    const query = el.input.value.trim();
    if (query.length < 3) return setStatus(t('Enter at least 3 characters.'));
    if (!authed || !socket || socket.readyState !== WebSocket.OPEN) return setStatus(t('Connecting to the server…'));
    searchId += 1;
    setStatus('');
    socket.send(JSON.stringify({ type: 'friends-search', query, id: searchId }));
  });
  openButton.addEventListener('click', openSheet);
  for (const target of document.querySelectorAll('[data-close-friends]')) target.addEventListener('click', closeSheet);
  document.addEventListener('keydown', (event) => { if (event.key === 'Escape' && !el.sheet.hidden) closeSheet(); });
  window.addEventListener('socialka-account', sync);
  window.addEventListener('socialka-room', () => { render(); renderInvites(); });
  if (el.inviteOpen) el.inviteOpen.addEventListener('click', openSheet);
  setInterval(() => { if (invites.size) renderInvites(); }, 5000); // убираем просроченные приглашения
  onLanguageChange(() => { render(); renderInvites(); });
  // Вернулись в приложение: если соединение молча умерло, переподключаемся сразу.
  document.addEventListener('visibilitychange', () => {
    if (!document.hidden && currentUid && !socket) { attempt = 0; connect(); }
  });
  sync();
})();
