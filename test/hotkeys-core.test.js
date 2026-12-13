'use strict';
// Запуск: node --test test/hotkeys-core.test.js (чистая логика горячих клавиш и push-to-talk)
const test = require('node:test');
const assert = require('node:assert');
const core = require('../public/hotkeys-core.js');

test('accelerator is built from a key event in a stable modifier order', () => {
  assert.strictEqual(core.hotkeyAcceleratorFromEvent({ code: 'KeyM', ctrlKey: true, shiftKey: true }), 'CommandOrControl+Shift+M');
  assert.strictEqual(core.hotkeyAcceleratorFromEvent({ code: 'F9', altKey: true, shiftKey: true, ctrlKey: true }), 'CommandOrControl+Alt+Shift+F9');
  assert.strictEqual(core.hotkeyAcceleratorFromEvent({ code: 'Digit1', altKey: true }), 'Alt+1');
  assert.strictEqual(core.hotkeyAcceleratorFromEvent({ code: 'Backquote', ctrlKey: true }), 'CommandOrControl+`');
});

test('a bare key or a modifier alone is not a global hotkey', () => {
  assert.strictEqual(core.hotkeyAcceleratorFromEvent({ code: 'KeyM' }), null);
  assert.strictEqual(core.hotkeyAcceleratorFromEvent({ code: 'ControlLeft', ctrlKey: true }), null);
  assert.strictEqual(core.hotkeyAcceleratorFromEvent({ code: 'Enter', ctrlKey: true }), null);
  assert.strictEqual(core.hotkeyAcceleratorFromEvent(null), null);
});

test('validation accepts only well-formed accelerators', () => {
  assert.ok(core.hotkeyIsValidAccelerator(core.HOTKEY_DEFAULT_MUTE));
  assert.ok(core.hotkeyIsValidAccelerator('Alt+Space'));
  assert.ok(core.hotkeyIsValidAccelerator('CommandOrControl+Alt+PageDown'));
  for (const bad of ['M', 'Shift', 'Ctrl+M', 'Shift+CommandOrControl+M', 'Alt+Alt+M', 'Alt+Escape', 'Alt+F25', '', null, 42, `Alt+${'A'.repeat(50)}`, 'Alt+M+N']) {
    assert.strictEqual(core.hotkeyIsValidAccelerator(bad), false, String(bad));
  }
});

test('accelerator is shown the way people read it', () => {
  assert.strictEqual(core.hotkeyFormatAccelerator('CommandOrControl+Shift+M'), 'Ctrl+Shift+M');
  assert.strictEqual(core.hotkeyFormatAccelerator('nonsense'), '');
});

test('push-to-talk accepts a single key and rejects everything else', () => {
  for (const ok of ['KeyV', 'Space', 'Backquote', 'F8', 'ControlRight', 'CapsLock', 'Numpad5', 'ArrowUp']) assert.ok(core.pttIsValidCode(ok), ok);
  for (const bad of ['', 'Enter', 'Escape', 'Tab', 'Backspace', 'MetaLeft', 'F25', 'KeyVV', null, undefined, 5]) assert.strictEqual(core.pttIsValidCode(bad), false, String(bad));
});

test('push-to-talk key labels', () => {
  assert.strictEqual(core.pttFormatCode('KeyV'), 'V');
  assert.strictEqual(core.pttFormatCode('Digit4'), '4');
  assert.strictEqual(core.pttFormatCode('ControlRight'), 'Right Ctrl');
  assert.strictEqual(core.pttFormatCode('ShiftLeft'), 'Left Shift');
  assert.strictEqual(core.pttFormatCode('Backquote'), '`');
  assert.strictEqual(core.pttFormatCode('ArrowLeft'), 'Left');
  assert.strictEqual(core.pttFormatCode('Escape'), '');
});
