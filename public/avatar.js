// Аватарки: общий помощник для карточки аккаунта, списка друзей и приглашений.
// Фото хранит сервер (/api/account/avatar/:uid?v=версия). Здесь: показать фото или первую букву ника
// и подготовить выбранную картинку (обрезать до квадрата, уменьшить, сжать в JPEG) перед загрузкой.
// GIF уходит на сервер как есть: он делает из него лёгкий анимированный WebP (адрес тот же, анимацию получают браузеры с WebP,
// а при «уменьшить движение» в системе берётся первый кадр, ?s=1).
'use strict';

(() => {
  const SIZE = 192; // сторона готовой аватарки в пикселях
  const MAX_BYTES = 36 * 1024; // сервер принимает до 40 КБ
  const MAX_INPUT_BYTES = 20 * 1024 * 1024;
  const MAX_GIF_BYTES = 8 * 1024 * 1024; // сервер принимает гифки до 8 МБ
  const reducedMotion = () => { try { return window.matchMedia('(prefers-reduced-motion: reduce)').matches; } catch { return false; } };
  // Animated avatars of several people repaint all the time and heat up a phone: on touch devices the still frame is used,
  // unless the person turned the animation on (localStorage 'socialka-animated-avatars' = '1').
  const touchDevice = () => { try { return window.matchMedia('(pointer: coarse)').matches; } catch { return false; } };
  const stillOnly = () => {
    if (reducedMotion()) return true;
    if (!touchDevice()) return false;
    try { return localStorage.getItem('socialka-animated-avatars') !== '1'; } catch { return true; }
  };
  const loaded = new Set(); // адреса, которые уже загружались: при перерисовке списка фото появляется сразу, без мигания буквы

  const url = (uid, version) => `/api/account/avatar/${encodeURIComponent(uid)}?v=${encodeURIComponent(version)}${stillOnly() ? '&s=1' : ''}`;
  const letterOf = (name) => (Array.from(String(name || '').trim())[0] || '?').toUpperCase();

  // Адрес аватарки участника комнаты: сервер знает, чья она, по коду комнаты и peerId (uid другим не показывается).
  const roomUrl = (code, peerId, version) => `/api/room-avatar/${encodeURIComponent(code)}/${encodeURIComponent(peerId)}?v=${encodeURIComponent(version)}${stillOnly() ? '&s=1' : ''}`;

  // Показывает в node фото (если есть версия) или букву. Пока фото грузится или если оно не загрузилось, остаётся буква.
  function fill(node, { uid, version, name }) {
    fillSrc(node, uid && version ? url(uid, version) : '', name);
  }

  function fillSrc(node, src, name) {
    const token = (node._avatarToken || 0) + 1;
    node._avatarToken = token;
    node.classList.remove('has-photo');
    node.textContent = letterOf(name);
    if (!src) return;
    const img = new Image();
    img.alt = '';
    img.decoding = 'async';
    const show = () => {
      if (node._avatarToken !== token) return;
      node.textContent = '';
      node.appendChild(img);
      node.classList.add('has-photo');
    };
    if (loaded.has(src)) { img.src = src; show(); return; }
    img.addEventListener('load', () => { loaded.add(src); show(); });
    img.src = src;
  }

  function loadImage(file) {
    return new Promise((resolve, reject) => {
      const objectUrl = URL.createObjectURL(file);
      const img = new Image();
      img.onload = () => { URL.revokeObjectURL(objectUrl); resolve(img); };
      img.onerror = () => { URL.revokeObjectURL(objectUrl); reject(new Error('unreadable')); };
      img.src = objectUrl;
    });
  }

  async function isGifFile(file) {
    if (file.type === 'image/gif') return true;
    if (file.type && file.type !== 'application/octet-stream') return false;
    try { return /^GIF8[79]a$/.test(String.fromCharCode(...new Uint8Array(await file.slice(0, 6).arrayBuffer()))); } catch { return false; }
  }

  // Файл с компьютера или телефона -> маленький JPEG (Blob). Кадр берётся по центру, поворот из EXIF браузер применяет сам.
  async function prepare(file) {
    if (!file || (file.type && !/^image\//.test(file.type))) throw { code: 'avatar-unreadable' };
    if (file.size > MAX_INPUT_BYTES) throw { code: 'avatar-input-too-big' };
    if (await isGifFile(file)) {
      if (file.size > MAX_GIF_BYTES) throw { code: 'avatar-gif-too-big' };
      return new Blob([file], { type: 'image/gif' });
    }
    let img;
    try { img = await loadImage(file); } catch { throw { code: 'avatar-unreadable' }; }
    const width = img.naturalWidth;
    const height = img.naturalHeight;
    if (!width || !height) throw { code: 'avatar-unreadable' };
    const side = Math.min(width, height);
    const canvas = document.createElement('canvas');
    canvas.width = SIZE;
    canvas.height = SIZE;
    const context = canvas.getContext('2d');
    if (!context) throw { code: 'avatar-unreadable' };
    context.fillStyle = '#26234f'; // у JPEG нет прозрачности: прозрачные места PNG станут тёмными, как фон приложения
    context.fillRect(0, 0, SIZE, SIZE);
    context.imageSmoothingQuality = 'high';
    context.drawImage(img, (width - side) / 2, (height - side) / 2, side, side, 0, 0, SIZE, SIZE);
    for (const quality of [0.86, 0.75, 0.6, 0.45]) {
      const blob = await new Promise((resolve) => { try { canvas.toBlob(resolve, 'image/jpeg', quality); } catch { resolve(null); } });
      if (blob && blob.size <= MAX_BYTES) return blob;
    }
    throw { code: 'avatar-unreadable' };
  }

  window.SocialkaAvatar = { fill, fillSrc, prepare, url, roomUrl, letterOf };
})();
