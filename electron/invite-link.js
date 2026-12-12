'use strict';

// Ссылка-приглашение для Windows-приложения: socialka://join/КОД (или socialka://join?room=КОД).
// Разбираем исходную строку строгим шаблоном (а не нормализованный URL), чтобы «../» и прочее не превращались в код.
const INVITE_LINK = /^socialka:\/\/join(?:\/([A-Za-z0-9]{3,16})\/?|\/?\?room=([A-Za-z0-9]{3,16}))$/i;

function inviteCodeFromUrl(value) {
  if (typeof value !== 'string') return null;
  const match = INVITE_LINK.exec(value.trim());
  const code = match && (match[1] || match[2]);
  return code ? code.toUpperCase() : null;
}

// При запуске Windows передаёт ссылку среди аргументов командной строки (вместе с путями и флагами).
function inviteCodeFromArgv(argv) {
  for (const arg of Array.isArray(argv) ? argv : []) {
    const code = inviteCodeFromUrl(arg);
    if (code) return code;
  }
  return null;
}

module.exports = { inviteCodeFromUrl, inviteCodeFromArgv };
