'use strict';
// Запуск: node --test test/theme.test.js (стили оформления: классика, закат, мята)
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');
const { THEMES, THEME_DEFAULT, THEME_STORAGE_KEY, THEME_BAR_COLORS, normalizeTheme, themeFromStorage, applyTheme, syncThemeControls, themeIconHrefs } = require('../public/theme.js');

const read = (name) => fs.readFileSync(path.join(__dirname, '..', 'public', name), 'utf8');
const css = read('style.css');
const html = read('index.html');
const i18n = read('i18n.js');

function fakeDoc() {
  const attrs = {};
  const meta = { content: '', setAttribute(name, value) { if (name === 'content') this.content = value; } };
  const buttons = THEMES.map((name) => {
    const classes = new Set();
    return { dataset: { themeOption: name }, attrs: {}, classes, setAttribute(k, v) { this.attrs[k] = v; }, classList: { toggle: (c, on) => (on ? classes.add(c) : classes.delete(c)) } };
  });
  return {
    meta, buttons, attrs,
    documentElement: { setAttribute: (k, v) => { attrs[k] = v; }, removeAttribute: (k) => { delete attrs[k]; } },
    links: { icon: { href: '' }, apple: { href: '' } },
    querySelector(selector) {
      if (selector.includes('rel="icon"')) return { setAttribute: (k, v) => { this.links.icon.href = v; } };
      if (selector.includes('apple-touch-icon')) return { setAttribute: (k, v) => { this.links.apple.href = v; } };
      return meta;
    },
    querySelectorAll: () => buttons
  };
}

test('три стиля, по умолчанию классика', () => {
  assert.deepStrictEqual(THEMES, ['classic', 'sunset', 'mint']);
  assert.strictEqual(THEME_DEFAULT, 'classic');
  assert.strictEqual(normalizeTheme('sunset'), 'sunset');
  assert.strictEqual(normalizeTheme('hacker'), 'classic');
  assert.strictEqual(normalizeTheme(undefined), 'classic');
});

test('чтение из хранилища: мусор и ошибки дают классику', () => {
  assert.strictEqual(themeFromStorage((key) => (key === THEME_STORAGE_KEY ? 'mint' : null)), 'mint');
  assert.strictEqual(themeFromStorage(() => '<script>'), 'classic');
  assert.strictEqual(themeFromStorage(() => { throw new Error('no storage'); }), 'classic');
});

test('применение темы: атрибут, цвет полосы браузера, возврат к классике', () => {
  const doc = fakeDoc();
  assert.strictEqual(applyTheme('sunset', doc), 'sunset');
  assert.strictEqual(doc.attrs['data-theme'], 'sunset');
  assert.strictEqual(doc.meta.content, THEME_BAR_COLORS.sunset);
  applyTheme('mint', doc);
  assert.strictEqual(doc.attrs['data-theme'], 'mint');
  applyTheme('classic', doc);
  assert.ok(!('data-theme' in doc.attrs));
  assert.strictEqual(doc.meta.content, THEME_BAR_COLORS.classic);
});

test('кнопки выбора отмечают текущую тему', () => {
  const doc = fakeDoc();
  syncThemeControls(doc, 'mint');
  assert.deepStrictEqual(doc.buttons.map((b) => b.attrs['aria-checked']), ['false', 'false', 'true']);
  assert.ok(doc.buttons[2].classes.has('selected') && !doc.buttons[0].classes.has('selected'));
});

test('в CSS у каждой темы заданы все переменные цвета', () => {
  const rootBlock = css.slice(css.indexOf(':root {'), css.indexOf('}', css.indexOf(':root {')));
  const names = [...rootBlock.matchAll(/^\s*(--[\w-]+):/gm)].map((m) => m[1]);
  const required = ['--bg-1', '--bg-2', '--bg-3', '--text', '--accent', '--accent-2', '--accent-2-rgb', '--g1', '--g2', '--g3', '--glow-rgb', '--on-accent', '--glow-1', '--glow-2', '--glow-3', '--option-bg'];
  for (const name of required) assert.ok(names.includes(name), `классика: нет ${name}`);
  for (const theme of THEMES.filter((t) => t !== 'classic')) {
    const start = css.indexOf(`:root[data-theme="${theme}"] {`);
    assert.ok(start > 0, `нет блока темы ${theme}`);
    const block = css.slice(start, css.indexOf('}', start));
    for (const name of required) assert.ok(block.includes(`${name}:`), `${theme}: нет ${name}`);
  }
});

test('в CSS не осталось зашитых цветов акцента (иначе тема их не поменяет)', () => {
  const body = css.slice(css.indexOf('* { box-sizing: border-box; }'));
  assert.ok(!/rgba\(169, 155, 255/.test(body));
  assert.ok(!/rgba\(143, 180, 255/.test(body));
  assert.ok(!/#17143a/i.test(body));
});

test('страница: theme.js в head до app.js, кнопка на каждый стиль, переводы на месте', () => {
  assert.ok(html.indexOf('/theme.js') > 0 && html.indexOf('/theme.js') < html.indexOf('/app.js'));
  assert.ok(!/<script src="\/theme\.js"[^>]*defer/.test(html), 'theme.js должен грузиться без defer');
  for (const name of THEMES) assert.ok(html.includes(`data-theme-option="${name}"`), `нет кнопки ${name}`);
  for (const key of ['Style', 'Classic', 'Sunset', 'Mint']) assert.ok(i18n.includes(`'${key}':`), `нет перевода ${key}`);
});

test('иконка вкладки и iOS меняется вместе со стилем, файлы существуют', () => {
  assert.deepStrictEqual(themeIconHrefs('classic'), { favicon: '/icons/favicon-32.png', apple: '/icons/apple-touch-icon.png' });
  assert.deepStrictEqual(themeIconHrefs('sunset'), { favicon: '/icons/favicon-32-sunset.png', apple: '/icons/apple-touch-icon-sunset.png' });
  assert.deepStrictEqual(themeIconHrefs('нет такой'), themeIconHrefs('classic'));
  const doc = fakeDoc();
  applyTheme('mint', doc);
  assert.strictEqual(doc.links.icon.href, '/icons/favicon-32-mint.png');
  assert.strictEqual(doc.links.apple.href, '/icons/apple-touch-icon-mint.png');
  for (const name of THEMES) {
    const { favicon, apple } = themeIconHrefs(name);
    for (const href of [favicon, apple]) assert.ok(fs.existsSync(path.join(__dirname, '..', 'public', href)), `нет файла ${href}`);
  }
});

test('PNG-иконки: нужные размеры у каждой', () => {
  const size = (file) => { const b = fs.readFileSync(path.join(__dirname, '..', 'public', 'icons', file)); return [b.readUInt32BE(16), b.readUInt32BE(20)]; };
  assert.deepStrictEqual(size('icon-192.png'), [192, 192]);
  assert.deepStrictEqual(size('icon-512.png'), [512, 512]);
  assert.deepStrictEqual(size('icon-maskable-512.png'), [512, 512]);
  assert.deepStrictEqual(size('apple-touch-icon.png'), [180, 180]);
  for (const name of ['sunset', 'mint']) assert.deepStrictEqual(size(`icon-${name}-512.png`), [512, 512]);
  for (const name of THEMES) assert.deepStrictEqual(size(name === 'classic' ? 'favicon-32.png' : `favicon-32-${name}.png`), [32, 32]);
});
