// Друзья (этап A2): постоянное соединение /ws/account для вошедшего пользователя с ником.
// Сервер присылает списки друзей, входящие и исходящие запросы и онлайн-статус; все действия идут через него.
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
    outgoingGroup: $('#friends-outgoing-group'), outgoing: $('#friends-outgoing')
  };
  const ERRORS = {
    'query-short': 'Enter at least 3 characters.',
    self: 'You cannot add yourself.',
    'user-not-found': 'This user was not found.',
    'friends-limit': 'Friend limit reached.',
    'not-found': 'This request no longer exists.',
    'rate-limit': 'Too many requests. Wait a minute.',
    'not-authed': 'Connecting to the server…'
  };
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

  function resetState() {
    state = { friends: [], incoming: [], outgoing: [] };
    lastResults = [];
    el.input.value = '';
    setStatus('');
    render();
  }

  function sync() {
    const uid = shouldConnect();
    openButton.hidden = !uid;
    if (uid === currentUid) return;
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
    } else if (message.type === 'search-result') {
      if (message.id !== searchId) return;
      lastResults = message.results || [];
      setStatus(lastResults.length ? '' : t('Nobody found. Check the nickname or the full email.'));
      render();
    } else if (message.type === 'friend-result') {
      if (message.result === 'sent') setStatus(t('Request sent.'), true);
      else if (message.result === 'accepted') setStatus(t('You are now friends.'), true);
    } else if (message.type === 'error') {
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

  // ---------- отрисовка ----------
  function button(label, className, onClick) {
    const node = document.createElement('button');
    node.type = 'button';
    node.className = `small-action ${className || ''}`.trim();
    node.textContent = label;
    node.addEventListener('click', onClick);
    return node;
  }

  function row(nick, { online, actions = [], note = '' }) {
    const node = document.createElement('div');
    node.className = 'friend-row';
    if (online !== undefined) {
      const dot = document.createElement('span');
      dot.className = `friend-dot${online ? ' online' : ''}`;
      dot.title = online ? t('Online') : t('Offline');
      node.appendChild(dot);
    }
    const name = document.createElement('span');
    name.className = 'friend-name';
    name.textContent = nick;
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
      if (relation === 'friend') return row(item.nick, { note: t('Already friends') });
      if (relation === 'pending-out') return row(item.nick, { note: t('Request sent') });
      if (relation === 'pending-in') return row(item.nick, { actions: [button(t('Accept'), 'accept', () => act('friend-accept', item.uid))] });
      return row(item.nick, { actions: [button(t('Add'), 'accept', () => act('friend-request', item.uid))] });
    }));
    el.incoming.replaceChildren(...state.incoming.map((item) => row(item.nick, {
      actions: [button(t('Accept'), 'accept', () => act('friend-accept', item.uid)), button(t('Decline'), '', () => act('friend-decline', item.uid))]
    })));
    el.incomingGroup.hidden = !state.incoming.length;
    el.list.replaceChildren(...state.friends.map((item) => row(item.nick, { online: item.online, actions: [removeButton(item.uid)] })));
    el.empty.hidden = state.friends.length > 0;
    el.outgoing.replaceChildren(...state.outgoing.map((item) => row(item.nick, { actions: [button(t('Cancel'), '', () => act('friend-cancel', item.uid))] })));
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
  onLanguageChange(() => render());
  // Вернулись в приложение: если соединение молча умерло, переподключаемся сразу.
  document.addEventListener('visibilitychange', () => {
    if (!document.hidden && currentUid && !socket) { attempt = 0; connect(); }
  });
  sync();
})();
