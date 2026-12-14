'use strict';
// Запуск: node --test test/more-ui.test.js (разметка кнопки «Ещё», настройки, перевод и экскурсия не разъезжаются)
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');

const read = (name) => fs.readFileSync(path.join(__dirname, '..', 'public', name), 'utf8');
const html = read('index.html');
const i18n = read('i18n.js');

test('в меню «Ещё» лежат рука, показ экрана и камера, «Ещё» стоит на панели звонка', () => {
  const bar = html.slice(html.indexOf('<div class="call-bar">'), html.indexOf('</section>', html.indexOf('<div class="call-bar">')));
  const menu = bar.slice(bar.indexOf('id="more-menu"'), bar.indexOf('id="mute-button"'));
  for (const id of ['react-button', 'hand-button', 'screen-share-button', 'camera-button']) assert.ok(menu.includes(`id="${id}"`), `${id} в меню`);
  assert.ok(bar.includes('id="more-button"') && bar.includes('aria-haspopup="menu"') && bar.includes('aria-expanded="false"'));
  assert.ok(bar.includes('id="call-pinned"'), 'место для закреплённых кнопок');
  assert.ok(bar.indexOf('id="chat-open"') < bar.indexOf('id="more-button"') && bar.indexOf('id="more-button"') < bar.indexOf('id="mute-button"'));
});

test('настройки: закрепить можно руку и показ экрана, у камеры такого флажка нет', () => {
  assert.ok(html.includes('id="pin-react"') && html.includes('id="pin-hand"') && html.includes('id="pin-screen"'));
  assert.ok(!html.includes('id="pin-camera"'));
});

test('скрипты подключены в правильном порядке', () => {
  const at = (name) => html.indexOf(`/${name}"`);
  assert.ok(at('more-core.js') > 0 && at('more-core.js') < at('more.js'));
  assert.ok(at('hand.js') > at('app.js') && at('hand.js') < at('more.js'));
  assert.ok(at('more.js') > at('screen.js') && at('more.js') > at('camera.js'));
});

test('новые подписи переведены на украинский', () => {
  const keys = ['More', 'Raise hand', 'Lower hand', 'Hand raised', '{name} raised a hand', 'Call bar', 'Raise hand button on the call bar', 'Share screen button on the call bar',
    'By default these buttons are in the “More” menu. The camera button always stays there.', 'The “More” menu', 'Raise your hand', 'Reactions', 'Reactions button on the call bar', 'Show reactions from other people'];
  for (const key of keys) assert.ok(i18n.includes(`'${key}': '`), `нет перевода: ${key}`);
});

test('старые классы раскладки больше не нужны и не используются', () => {
  for (const name of ['screen.js', 'camera.js', 'style.css']) assert.ok(!/has-share|has-camera/.test(read(name)), name);
});

test('экскурсия знает про «Ещё» и открывает меню для кнопок внутри', () => {
  const tour = read('tour.js');
  assert.ok(tour.includes("target: '#more-button'"));
  for (const target of ['#react-button', '#hand-button', '#screen-share-button', '#camera-button']) {
    const line = tour.split('\n').find((row) => row.includes(`target: '${target}'`));
    assert.ok(line && line.includes('socialkaMore?.open()'), target);
  }
});
