// Горячие клавиши: чистые функции (без DOM и Electron), чтобы их можно было проверить в Node
// (test/hotkeys-core.test.js). Файл грузится в браузере обычным скриптом до app.js, а electron/main.js
// подключает его через require для проверки комбинации, которую прислал клиент.
'use strict';

const HOTKEY_DEFAULT_MUTE = 'CommandOrControl+Shift+M';

// Клавиша (KeyboardEvent.code) -> имя клавиши в accelerator Electron. Только то, что Electron точно умеет.
const HOTKEY_PUNCTUATION = {
  Backquote: '`', Minus: '-', Equal: '=', BracketLeft: '[', BracketRight: ']',
  Semicolon: ';', Comma: ',', Period: '.', Slash: '/'
};
const HOTKEY_NAMED = {
  Space: 'Space', ArrowUp: 'Up', ArrowDown: 'Down', ArrowLeft: 'Left', ArrowRight: 'Right',
  Home: 'Home', End: 'End', PageUp: 'PageUp', PageDown: 'PageDown', Insert: 'Insert', Delete: 'Delete'
};

function hotkeyKeyFromCode(code) {
  const value = String(code || '');
  let match = /^Key([A-Z])$/.exec(value);
  if (match) return match[1];
  match = /^Digit([0-9])$/.exec(value);
  if (match) return match[1];
  match = /^F([1-9]|1[0-9]|2[0-4])$/.exec(value);
  if (match) return `F${match[1]}`;
  if (Object.prototype.hasOwnProperty.call(HOTKEY_PUNCTUATION, value)) return HOTKEY_PUNCTUATION[value];
  if (Object.prototype.hasOwnProperty.call(HOTKEY_NAMED, value)) return HOTKEY_NAMED[value];
  return null;
}

// Комбинация для глобальной горячей клавиши: нужна хотя бы одна из Ctrl / Alt / Shift и одна обычная клавиша,
// иначе обычная печать (например, просто «M») перестала бы работать во всех программах.
function hotkeyAcceleratorFromEvent(event) {
  const key = hotkeyKeyFromCode(event && event.code);
  if (!key) return null;
  const parts = [];
  if (event.ctrlKey) parts.push('CommandOrControl');
  if (event.altKey) parts.push('Alt');
  if (event.shiftKey) parts.push('Shift');
  if (!parts.length) return null;
  parts.push(key);
  return parts.join('+');
}

function hotkeyIsValidAccelerator(value) {
  if (typeof value !== 'string' || value.length > 40) return false;
  const parts = value.split('+');
  if (parts.length < 2 || parts.length > 4) return false;
  const key = parts[parts.length - 1];
  const modifiers = parts.slice(0, -1);
  const order = ['CommandOrControl', 'Alt', 'Shift'];
  let last = -1;
  for (const modifier of modifiers) {
    const index = order.indexOf(modifier);
    if (index <= last) return false; // неизвестный, повторный или переставленный модификатор
    last = index;
  }
  const keys = new Set([
    ...Array.from('ABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789'),
    ...Array.from({ length: 24 }, (item, index) => `F${index + 1}`),
    ...Object.values(HOTKEY_PUNCTUATION),
    ...Object.values(HOTKEY_NAMED)
  ]);
  return keys.has(key);
}

function hotkeyFormatAccelerator(value) {
  if (!hotkeyIsValidAccelerator(value)) return '';
  return value.replace('CommandOrControl', 'Ctrl');
}

// Push-to-talk: одна клавиша (любая из списка, в том числе Ctrl/Shift/Alt и CapsLock), без комбинации.
const PTT_CODE_PATTERN = /^(Key[A-Z]|Digit[0-9]|F([1-9]|1[0-9]|2[0-4])|Numpad[0-9]|Space|Backquote|Minus|Equal|BracketLeft|BracketRight|Backslash|Semicolon|Quote|Comma|Period|Slash|(Control|Shift|Alt)(Left|Right)|CapsLock|Arrow(Up|Down|Left|Right)|Home|End|PageUp|PageDown|Insert|Delete)$/;

function pttIsValidCode(code) {
  return typeof code === 'string' && PTT_CODE_PATTERN.test(code);
}

function pttFormatCode(code) {
  if (!pttIsValidCode(code)) return '';
  let match = /^Key([A-Z])$/.exec(code);
  if (match) return match[1];
  match = /^Digit([0-9])$/.exec(code);
  if (match) return match[1];
  match = /^Numpad([0-9])$/.exec(code);
  if (match) return `Num ${match[1]}`;
  match = /^(Control|Shift|Alt)(Left|Right)$/.exec(code);
  if (match) return `${match[2] === 'Left' ? 'Left' : 'Right'} ${match[1] === 'Control' ? 'Ctrl' : match[1]}`;
  if (Object.prototype.hasOwnProperty.call(HOTKEY_PUNCTUATION, code)) return HOTKEY_PUNCTUATION[code];
  if (code === 'Backslash') return '\\';
  if (code === 'Quote') return "'";
  if (code === 'CapsLock') return 'Caps Lock';
  if (code.startsWith('Arrow')) return code.slice(5);
  return code;
}

if (typeof module !== 'undefined' && module.exports) {
  module.exports = {
    HOTKEY_DEFAULT_MUTE, hotkeyKeyFromCode, hotkeyAcceleratorFromEvent, hotkeyIsValidAccelerator,
    hotkeyFormatAccelerator, pttIsValidCode, pttFormatCode
  };
}
