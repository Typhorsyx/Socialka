// Интерактивная экскурсия по приложению: подсветка нужного места, карточка с подсказкой, плавные переходы.
// Две экскурсии: «lobby» (экран входа и настройки) и «call» (экран разговора). Каждая показывается один раз
// на устройстве; чтобы показать её снова всем после обновления, увеличьте TOUR_VERSION.
// Пропустить можно в любой момент (кнопка, крестик или Esc), повторно запустить можно в Настройках.
'use strict';

(() => {
  const TOUR_VERSION = 1;
  const STORE_KEY = 'socialka-tour';

  const $ = (selector) => document.querySelector(selector);
  const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
  const reduceMotion = () => Boolean(window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches);

  // ---- что уже показывали (если localStorage недоступен, помним до закрытия вкладки) ----
  const memory = { lobby: 0, call: 0 };
  function readSeen() {
    try {
      const saved = JSON.parse(localStorage.getItem(STORE_KEY) || '{}');
      return { lobby: Math.max(memory.lobby, Number(saved.lobby) || 0), call: Math.max(memory.call, Number(saved.call) || 0) };
    } catch { return { ...memory }; }
  }
  function writeSeen(patch) {
    Object.assign(memory, patch);
    try { localStorage.setItem(STORE_KEY, JSON.stringify({ ...readSeen(), ...patch })); } catch { /* Storage is optional. */ }
  }
  function forgetSeen(kinds) {
    const patch = {};
    for (const kind of kinds) { memory[kind] = 0; patch[kind] = 0; }
    try { localStorage.setItem(STORE_KEY, JSON.stringify({ lobby: memory.lobby, call: memory.call, ...patch })); } catch { /* Storage is optional. */ }
  }

  // ---- видимость элементов ----
  function usable(element) {
    if (!element || element.closest('[hidden]')) return false;
    const rect = element.getBoundingClientRect();
    return rect.width > 0 && rect.height > 0;
  }
  function resolveTarget(target) {
    if (!target) return null;
    for (const selector of [].concat(target)) {
      const element = $(selector);
      if (usable(element) && element.getBoundingClientRect().height >= 16) return element;
    }
    return null;
  }

  const audioSettings = () => $('#audio-settings');
  const settingsOpen = () => Boolean(audioSettings() && !audioSettings().hidden);
  const inCall = () => Boolean($('#call-screen') && !$('#call-screen').hidden);

  // ---- шаги ----
  // title/text — английские ключи для t(); target — селектор (или список запасных); settings — шаг внутри окна настроек.
  const STEPS = {
    lobby: [
      { icon: 'bars', title: 'Welcome to Socialka!', text: 'A quick tour, about a minute, shows where everything is. You can skip it at any time.' },
      { icon: '👤', target: '#display-name', title: 'Your name', text: 'This is how friends will see you in the room. You can leave it empty and get a guest name.' },
      { icon: '🔑', target: '#account-card', title: 'Account and friends', text: 'Sign in to get your own nickname and photo, add friends and see who is online. Rooms also work without an account.' },
      { icon: '🌐', target: '#language-select', title: 'Language', text: 'Choose the app language here. The guide changes language too.' },
      { icon: '🚪', target: '.room-actions', title: 'Join or create', text: 'Join a friend\'s room by code, or create a new room of your own.' },
      { icon: '🔢', target: '#join-form', title: 'Join by code', text: 'Type the code you got from a friend and press Join room. If the room has a password, a field for it appears. An invite link joins even faster.', before: () => switchForm('join') },
      { icon: '✨', target: '#create-form', title: 'Create your room', text: 'Name the room, and in More options set the participant limit, a password and the sound quality. Then share the code or the link.', before: () => switchForm('create') },
      { icon: '⚙️', target: '[data-open-audio-settings]', title: 'Settings', text: 'The gear opens settings: language, microphone and speaker, sound quality and more. Let us look inside.', before: () => switchForm('join') },
      { icon: '⌨️', target: '#settings-hotkeys-group', settings: true, when: () => Boolean($('#settings-hotkeys-group') && !$('#settings-hotkeys-group').hidden), title: 'Hotkeys', text: 'Choose your own key for turning the microphone on and off, or enable push-to-talk: the microphone works only while you hold the key.' },
      { icon: '🧭', target: '#tour-restart', settings: true, title: 'The guide is always here', text: 'Press this button to run the guide again whenever you want.' },
      { icon: 'bars', title: 'You are ready!', text: 'Enter a code or create a room and invite friends. A short guide to the call screen starts the first time you join a room.', done: 'Let us go' }
    ],
    call: [
      { icon: '🎧', target: '#call-screen .call-top', title: 'You are in the room', text: 'Here are the room name, its code (tap it to show it, tap again to copy) and the connection status.' },
      { icon: '🔗', target: '#call-screen .invite-card', title: 'Invite friends', text: 'Copy the invite link or the code and send it to friends. They can join without an account.' },
      { icon: '👥', target: ['#participants-list', '#call-screen .section-head'], title: 'Participants', text: 'Everyone in the room is listed here. A ring around an avatar lights up when someone speaks, and a crossed-out microphone means they are muted.' },
      { icon: '🎤', target: '#mute-button', title: 'Microphone', text: 'Turn your microphone off and on. Everyone sees a crossed-out icon next to your name when you are muted.' },
      { icon: '🎵', target: '#music-panel', title: 'Music together', text: 'Add tracks from your device to a shared queue and everyone hears them. Use headphones so the music does not leak into your microphone.' },
      { icon: '⋯', target: '#more-button', title: 'The “More” menu', text: 'Three dots hide the extra buttons so the bar stays calm: reactions, raise hand, share screen and camera. Tap them to open the menu.' },
      { icon: '😀', target: '#react-button', before: () => window.socialkaMore?.open(), title: 'Reactions', text: 'Send a quick emoji without writing in chat. It floats up on everyone’s screen for a few seconds.' },
      { icon: '✋', target: '#hand-button', before: () => window.socialkaMore?.open(), title: 'Raise your hand', text: 'Let the room know you want to speak. Everyone sees a hand next to your name. Press it again to lower it. You can move this button to the bar in Settings.' },
      { icon: '🖥️', target: '#screen-share-button', before: () => window.socialkaMore?.open(), title: 'Share your screen', text: 'Show your screen or a window to the room, with computer sound if you like. Clarity suits text and slides, Smoothness suits video and games.' },
      { icon: '📷', target: '#camera-button', before: () => window.socialkaMore?.open(), title: 'Your camera', text: 'Show yourself to the room. First you get a private preview where you pick the front or back camera, and nobody sees you until you press “Show me to everyone”.' },
      { icon: '💬', target: '#chat-open', before: () => window.socialkaMore?.close(), title: 'Chat', text: 'Send text messages to everyone in the room. A badge shows unread messages.' },
      { icon: '👋', target: '#leave-button', title: 'Leaving the call', text: 'Press it when you are done. If the app closes by accident, Socialka offers to return to the last room.' },
      { icon: 'bars', title: 'That is all!', text: 'Enjoy the call. You can replay this guide any time in Settings.', done: 'Got it' }
    ]
  };

  let createdFormSwitch = false; // экскурсия переключила форму входа на «Создать»: в конце вернём как было

  function switchForm(kind) {
    const join = $('#show-join-form');
    const create = $('#show-create-form');
    if (!join || !create) return;
    const wantCreate = kind === 'create';
    const isCreate = create.getAttribute('aria-pressed') === 'true';
    if (wantCreate === isCreate) return;
    (wantCreate ? create : join).click();
    createdFormSwitch = wantCreate || createdFormSwitch;
  }

  // ---- состояние и разметка ----
  let active = null; // { kind, steps, index, token, root, ... }

  function buildDom() {
    const root = document.createElement('div');
    root.className = 'tour';
    root.setAttribute('role', 'dialog');
    root.setAttribute('aria-modal', 'true');
    root.setAttribute('aria-labelledby', 'tour-title');
    root.setAttribute('aria-describedby', 'tour-text');
    root.innerHTML = `
      <div class="tour-blocker"></div>
      <div class="tour-spot" aria-hidden="true"></div>
      <section class="tour-card">
        <button class="tour-x" type="button" data-tour-skip>×</button>
        <div class="tour-body" aria-live="polite">
          <div class="tour-badge" aria-hidden="true"></div>
          <h2 id="tour-title" class="tour-title"></h2>
          <p id="tour-text" class="tour-text"></p>
        </div>
        <div class="tour-dots" aria-hidden="true"></div>
        <div class="tour-foot">
          <span class="tour-count"></span>
          <div class="tour-buttons">
            <button class="tour-skip" type="button" data-tour-skip></button>
            <button class="tour-back" type="button"></button>
            <button class="tour-next" type="button"></button>
          </div>
        </div>
      </section>`;
    return root;
  }

  function badgeContent(icon) {
    if (icon === 'bars') return '<span class="tour-eq"><i></i><i></i><i></i><i></i><i></i></span>';
    return `<span class="tour-emoji">${icon}</span>`;
  }

  function animate(element, keyframes, options) {
    if (reduceMotion() || !element.animate) return;
    element.animate(keyframes, options);
  }

  function positionNow() {
    if (!active) return;
    const step = active.steps[active.index];
    const spot = active.spot;
    const card = active.card;
    const margin = 12;
    const vw = window.innerWidth;
    const vh = window.innerHeight;
    const cardWidth = Math.min(360, vw - margin * 2);
    card.style.width = `${cardWidth}px`;
    const cardHeight = card.offsetHeight;
    const target = active.target;
    active.root.classList.toggle('no-target', !target);
    if (!target) {
      spot.classList.remove('is-on');
      card.style.left = `${Math.round((vw - cardWidth) / 2)}px`;
      card.style.top = `${Math.max(margin, Math.round((vh - cardHeight) / 2))}px`;
      return;
    }
    const pad = 8;
    const rect = target.getBoundingClientRect();
    const radius = parseFloat(getComputedStyle(target).borderTopLeftRadius) || 0;
    const wasOff = !spot.classList.contains('is-on');
    if (wasOff) spot.classList.add('no-anim');
    spot.style.left = `${Math.round(rect.left - pad)}px`;
    spot.style.top = `${Math.round(rect.top - pad)}px`;
    spot.style.width = `${Math.round(rect.width + pad * 2)}px`;
    spot.style.height = `${Math.round(rect.height + pad * 2)}px`;
    spot.style.borderRadius = `${Math.round(Math.min(Math.max(radius + pad, 14), 40))}px`;
    spot.classList.add('is-on');
    if (wasOff) { void spot.offsetWidth; spot.classList.remove('no-anim'); }

    const gap = 14;
    const below = vh - (rect.bottom + pad);
    const above = rect.top - pad;
    let top;
    if (below >= cardHeight + gap + margin) top = rect.bottom + pad + gap;
    else if (above >= cardHeight + gap + margin) top = rect.top - pad - gap - cardHeight;
    else top = below >= above ? vh - cardHeight - margin : margin; // целиком не помещается: на ту сторону, где больше места
    top = Math.min(Math.max(margin, top), Math.max(margin, vh - cardHeight - margin));
    let left = rect.left + rect.width / 2 - cardWidth / 2;
    left = Math.min(Math.max(margin, left), vw - cardWidth - margin);
    card.style.left = `${Math.round(left)}px`;
    card.style.top = `${Math.round(top)}px`;
    void step;
  }

  function reposition() {
    if (!active || active.frame) return;
    active.frame = requestAnimationFrame(() => { if (active) { active.frame = 0; positionNow(); } });
  }

  function renderStep(step, index) {
    const total = active.steps.length;
    const last = index === total - 1;
    const badge = active.root.querySelector('.tour-badge');
    const body = active.root.querySelector('.tour-body');
    badge.innerHTML = badgeContent(step.icon);
    active.root.querySelector('.tour-title').textContent = t(step.title);
    active.root.querySelector('.tour-text').textContent = t(step.text);
    active.root.querySelector('.tour-count').textContent = t('Step {n} of {m}', { n: index + 1, m: total });
    const back = active.root.querySelector('.tour-back');
    const next = active.root.querySelector('.tour-next');
    back.textContent = t('Back');
    back.hidden = index === 0;
    next.textContent = last ? t(step.done || 'Got it') : t('Next');
    active.root.querySelectorAll('[data-tour-skip]').forEach((button) => {
      if (button.classList.contains('tour-skip')) { button.textContent = t('Skip guide'); button.hidden = last; }
      else button.setAttribute('aria-label', t('Skip guide'));
    });
    const dots = active.root.querySelector('.tour-dots');
    if (dots.childElementCount !== total) dots.innerHTML = '<i></i>'.repeat(total);
    Array.from(dots.children).forEach((dot, i) => {
      dot.classList.toggle('is-done', i < index);
      dot.classList.toggle('is-current', i === index);
    });
    animate(body, [{ opacity: 0, transform: 'translateY(8px)' }, { opacity: 1, transform: 'none' }], { duration: 320, easing: 'cubic-bezier(.2,.8,.2,1)' });
    animate(badge, [{ transform: 'scale(.6) rotate(-12deg)', opacity: 0 }, { transform: 'scale(1) rotate(0)', opacity: 1 }], { duration: 420, easing: 'cubic-bezier(.3,1.5,.5,1)' });
  }

  async function go(index) {
    if (!active) return;
    const current = active;
    const token = ++current.token;
    if (index < 0) index = 0;
    if (index >= current.steps.length) { finish('done'); return; }
    const direction = index >= current.index ? 1 : -1;
    const step = current.steps[index];

    // Окно настроек открываем только для шагов внутри него и закрываем, когда они закончились.
    if (step.settings && !settingsOpen()) {
      openAudioSettings($('[data-open-audio-settings]'));
      current.openedSettings = true;
      await sleep(reduceMotion() ? 0 : 320);
    } else if (!step.settings && settingsOpen() && current.openedSettings) {
      closeAudioSettings();
      current.openedSettings = false;
      await sleep(120);
    }
    if (active !== current || token !== current.token) return;
    if (step.before) { try { step.before(); } catch { /* Шаг не должен ломать экскурсию. */ } await sleep(60); }
    if (active !== current || token !== current.token) return;

    const target = step.target ? resolveTarget(step.target) : null;
    if (step.target && !target) { // нужного элемента нет на этом устройстве: тихо пропускаем шаг
      current.steps.splice(index, 1);
      current.index = Math.min(index, current.steps.length - 1);
      void go(direction > 0 ? index : index - 1);
      return;
    }
    if (target) {
      const rect = target.getBoundingClientRect();
      if (rect.top < 70 || rect.bottom > window.innerHeight - 70) target.scrollIntoView({ block: 'center', behavior: 'instant' });
    }
    current.index = index;
    current.target = target;
    renderStep(step, index);
    positionNow();
    current.root.querySelector('.tour-next').focus({ preventScroll: true });
  }

  function onKeyDown(event) {
    if (!active) return;
    if (event.key === 'Escape') { event.preventDefault(); event.stopPropagation(); finish('skip'); return; }
    if (event.key === 'ArrowRight') { event.preventDefault(); event.stopPropagation(); void go(active.index + 1); return; }
    if (event.key === 'ArrowLeft') { event.preventDefault(); event.stopPropagation(); if (active.index > 0) void go(active.index - 1); return; }
    if (event.key === 'Tab') { // фокус остаётся внутри карточки
      const buttons = Array.from(active.card.querySelectorAll('button')).filter((button) => !button.hidden);
      if (!buttons.length) return;
      const first = buttons[0];
      const lastButton = buttons[buttons.length - 1];
      if (!active.card.contains(document.activeElement)) { event.preventDefault(); first.focus(); }
      else if (event.shiftKey && document.activeElement === first) { event.preventDefault(); lastButton.focus(); }
      else if (!event.shiftKey && document.activeElement === lastButton) { event.preventDefault(); first.focus(); }
    }
  }

  function finish(how) {
    if (!active) return;
    const current = active;
    active = null;
    current.token += 1;
    window.removeEventListener('keydown', onKeyDown, true);
    window.removeEventListener('resize', reposition);
    window.removeEventListener('scroll', reposition, true);
    if (how === 'skip') writeSeen({ lobby: TOUR_VERSION, call: TOUR_VERSION });
    else writeSeen({ [current.kind]: TOUR_VERSION });
    if (current.openedSettings && settingsOpen()) closeAudioSettings();
    if (createdFormSwitch) { createdFormSwitch = false; switchForm('join'); }
    current.root.classList.add('is-leaving');
    setTimeout(() => current.root.remove(), reduceMotion() ? 0 : 280);
    try { current.returnFocus?.focus({ preventScroll: true }); } catch { /* Элемента уже может не быть. */ }
  }

  function start(kind, { force = false } = {}) {
    if (active || !STEPS[kind]) return false;
    if (!force && readSeen()[kind] >= TOUR_VERSION) return false;
    const steps = STEPS[kind].filter((step) => {
      if (step.when && !step.when()) return false;
      if (!step.target || step.settings || step.before) return true; // такие шаги проверяются, когда дойдёт очередь (окно или форма ещё скрыты)
      return Boolean(resolveTarget(step.target));
    }).map((step) => ({ ...step }));
    if (steps.length < 2) return false;
    const root = buildDom();
    document.body.appendChild(root);
    active = {
      kind, steps, index: 0, token: 0, root, target: null, frame: 0, openedSettings: false,
      spot: root.querySelector('.tour-spot'), card: root.querySelector('.tour-card'),
      returnFocus: document.activeElement
    };
    root.querySelectorAll('[data-tour-skip]').forEach((button) => button.addEventListener('click', () => finish('skip')));
    root.querySelector('.tour-back').addEventListener('click', () => { if (active && active.index > 0) void go(active.index - 1); });
    root.querySelector('.tour-next').addEventListener('click', () => { if (active) void go(active.index + 1); });
    window.addEventListener('keydown', onKeyDown, true);
    window.addEventListener('resize', reposition);
    window.addEventListener('scroll', reposition, true);
    requestAnimationFrame(() => root.classList.add('is-on'));
    void go(0);
    return true;
  }

  // ---- когда показывать ----
  function anotherLayerOpen() {
    return Boolean(document.querySelector('.settings-overlay:not([hidden]), .chat-overlay:not([hidden])'));
  }

  function tryLobby(attempt = 0) {
    if (active || readSeen().lobby >= TOUR_VERSION || inCall()) return;
    const join = $('#join-screen');
    if (!join || join.hidden || anotherLayerOpen()) {
      if (attempt < 6) setTimeout(() => tryLobby(attempt + 1), 2000);
      return;
    }
    start('lobby');
  }

  function tryCall(attempt = 0) {
    if (active || readSeen().call >= TOUR_VERSION || !inCall()) return;
    if (anotherLayerOpen()) {
      if (attempt < 6) setTimeout(() => tryCall(attempt + 1), 2000);
      return;
    }
    start('call');
  }

  window.addEventListener('socialka-room', () => {
    if (inCall()) setTimeout(() => tryCall(), 1600);
    else setTimeout(() => tryLobby(), 1600);
  });

  // ---- кнопка в настройках ----
  const restart = $('#tour-restart');
  if (restart) {
    restart.addEventListener('click', async () => {
      const kind = inCall() ? 'call' : 'lobby';
      forgetSeen(kind === 'call' ? ['call'] : ['lobby', 'call']);
      if (settingsOpen()) closeAudioSettings();
      await sleep(reduceMotion() ? 0 : 300);
      start(kind, { force: true });
    });
  }

  if (typeof onLanguageChange === 'function') {
    onLanguageChange(() => { if (active && active.steps[active.index]) { renderStep(active.steps[active.index], active.index); positionNow(); } });
  }

  window.socialkaTour = { start, isActive: () => Boolean(active), version: TOUR_VERSION };
  setTimeout(() => tryLobby(), 1500);
})();
