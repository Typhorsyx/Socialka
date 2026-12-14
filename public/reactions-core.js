// Реакции: список эмодзи и их анимации, без DOM, чтобы это можно было проверить в Node (test/reactions.test.js).
// Тот же список читает сервер (пропускает только эти эмодзи), а в браузере файл грузится обычным скриптом перед reactions.js.
'use strict';

// anim: имя CSS-анимации самого значка (см. .reaction-emoji[data-anim] в style.css).
const REACTIONS = [
  { emoji: '👍', anim: 'bounce' }, { emoji: '👎', anim: 'sway' }, { emoji: '❤️', anim: 'pulse' },
  { emoji: '😂', anim: 'shake' }, { emoji: '😮', anim: 'pop' }, { emoji: '😢', anim: 'sway' },
  { emoji: '😡', anim: 'pop' }, { emoji: '😍', anim: 'pulse' }, { emoji: '🤔', anim: 'sway' },
  { emoji: '😴', anim: 'sway' }, { emoji: '😎', anim: 'bounce' }, { emoji: '🥳', anim: 'spin' },
  { emoji: '🤯', anim: 'shake' }, { emoji: '😅', anim: 'shake' }, { emoji: '😬', anim: 'shake' },
  { emoji: '🙄', anim: 'sway' }, { emoji: '👏', anim: 'clap' }, { emoji: '🙌', anim: 'bounce' },
  { emoji: '🙏', anim: 'sway' }, { emoji: '👋', anim: 'wave' }, { emoji: '🤝', anim: 'bounce' },
  { emoji: '💪', anim: 'pulse' }, { emoji: '🔥', anim: 'flicker' }, { emoji: '🎉', anim: 'spin' },
  { emoji: '💯', anim: 'pulse' }, { emoji: '✨', anim: 'twinkle' }
];
const REACTION_COLUMNS = 6;

function reactionIsAllowed(emoji) {
  return typeof emoji === 'string' && REACTIONS.some((item) => item.emoji === emoji);
}

function reactionAnimation(emoji) {
  return REACTIONS.find((item) => item.emoji === emoji)?.anim || 'bounce';
}

// Стрелки в сетке выбора: влево и вправо по одному, вверх и вниз на строку, Home и End на края. Вернёт новый индекс или -1.
function reactionGridIndex(count, current, key, columns = REACTION_COLUMNS) {
  if (!Number.isInteger(count) || count <= 0) return -1;
  const at = current < 0 ? 0 : current;
  if (key === 'Home') return 0;
  if (key === 'End') return count - 1;
  if (key === 'ArrowRight') return Math.min(count - 1, at + 1);
  if (key === 'ArrowLeft') return Math.max(0, at - 1);
  if (key === 'ArrowDown') return at + columns < count ? at + columns : at;
  if (key === 'ArrowUp') return at - columns >= 0 ? at - columns : at;
  return -1;
}

if (typeof module !== 'undefined' && module.exports) {
  module.exports = { REACTIONS, REACTION_COLUMNS, reactionIsAllowed, reactionAnimation, reactionGridIndex };
}
