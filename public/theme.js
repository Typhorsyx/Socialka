// Стили оформления (классика, закат, мята): выбор лежит в настройках и запоминается на устройстве.
// Файл грузится в <head> без defer, чтобы тема применилась до первой отрисовки и страница не мигала.
// Чистые функции проверяются в Node (test/theme.test.js).
'use strict';

const THEMES = ['classic', 'sunset', 'mint'];
const THEME_DEFAULT = 'classic';
const THEME_STORAGE_KEY = 'socialka-theme';
// Цвет верхней полосы браузера и системной панели для каждой темы.
const THEME_BAR_COLORS = { classic: '#15122b', sunset: '#251444', mint: '#0b2a31' };

function normalizeTheme(value) {
  return THEMES.includes(value) ? value : THEME_DEFAULT;
}

// Выбор из хранилища. Любая ошибка или неизвестное значение дают классическую тему.
function themeFromStorage(read) {
  try { return normalizeTheme(read(THEME_STORAGE_KEY)); } catch { return THEME_DEFAULT; }
}

function applyTheme(theme, doc) {
  const name = normalizeTheme(theme);
  const root = doc.documentElement;
  if (name === THEME_DEFAULT) root.removeAttribute('data-theme');
  else root.setAttribute('data-theme', name);
  const meta = doc.querySelector('meta[name="theme-color"]');
  if (meta) meta.setAttribute('content', THEME_BAR_COLORS[name]);
  return name;
}

function syncThemeControls(doc, theme) {
  for (const button of doc.querySelectorAll('[data-theme-option]')) {
    const selected = button.dataset.themeOption === theme;
    button.setAttribute('aria-checked', String(selected));
    button.classList.toggle('selected', selected);
  }
}

if (typeof document !== 'undefined') {
  let currentTheme = THEME_DEFAULT;
  const readStorage = (key) => localStorage.getItem(key);
  currentTheme = applyTheme(themeFromStorage(readStorage), document);

  const setTheme = (theme) => {
    currentTheme = applyTheme(theme, document);
    try { localStorage.setItem(THEME_STORAGE_KEY, currentTheme); } catch { /* Storage is optional. */ }
    syncThemeControls(document, currentTheme);
    window.dispatchEvent(new CustomEvent('socialka-theme', { detail: currentTheme }));
  };

  document.addEventListener('DOMContentLoaded', () => {
    syncThemeControls(document, currentTheme);
    for (const button of document.querySelectorAll('[data-theme-option]')) {
      button.addEventListener('click', () => setTheme(button.dataset.themeOption));
    }
  });
}

if (typeof module !== 'undefined') module.exports = { THEMES, THEME_DEFAULT, THEME_STORAGE_KEY, THEME_BAR_COLORS, normalizeTheme, themeFromStorage, applyTheme, syncThemeControls };
