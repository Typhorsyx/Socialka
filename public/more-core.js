// Кнопка «Ещё» на панели звонка: чистые помощники без DOM, чтобы их можно было проверить в Node (test/more-core.test.js).
// В браузере файл грузится обычным скриптом перед more.js.
'use strict';

// Порядок кнопок одинаков и в меню «Ещё», и на панели, если кнопку закрепили.
const MORE_ITEMS = ['react', 'hand', 'screen', 'camera'];
// Закрепить на панели можно реакции, руку и показ экрана. Камера всегда в меню.
const MORE_PINNABLE = ['react', 'hand', 'screen'];
const MORE_PIN_KEYS = { react: 'socialka-pin-react', hand: 'socialka-pin-hand', screen: 'socialka-pin-screen' };

// Выбор человека из хранилища. По умолчанию ничего не закреплено, всё лежит в «Ещё».
function morePinsFromStorage(read) {
  const pins = { react: false, hand: false, screen: false };
  for (const id of MORE_PINNABLE) {
    try { pins[id] = read(MORE_PIN_KEYS[id]) === '1'; } catch { pins[id] = false; }
  }
  return pins;
}

// Что остаётся в меню, а что уходит на панель.
function morePlaceItems(pins) {
  const pinned = (id) => MORE_PINNABLE.includes(id) && Boolean(pins) && pins[id] === true;
  return { bar: MORE_ITEMS.filter(pinned), menu: MORE_ITEMS.filter((id) => !pinned(id)) };
}

// Стрелки в открытом меню: по кругу, Home и End прыгают на края. Вернёт новый индекс или -1, если клавиша не наша.
function moreNextIndex(count, current, key) {
  if (!Number.isInteger(count) || count <= 0) return -1;
  if (key === 'Home') return 0;
  if (key === 'End') return count - 1;
  if (key === 'ArrowDown') return current < 0 ? 0 : (current + 1) % count;
  if (key === 'ArrowUp') return current < 0 ? count - 1 : (current - 1 + count) % count;
  return -1;
}

if (typeof module !== 'undefined' && module.exports) {
  module.exports = { MORE_ITEMS, MORE_PINNABLE, MORE_PIN_KEYS, morePinsFromStorage, morePlaceItems, moreNextIndex };
}
