'use strict';
// Запуск: node --test test/more-core.test.js (кнопка «Ещё»: что закреплено, куда уходят кнопки, стрелки в меню)
const test = require('node:test');
const assert = require('node:assert');
const { MORE_ITEMS, MORE_PINNABLE, MORE_PIN_KEYS, morePinsFromStorage, morePlaceItems, moreNextIndex } = require('../public/more-core.js');

test('по умолчанию всё лежит в меню «Ещё»', () => {
  const pins = morePinsFromStorage(() => null);
  assert.deepStrictEqual(pins, { react: false, hand: false, screen: false });
  assert.deepStrictEqual(morePlaceItems(pins), { bar: [], menu: ['react', 'hand', 'screen', 'camera'] });
});

test('реакции тоже можно закрепить', () => {
  assert.deepStrictEqual(morePlaceItems({ react: true, hand: false, screen: false }), { bar: ['react'], menu: ['hand', 'screen', 'camera'] });
});

test('закреплённые кнопки уходят на панель, порядок сохраняется', () => {
  assert.deepStrictEqual(morePlaceItems({ hand: true, screen: false }), { bar: ['hand'], menu: ['react', 'screen', 'camera'] });
  assert.deepStrictEqual(morePlaceItems({ hand: false, screen: true }), { bar: ['screen'], menu: ['react', 'hand', 'camera'] });
  assert.deepStrictEqual(morePlaceItems({ hand: true, screen: true }), { bar: ['hand', 'screen'], menu: ['react', 'camera'] });
});

test('камера не закрепляется ни при каких данных', () => {
  assert.ok(!MORE_PINNABLE.includes('camera'));
  assert.ok(MORE_ITEMS.includes('camera'));
  assert.ok(morePlaceItems({ hand: true, screen: true, camera: true }).menu.includes('camera'));
  assert.ok(!morePlaceItems({ camera: true }).bar.includes('camera'));
});

test('чтение из хранилища: только «1» считается включённым, ошибки хранилища не ломают', () => {
  const store = { [MORE_PIN_KEYS.hand]: '1', [MORE_PIN_KEYS.screen]: '0', [MORE_PIN_KEYS.react]: '1' };
  assert.deepStrictEqual(morePinsFromStorage((key) => store[key] ?? null), { react: true, hand: true, screen: false });
  assert.deepStrictEqual(morePinsFromStorage(() => 'true'), { react: false, hand: false, screen: false });
  assert.deepStrictEqual(morePinsFromStorage(() => { throw new Error('denied'); }), { react: false, hand: false, screen: false });
});

test('morePlaceItems переживает пустые и странные значения', () => {
  assert.deepStrictEqual(morePlaceItems(null), { bar: [], menu: ['react', 'hand', 'screen', 'camera'] });
  assert.deepStrictEqual(morePlaceItems({ hand: 'yes' }), { bar: [], menu: ['react', 'hand', 'screen', 'camera'] });
});

test('стрелки по кругу, Home и End, чужие клавиши и пустое меню', () => {
  assert.strictEqual(moreNextIndex(3, -1, 'ArrowDown'), 0);
  assert.strictEqual(moreNextIndex(3, 0, 'ArrowDown'), 1);
  assert.strictEqual(moreNextIndex(3, 2, 'ArrowDown'), 0);
  assert.strictEqual(moreNextIndex(3, 0, 'ArrowUp'), 2);
  assert.strictEqual(moreNextIndex(3, -1, 'ArrowUp'), 2);
  assert.strictEqual(moreNextIndex(3, 1, 'Home'), 0);
  assert.strictEqual(moreNextIndex(3, 1, 'End'), 2);
  assert.strictEqual(moreNextIndex(3, 1, 'a'), -1);
  assert.strictEqual(moreNextIndex(0, -1, 'ArrowDown'), -1);
});
