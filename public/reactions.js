// Реакции: кнопка открывает сетку эмодзи, выбранная всплывает у всех на экране со своей анимацией (без чата и без хранения).
// Сервер только пересылает значок из общего списка (reactions-core.js), показ целиком на клиенте.
'use strict';

(() => {
  const $ = (selector) => document.querySelector(selector);
  const callScreen = $('#call-screen');
  const button = $('#react-button');
  const picker = $('#reaction-picker');
  const grid = $('#reaction-grid');
  const showInput = $('#reactions-show');
  if (!callScreen || !button || !picker || !grid) return;

  const OFF_KEY = 'socialka-reactions-off';
  const MAX_FLOATING = 24;
  const SEND_GAP_MS = 250;
  const readStorage = (key) => { try { return localStorage.getItem(key); } catch { return null; } };
  const writeStorage = (key, value) => { try { localStorage.setItem(key, value); } catch { /* Storage is optional. */ } };

  let showOthers = readStorage(OFF_KEY) !== '1';
  let lastSent = 0;

  const layer = document.createElement('div');
  layer.className = 'reaction-layer';
  layer.setAttribute('aria-hidden', 'true');
  document.body.append(layer);

  // ---- сетка выбора ----
  for (const item of REACTIONS) {
    const choice = document.createElement('button');
    choice.type = 'button';
    choice.className = 'reaction-choice';
    choice.textContent = item.emoji;
    choice.dataset.emoji = item.emoji;
    grid.append(choice);
  }
  const choices = () => Array.from(grid.children);
  const isOpen = () => !picker.hidden;

  function close(restoreFocus) {
    if (picker.hidden) return;
    picker.hidden = true;
    button.setAttribute('aria-expanded', 'false');
    if (restoreFocus) {
      // Кнопка может лежать в закрытом меню «Ещё»: тогда фокус возвращаем на «Ещё».
      (button.offsetParent ? button : $('#more-button'))?.focus({ preventScroll: true });
    }
  }
  function open(focusFirst) {
    if (!picker.hidden) return;
    picker.hidden = false;
    button.setAttribute('aria-expanded', 'true');
    if (focusFirst) choices()[0]?.focus({ preventScroll: true });
  }

  button.addEventListener('click', (event) => { if (isOpen()) close(false); else open(event.detail === 0); });
  grid.addEventListener('click', (event) => {
    const choice = event.target.closest('.reaction-choice');
    if (!choice) return;
    send1(choice.dataset.emoji);
    close(true);
  });
  document.addEventListener('pointerdown', (event) => {
    if (isOpen() && !picker.contains(event.target) && !button.contains(event.target)) close(false);
  }, true);
  document.addEventListener('focusin', (event) => {
    if (isOpen() && !picker.contains(event.target) && !button.contains(event.target)) close(false);
  });
  document.addEventListener('keydown', (event) => {
    if (!isOpen()) return;
    if (event.key === 'Escape') { event.preventDefault(); event.stopPropagation(); close(true); return; }
    if (!picker.contains(event.target)) return;
    const list = choices();
    const next = reactionGridIndex(list.length, list.indexOf(document.activeElement), event.key);
    if (next >= 0) { event.preventDefault(); list[next].focus({ preventScroll: true }); }
  }, true);
  new MutationObserver(() => { if (callScreen.hidden) { close(false); layer.replaceChildren(); } }).observe(callScreen, { attributes: true, attributeFilter: ['hidden'] });

  // ---- отправка и показ ----
  function send1(emoji) {
    if (!reactionIsAllowed(emoji) || typeof localPeerId !== 'string' || !participants.get(localPeerId)) return;
    const now = Date.now();
    if (now - lastSent < SEND_GAP_MS) return;
    lastSent = now;
    send({ type: 'reaction', emoji });
    float(emoji, t('You'));
  }

  function float(emoji, name) {
    const item = document.createElement('div');
    item.className = 'reaction-float';
    item.style.setProperty('--x', `${12 + Math.random() * 70}%`);
    item.style.setProperty('--drift', `${Math.round((Math.random() - 0.5) * 90)}px`);
    const icon = document.createElement('span');
    icon.className = 'reaction-emoji';
    icon.dataset.anim = reactionAnimation(emoji);
    icon.textContent = emoji;
    const label = document.createElement('span');
    label.className = 'reaction-name';
    label.textContent = name;
    item.append(icon, label);
    item.addEventListener('animationend', (event) => { if (event.target === item) item.remove(); });
    while (layer.children.length >= MAX_FLOATING) layer.firstChild.remove();
    layer.append(item);
  }

  window.reactionApplyPeer = function reactionApplyPeer(peerId, emoji) {
    if (!showOthers || !reactionIsAllowed(emoji)) return;
    const peer = participants.get(peerId);
    if (!peer || peer.isLocal) return;
    float(emoji, peer.name);
  };

  if (showInput) {
    showInput.checked = showOthers;
    showInput.addEventListener('change', () => {
      showOthers = showInput.checked;
      writeStorage(OFF_KEY, showOthers ? '0' : '1');
      if (!showOthers) layer.replaceChildren();
    });
  }
})();
