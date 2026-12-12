'use strict';

// Android App Links: Google проверяет файл /.well-known/assetlinks.json, и только после этого ссылка
// https://<сервер>/?room=КОД открывается сразу в приложении, а не в браузере.
// Отпечаток SHA-256 сертификата (release.jks) не секрет; его задают переменной ANDROID_CERT_SHA256 на сервере.
const ANDROID_PACKAGE = 'com.typhorsyx.socialka';

// Принимает «AA:BB:..» или «aabb..», несколько значений через запятую/пробел; мусор и дубликаты отбрасывает.
function parseFingerprints(value) {
  const result = [];
  for (const part of String(value || '').split(/[\s,;]+/)) {
    const hex = part.replace(/:/g, '').toUpperCase();
    if (!/^[0-9A-F]{64}$/.test(hex)) continue;
    const formatted = hex.match(/../g).join(':');
    if (!result.includes(formatted)) result.push(formatted);
  }
  return result;
}

function buildAssetLinks(fingerprints, packageName = ANDROID_PACKAGE) {
  return [{
    relation: ['delegate_permission/common.handle_all_urls'],
    target: { namespace: 'android_app', package_name: packageName, sha256_cert_fingerprints: fingerprints }
  }];
}

// Маршрут нужен отдельно: express.static по умолчанию игнорирует папки, начинающиеся с точки (.well-known).
function setupAppLinks(app, env = process.env) {
  const fingerprints = parseFingerprints(env.ANDROID_CERT_SHA256);
  app.get('/.well-known/assetlinks.json', (_req, res) => {
    if (!fingerprints.length) return res.status(404).type('text').send('Not configured');
    res.set('Cache-Control', 'public, max-age=300');
    res.type('application/json').send(JSON.stringify(buildAssetLinks(fingerprints)));
  });
  return fingerprints;
}

module.exports = { ANDROID_PACKAGE, parseFingerprints, buildAssetLinks, setupAppLinks };
