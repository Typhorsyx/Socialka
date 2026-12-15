'use strict';
// Запуск: node --test test/theme-icon.test.js (иконка окна и трея Electron по выбранному стилю)
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');
const { THEMES, THEME_DEFAULT, normalizeTheme, themeIconPath } = require('../electron/theme-icon.js');
const publicThemes = require('../public/theme.js');

const ELECTRON_DIR = path.join(__dirname, '..', 'electron');

test('список стилей в Electron совпадает со списком на странице', () => {
  assert.deepStrictEqual(THEMES, publicThemes.THEMES);
  assert.strictEqual(THEME_DEFAULT, publicThemes.THEME_DEFAULT);
});

test('неизвестное значение даёт классическую иконку, путь не выходит из папки', () => {
  assert.strictEqual(normalizeTheme('../../evil'), 'classic');
  assert.strictEqual(normalizeTheme(undefined), 'classic');
  assert.strictEqual(themeIconPath('../../evil', ELECTRON_DIR), path.join(ELECTRON_DIR, 'icons', 'classic.ico'));
  assert.strictEqual(themeIconPath('mint', ELECTRON_DIR), path.join(ELECTRON_DIR, 'icons', 'mint.ico'));
});

test('для каждого стиля есть .ico со всеми размерами от 16 до 256', () => {
  for (const name of THEMES) {
    const buf = fs.readFileSync(themeIconPath(name, ELECTRON_DIR));
    assert.strictEqual(buf.readUInt16LE(0), 0);
    assert.strictEqual(buf.readUInt16LE(2), 1);
    const count = buf.readUInt16LE(4);
    const sizes = [];
    for (let i = 0; i < count; i += 1) sizes.push(buf[6 + i * 16] || 256);
    assert.deepStrictEqual(sizes, [16, 24, 32, 48, 64, 128, 256], name);
  }
});

test('main.js и preload.js подключены к смене иконки', () => {
  const main = fs.readFileSync(path.join(ELECTRON_DIR, 'main.js'), 'utf8');
  const preload = fs.readFileSync(path.join(ELECTRON_DIR, 'preload.js'), 'utf8');
  assert.ok(main.includes("ipcMain.on('socialka:theme'"));
  assert.ok(main.includes('setIcon(') && main.includes('setImage('));
  assert.ok(preload.includes("ipcRenderer.send('socialka:theme'"));
});
