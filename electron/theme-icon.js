'use strict';
// Иконка окна и трея зависит от выбранного в приложении стиля (классика, закат, мята).
// Чистые помощники без Electron, чтобы их можно было проверить в Node (test/theme-icon.test.js).
const path = require('node:path');

const THEMES = ['classic', 'sunset', 'mint'];
const THEME_DEFAULT = 'classic';

function normalizeTheme(value) {
  return THEMES.includes(value) ? value : THEME_DEFAULT;
}

// Путь к .ico для стиля. Любое неизвестное значение даёт классическую иконку.
function themeIconPath(theme, dir) {
  return path.join(dir, 'icons', `${normalizeTheme(theme)}.ico`);
}

module.exports = { THEMES, THEME_DEFAULT, normalizeTheme, themeIconPath };
