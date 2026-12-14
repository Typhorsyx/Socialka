// A key that opens the chat during a call (default Enter, can be changed in Settings > Hotkeys).
// Works only while the app window is active and no text field has focus, so normal typing is never affected.
'use strict';

(() => {
  const STORAGE_KEY = 'socialka-chat-key';
  const DEFAULT_CODE = 'Enter';
  const button = document.getElementById('chat-key-button');
  const resetButton = document.getElementById('chat-key-reset');
  const callScreen = document.getElementById('call-screen');
  if (!button || !resetButton || !callScreen) return;

  const VALID = /^(Enter|Key[A-Z]|Digit[0-9]|F([1-9]|1[0-2])|Backquote|Slash|Quote|Semicolon)$/;
  const read = () => { try { const value = localStorage.getItem(STORAGE_KEY); return VALID.test(value || '') ? value : DEFAULT_CODE; } catch { return DEFAULT_CODE; } };
  const write = (code) => { try { if (code === DEFAULT_CODE) localStorage.removeItem(STORAGE_KEY); else localStorage.setItem(STORAGE_KEY, code); } catch { /* storage unavailable: the key resets next time */ } };
  const label = (code) => {
    if (code === 'Enter') return 'Enter';
    if (/^Key[A-Z]$/.test(code)) return code.slice(3);
    if (/^Digit[0-9]$/.test(code)) return code.slice(5);
    return ({ Backquote: '`', Slash: '/', Quote: "'", Semicolon: ';' })[code] || code;
  };

  let code = read();
  let capturing = false;

  function render() {
    button.classList.toggle('capturing', capturing);
    button.textContent = capturing ? t('Press the keys…') : label(code);
    resetButton.hidden = code === DEFAULT_CODE;
  }

  const isTyping = (target) => Boolean(target?.closest?.('input, textarea, select, button, a, [contenteditable="true"], [role="dialog"] .settings-sheet'));

  document.addEventListener('keydown', (event) => {
    if (capturing) {
      if (['ControlLeft', 'ControlRight', 'ShiftLeft', 'ShiftRight', 'AltLeft', 'AltRight', 'MetaLeft', 'MetaRight'].includes(event.code)) return;
      event.preventDefault();
      event.stopPropagation();
      capturing = false;
      if (event.code !== 'Escape' && VALID.test(event.code)) { code = event.code; write(code); }
      render();
      return;
    }
    if (event.code !== code || event.ctrlKey || event.altKey || event.metaKey || event.repeat || event.isComposing) return;
    if (callScreen.hidden || typeof chatIsOpen !== 'function' || chatIsOpen() || isTyping(event.target)) return;
    if (document.querySelector('.settings-overlay:not([hidden])')) return;
    event.preventDefault();
    chatOpen();
  }, true);

  button.addEventListener('click', () => { capturing = !capturing; render(); });
  resetButton.addEventListener('click', () => { code = DEFAULT_CODE; write(code); capturing = false; render(); });
  document.addEventListener('click', (event) => { if (capturing && event.target !== button) { capturing = false; render(); } });
  render();
})();
