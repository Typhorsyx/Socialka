// Горячие клавиши в настройках (десктоп) и push-to-talk.
// - Комбинация «микрофон вкл/выкл» глобальная: её хранит и регистрирует приложение Electron (работает при свёрнутом окне).
// - Push-to-talk простой: слушает клавишу, пока окно Socialka в фокусе. Windows не сообщает приложению
//   об отпускании глобальной клавиши, поэтому в играх (когда окно не в фокусе) он не сработает.
// Чистая логика клавиш лежит в hotkeys-core.js (проверяется в test/hotkeys-core.test.js).
'use strict';

(() => {
  const PTT_ENABLED_KEY = 'socialka-ptt-enabled';
  const PTT_CODE_KEY = 'socialka-ptt-code';
  const PTT_DEFAULT_CODE = 'KeyV';

  const group = document.querySelector('#settings-hotkeys-group');
  if (!group) return;

  const desktop = isDesktopApp();
  const hasPointer = !isNativeApp() && window.matchMedia && window.matchMedia('(pointer: fine)').matches;
  if (!desktop && !hasPointer) return; // на телефонах горячих клавиш нет

  const muteRow = document.querySelector('#mute-hotkey-row');
  const muteButton = document.querySelector('#mute-hotkey-button');
  const muteReset = document.querySelector('#mute-hotkey-reset');
  const pttCheckbox = document.querySelector('#ptt-enabled');
  const pttRow = document.querySelector('#ptt-key-row');
  const pttButton = document.querySelector('#ptt-key-button');
  const statusLine = document.querySelector('#hotkeys-status');

  let muteAccelerator = HOTKEY_DEFAULT_MUTE;
  let pttEnabled = false;
  let pttCode = PTT_DEFAULT_CODE;
  let pttHeld = false;
  let capturing = ''; // '' | 'mute' | 'ptt'
  let statusTimer = null;

  group.hidden = false;

  function readStorage(key) {
    try { return localStorage.getItem(key); } catch { return null; }
  }
  function writeStorage(key, value) {
    try { localStorage.setItem(key, value); } catch { /* Storage is optional. */ }
  }

  function showStatus(message) {
    statusLine.textContent = message || '';
    clearTimeout(statusTimer);
    if (message) statusTimer = setTimeout(() => { statusLine.textContent = ''; }, 5000);
  }

  function render() {
    muteButton.classList.toggle('capturing', capturing === 'mute');
    muteButton.textContent = capturing === 'mute' ? t('Press the keys…') : (hotkeyFormatAccelerator(muteAccelerator) || '—');
    muteReset.hidden = muteAccelerator === HOTKEY_DEFAULT_MUTE;
    pttCheckbox.checked = pttEnabled;
    pttButton.classList.toggle('capturing', capturing === 'ptt');
    pttButton.textContent = capturing === 'ptt' ? t('Press a key…') : (pttFormatCode(pttCode) || '—');
    pttRow.setAttribute('aria-disabled', String(!pttEnabled));
    pttButton.disabled = !pttEnabled;
  }

  function stopCapture() {
    capturing = '';
    render();
  }

  // ---- push-to-talk ----

  function inCall() { return Boolean(localStream); }

  // В режиме push-to-talk микрофон выключен, пока клавиша не зажата.
  function applyPttState() {
    if (!pttEnabled || !inCall()) return;
    setMicrophoneMuted(!pttHeld);
  }

  function releasePtt() {
    if (!pttHeld) return;
    pttHeld = false;
    if (pttEnabled && inCall()) setMicrophoneMuted(true);
  }

  function isTypingTarget(target) {
    return Boolean(target && target.closest && target.closest('input, textarea, select, [contenteditable="true"]'));
  }

  // Когда человек печатает в поле (чат, имя), обычные клавиши не должны включать микрофон; Ctrl/Shift/Alt и F-клавиши можно.
  function pttAllowedWhileTyping(code) {
    return /^(F[0-9]+|(Control|Shift|Alt)(Left|Right)|CapsLock)$/.test(code);
  }

  window.addEventListener('keydown', (event) => {
    if (capturing || !pttEnabled || !inCall() || event.code !== pttCode) return;
    if (isTypingTarget(event.target) && !pttAllowedWhileTyping(event.code)) return;
    event.preventDefault();
    if (event.repeat || pttHeld) return;
    pttHeld = true;
    setMicrophoneMuted(false);
  }, true);

  window.addEventListener('keyup', (event) => {
    if (event.code !== pttCode || !pttHeld) return;
    event.preventDefault();
    releasePtt();
  }, true);

  // Окно потеряло фокус: отпускание клавиши мы уже не увидим, поэтому микрофон выключаем сразу.
  window.addEventListener('blur', releasePtt);
  document.addEventListener('visibilitychange', () => { if (document.hidden) releasePtt(); });

  // Вход в комнату (и повторное подключение): в режиме push-to-talk сразу выключаем микрофон.
  window.addEventListener('socialka-room', () => { if (pttEnabled && inCall() && !pttHeld) setMicrophoneMuted(true); });

  pttCheckbox.addEventListener('change', () => {
    pttEnabled = pttCheckbox.checked;
    writeStorage(PTT_ENABLED_KEY, pttEnabled ? '1' : '0');
    pttHeld = false;
    if (inCall()) setMicrophoneMuted(pttEnabled); // включили: микрофон выключен до нажатия; выключили: снова включён
    render();
  });

  // ---- запись новой комбинации ----

  function startCapture(kind) {
    capturing = kind;
    showStatus('');
    render();
  }

  async function saveMuteAccelerator(accelerator) {
    let result = null;
    try { result = await window.socialkaDesktop.setMuteHotkey(accelerator); } catch { result = null; }
    if (result && result.ok) {
      muteAccelerator = result.accelerator;
      showStatus('');
    } else if (result && result.error === 'busy') {
      showStatus(t('This combination is used by another program.'));
    } else {
      showStatus(t('Could not save the hotkey.'));
    }
    render();
  }

  window.addEventListener('keydown', (event) => {
    if (!capturing) return;
    event.preventDefault();
    event.stopPropagation();
    if (event.code === 'Escape') { stopCapture(); return; }
    if (['ControlLeft', 'ControlRight', 'ShiftLeft', 'ShiftRight', 'AltLeft', 'AltRight', 'MetaLeft', 'MetaRight'].includes(event.code) && capturing === 'mute') return; // ждём основную клавишу
    if (capturing === 'mute') {
      const accelerator = hotkeyAcceleratorFromEvent(event);
      if (!accelerator) {
        showStatus(hotkeyKeyFromCode(event.code) ? t('Add Ctrl, Alt or Shift to the key.') : t('This key cannot be used.'));
        return;
      }
      stopCapture();
      void saveMuteAccelerator(accelerator);
      return;
    }
    if (!pttIsValidCode(event.code)) { showStatus(t('This key cannot be used.')); return; }
    pttCode = event.code;
    writeStorage(PTT_CODE_KEY, pttCode);
    showStatus('');
    stopCapture();
  }, true);

  // Любое другое действие мышью отменяет запись.
  document.addEventListener('mousedown', (event) => {
    if (capturing && event.target !== muteButton && event.target !== pttButton) stopCapture();
  });
  window.addEventListener('blur', () => { if (capturing) stopCapture(); });

  muteButton.addEventListener('click', () => startCapture(capturing === 'mute' ? '' : 'mute'));
  pttButton.addEventListener('click', () => startCapture(capturing === 'ptt' ? '' : 'ptt'));
  muteReset.addEventListener('click', () => { void saveMuteAccelerator(HOTKEY_DEFAULT_MUTE); });

  // ---- старт ----

  pttEnabled = readStorage(PTT_ENABLED_KEY) === '1';
  const savedCode = readStorage(PTT_CODE_KEY);
  if (pttIsValidCode(savedCode)) pttCode = savedCode;

  if (desktop && typeof window.socialkaDesktop.getMuteHotkey === 'function') {
    muteRow.hidden = false; // старый .exe без этой функции показывает только push-to-talk
    window.socialkaDesktop.getMuteHotkey().then((info) => {
      if (info && hotkeyIsValidAccelerator(info.accelerator)) muteAccelerator = info.accelerator;
      render();
    }).catch(() => {});
  }

  if (typeof onLanguageChange === 'function') onLanguageChange(render);
  render();
})();
