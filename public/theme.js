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

// Иконка вкладки и иконка «на экран Домой» (iOS) по стилю. У классики файлы без суффикса.
function themeIconHrefs(theme) {
  const suffix = normalizeTheme(theme) === THEME_DEFAULT ? '' : `-${normalizeTheme(theme)}`;
  return { favicon: `/icons/favicon-32${suffix}.png`, apple: `/icons/apple-touch-icon${suffix}.png` };
}

function applyTheme(theme, doc) {
  const name = normalizeTheme(theme);
  const root = doc.documentElement;
  if (name === THEME_DEFAULT) root.removeAttribute('data-theme');
  else root.setAttribute('data-theme', name);
  const meta = doc.querySelector('meta[name="theme-color"]');
  if (meta) meta.setAttribute('content', THEME_BAR_COLORS[name]);
  const hrefs = themeIconHrefs(name);
  doc.querySelector('link[rel="icon"]')?.setAttribute('href', hrefs.favicon);
  doc.querySelector('link[rel="apple-touch-icon"]')?.setAttribute('href', hrefs.apple);
  return name;
}

function syncThemeControls(doc, theme) {
  for (const button of doc.querySelectorAll('[data-theme-option]')) {
    const selected = button.dataset.themeOption === theme;
    button.setAttribute('aria-checked', String(selected));
    button.classList.toggle('selected', selected);
  }
}

// Иконка на рабочем столе Android: в приложении-обёртке есть плагин AppIcon (AppIconPlugin.java).
function nativeAppIcon(win) {
  try { return win?.Capacitor?.isNativePlatform?.() ? win.Capacitor.Plugins?.AppIcon || null : null; } catch { return null; }
}

if (typeof document !== 'undefined') {
  let currentTheme = THEME_DEFAULT;
  const readStorage = (key) => localStorage.getItem(key);
  currentTheme = applyTheme(themeFromStorage(readStorage), document);

  const setTheme = (theme) => {
    currentTheme = applyTheme(theme, document);
    try { localStorage.setItem(THEME_STORAGE_KEY, currentTheme); } catch { /* Storage is optional. */ }
    syncThemeControls(document, currentTheme);
    window.socialkaDesktop?.setTheme?.(currentTheme);
    void nativeAppIcon(window)?.setIcon?.({ theme: currentTheme }).catch?.(() => {});
    window.dispatchEvent(new CustomEvent('socialka-theme', { detail: currentTheme }));
  };

  document.addEventListener('DOMContentLoaded', () => {
    syncThemeControls(document, currentTheme);
    window.socialkaDesktop?.setTheme?.(currentTheme);
    const iconPlugin = nativeAppIcon(window);
    const iconHint = document.getElementById('theme-icon-hint');
    if (iconHint && iconPlugin) iconHint.hidden = false;
    // Если стиль выбран раньше, чем приложение получило смену иконки, подтягиваем иконку (плагин ничего не делает, если она уже нужная).
    void iconPlugin?.setIcon?.({ theme: currentTheme }).catch?.(() => {});
    for (const button of document.querySelectorAll('[data-theme-option]')) {
      button.addEventListener('click', () => setTheme(button.dataset.themeOption));
    }
  });
}

if (typeof module !== 'undefined') module.exports = { THEMES, THEME_DEFAULT, THEME_STORAGE_KEY, THEME_BAR_COLORS, normalizeTheme, themeFromStorage, applyTheme, syncThemeControls, themeIconHrefs, nativeAppIcon };
