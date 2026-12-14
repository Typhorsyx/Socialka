// Кнопка «Ещё» (три точки) на панели звонка. В меню лежат рука, показ экрана и камера, чтобы панель оставалась спокойной.
// Руку и показ экрана можно закрепить на панели в настройках, камера всегда остаётся в меню.
// Сами кнопки живут в screen.js, camera.js и hand.js: здесь они только переезжают между панелью и меню.
'use strict';

(() => {
  const $ = (selector) => document.querySelector(selector);
  const callScreen = $('#call-screen');
  const pinnedSlot = $('#call-pinned');
  const wrap = $('#more-wrap');
  const moreButton = $('#more-button');
  const menu = $('#more-menu');
  if (!callScreen || !pinnedSlot || !wrap || !moreButton || !menu) return;

  const buttons = { react: $('#react-button'), hand: $('#hand-button'), screen: $('#screen-share-button'), camera: $('#camera-button') };
  const pinInputs = { react: $('#pin-react'), hand: $('#pin-hand'), screen: $('#pin-screen') };
  const pinScreenRow = $('#pin-screen-row');
  const readStorage = (key) => { try { return localStorage.getItem(key); } catch { return null; } };
  const writeStorage = (key, value) => { try { localStorage.setItem(key, value); } catch { /* Storage is optional. */ } };

  let pins = morePinsFromStorage(readStorage);

  const menuItems = () => Array.from(menu.querySelectorAll(':scope > button')).filter((button) => !button.hidden);
  const isOpen = () => !menu.hidden;

  function close(restoreFocus) {
    if (menu.hidden) return;
    menu.hidden = true;
    moreButton.setAttribute('aria-expanded', 'false');
    if (restoreFocus) moreButton.focus({ preventScroll: true });
  }

  function open(focusItem) {
    if (wrap.hidden || !menuItems().length) return false;
    if (menu.hidden) {
      menu.hidden = false;
      moreButton.setAttribute('aria-expanded', 'true');
    }
    if (focusItem === 'first') menuItems()[0]?.focus({ preventScroll: true });
    if (focusItem === 'last') menuItems().at(-1)?.focus({ preventScroll: true });
    return true;
  }

  // Прячем «Ещё», когда в меню нечего показывать, и ставим точку, если что-то из меню сейчас включено.
  function refresh() {
    const items = menuItems();
    wrap.hidden = items.length === 0;
    if (!items.length) close(false);
    moreButton.classList.toggle('has-active', items.some((button) => button.matches('.is-sharing, .is-on, .is-raised')));
    if (pinScreenRow) {
      const canShare = typeof screenCanShare === 'function' ? screenCanShare() : !buttons.screen?.hidden;
      pinScreenRow.hidden = !canShare;
    }
  }

  function place() {
    const layout = morePlaceItems(pins);
    for (const id of MORE_ITEMS) {
      const button = buttons[id];
      if (button) (layout.bar.includes(id) ? pinnedSlot : menu).append(button);
    }
    for (const id of MORE_PINNABLE) if (pinInputs[id]) pinInputs[id].checked = pins[id];
    refresh();
  }

  for (const id of MORE_PINNABLE) {
    pinInputs[id]?.addEventListener('change', () => {
      pins = { ...pins, [id]: pinInputs[id].checked };
      writeStorage(MORE_PIN_KEYS[id], pins[id] ? '1' : '0');
      close(false);
      place();
    });
  }

  moreButton.addEventListener('click', (event) => {
    if (isOpen()) close(false);
    else open(event.detail === 0 ? 'first' : null); // с клавиатуры сразу переходим к первому пункту
  });

  menu.addEventListener('click', (event) => {
    if (!event.target.closest('button')) return;
    close(false);
    // Кнопка спряталась вместе с меню: возвращаем фокус на «Ещё», если его больше никто не забрал (например, окно камеры).
    // Если открылась сетка реакций, фокус не трогаем: иначе reactions.js увидит focusin на «Ещё» и сразу закроет сетку.
    setTimeout(() => {
      if (document.querySelector('#reaction-picker:not([hidden])')) return;
      if (!document.activeElement || document.activeElement === document.body) moreButton.focus({ preventScroll: true });
    }, 80);
  });

  document.addEventListener('pointerdown', (event) => { if (isOpen() && !wrap.contains(event.target)) close(false); }, true);
  document.addEventListener('focusin', (event) => { if (isOpen() && !wrap.contains(event.target)) close(false); });
  document.addEventListener('keydown', (event) => {
    if (isOpen() && event.key === 'Escape') { event.preventDefault(); event.stopPropagation(); close(true); return; }
    if (!wrap.contains(event.target)) return;
    if (event.target === moreButton && (event.key === 'ArrowUp' || event.key === 'ArrowDown')) {
      event.preventDefault();
      open(event.key === 'ArrowUp' ? 'last' : 'first');
      return;
    }
    if (!isOpen() || !menu.contains(event.target)) return;
    const items = menuItems();
    const next = moreNextIndex(items.length, items.indexOf(document.activeElement), event.key);
    if (next >= 0) { event.preventDefault(); items[next].focus({ preventScroll: true }); }
  }, true);

  // Меню закрываем при выходе из комнаты; точку и пустое меню пересчитываем, когда кнопки меняют состояние.
  new MutationObserver(() => { if (callScreen.hidden) close(false); }).observe(callScreen, { attributes: true, attributeFilter: ['hidden'] });
  const watcher = new MutationObserver(refresh);
  watcher.observe(menu, { subtree: true, childList: true, attributes: true, attributeFilter: ['hidden', 'class'] });
  watcher.observe(pinnedSlot, { subtree: true, childList: true, attributes: true, attributeFilter: ['hidden'] });

  // Экскурсия открывает меню, чтобы показать кнопки внутри.
  window.socialkaMore = { open: () => open(null), close: () => close(false) };

  place();
})();
