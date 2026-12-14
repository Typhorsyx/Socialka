// Экран звонка: широкая раскладка на ноутбуке, код комнаты (его можно скрыть и показать) и сворачиваемая карточка приглашения.
'use strict';

(() => {
  const $ = (selector) => document.querySelector(selector);
  const shell = $('.app-shell');
  const callScreen = $('#call-screen');
  const codeButton = $('#active-room');
  const codeToggle = $('#room-code-toggle');
  const inviteCard = $('#call-invite-card');
  const inviteToggle = $('#invite-toggle');
  const participantsList = $('#participants-list');
  if (!shell || !callScreen || !codeButton || !codeToggle || !inviteCard || !inviteToggle || !participantsList) return;

  const CODE_KEY = 'socialka-code-visible';
  const readStorage = (key) => { try { return localStorage.getItem(key); } catch { return null; } };
  const writeStorage = (key, value) => { try { localStorage.setItem(key, value); } catch { /* Storage is optional. */ } };

  // ---- широкая раскладка: класс на оболочке, пока человек в комнате ----
  function syncCall() {
    const inCall = !callScreen.hidden;
    shell.classList.toggle('in-call', inCall);
    if (!inCall) { // вышли из комнаты: в следующей карточка снова развёрнута, а код скрыт или показан по сохранённому выбору
      manualInvite = false;
      setInviteCollapsed(false);
    }
  }

  // ---- код комнаты: по умолчанию скрыт (чтобы не засветить его в показе экрана), касание показывает, повторное копирует ----
  let codeVisible = readStorage(CODE_KEY) === '1';
  function renderCode() {
    codeButton.classList.toggle('is-hidden', !codeVisible);
    codeToggle.classList.toggle('is-on', codeVisible);
    codeToggle.setAttribute('aria-pressed', String(codeVisible));
    codeToggle.setAttribute('aria-label', t(codeVisible ? 'Hide room code' : 'Show room code'));
    codeButton.setAttribute('aria-label', codeVisible ? t('Copy code') : t('Show room code'));
  }
  function setCodeVisible(visible) {
    codeVisible = visible;
    writeStorage(CODE_KEY, visible ? '1' : '0');
    renderCode();
  }
  codeToggle.addEventListener('click', () => setCodeVisible(!codeVisible));
  codeButton.addEventListener('click', () => {
    if (!codeVisible) { setCodeVisible(true); return; }
    if (typeof copyRoomText === 'function' && typeof roomCode === 'string' && roomCode) void copyRoomText(roomCode, codeButton, t('Room code copied.'));
  });

  // ---- карточка приглашения: сама сворачивается, когда в комнате появился кто-то ещё; вручную можно открыть и закрыть ----
  let manualInvite = false;
  function setInviteCollapsed(collapsed) {
    inviteCard.classList.toggle('is-collapsed', collapsed);
    inviteToggle.setAttribute('aria-expanded', String(!collapsed));
    inviteToggle.setAttribute('aria-label', t(collapsed ? 'Show invite options' : 'Hide invite options'));
  }
  function autoInvite() {
    if (manualInvite) return;
    setInviteCollapsed(participantsList.querySelectorAll('.participant-card').length >= 2);
  }
  inviteToggle.addEventListener('click', () => {
    manualInvite = true;
    setInviteCollapsed(!inviteCard.classList.contains('is-collapsed'));
  });
  new MutationObserver(autoInvite).observe(participantsList, { childList: true });
  new MutationObserver(syncCall).observe(callScreen, { attributes: true, attributeFilter: ['hidden'] });

  if (typeof onLanguageChange === 'function') onLanguageChange(() => { renderCode(); setInviteCollapsed(inviteCard.classList.contains('is-collapsed')); });
  renderCode();
  syncCall();
})();
