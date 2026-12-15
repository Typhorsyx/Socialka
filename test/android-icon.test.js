'use strict';
// Запуск: node --test test/android-icon.test.js (иконка Android по выбранному стилю: manifest, плагин, файлы иконок)
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');
const { THEMES } = require('../public/theme.js');

const MAIN = path.join(__dirname, '..', 'android', 'app', 'src', 'main');
const manifest = fs.readFileSync(path.join(MAIN, 'AndroidManifest.xml'), 'utf8');
const plugin = fs.readFileSync(path.join(MAIN, 'java/com/typhorsyx/socialka/AppIconPlugin.java'), 'utf8');
const mainActivity = fs.readFileSync(path.join(MAIN, 'java/com/typhorsyx/socialka/MainActivity.java'), 'utf8');
const res = path.join(MAIN, 'res');
const cap = (name) => name[0].toUpperCase() + name.slice(1);

const aliases = [...manifest.matchAll(/<activity-alias([\s\S]*?)<\/activity-alias>/g)].map((m) => m[1]);
const attr = (block, name) => (block.match(new RegExp(`android:${name}="([^"]*)"`)) || [])[1];

test('на каждый стиль есть alias, включён по умолчанию только классический', () => {
  assert.strictEqual(aliases.length, THEMES.length);
  for (const theme of THEMES) {
    const block = aliases.find((a) => attr(a, 'name') === `.Icon${cap(theme)}`);
    assert.ok(block, `нет alias для ${theme}`);
    assert.strictEqual(attr(block, 'targetActivity'), '.MainActivity');
    assert.strictEqual(attr(block, 'exported'), 'true');
    assert.strictEqual(attr(block, 'enabled'), theme === 'classic' ? 'true' : 'false', theme);
    assert.ok(block.includes('android.intent.action.MAIN') && block.includes('android.intent.category.LAUNCHER'));
  }
});

test('MainActivity сама больше не значок запуска (иначе будет два значка), но ссылки-приглашения остались', () => {
  const activity = manifest.slice(manifest.indexOf('<activity\n'), manifest.indexOf('</activity>'));
  assert.ok(!activity.includes('android.intent.category.LAUNCHER'));
  assert.ok(activity.includes('android.intent.action.VIEW') && activity.includes('socialka.onrender.com'));
});

test('иконки каждого alias существуют: обычная, круглая, передний план, фон и все плотности', () => {
  for (const theme of THEMES) {
    const base = theme === 'classic' ? 'ic_launcher' : `ic_launcher_${theme}`;
    const fg = theme === 'classic' ? 'ic_launcher_foreground' : `ic_launcher_${theme}_foreground`;
    const bg = theme === 'classic' ? 'ic_launcher_background' : `ic_launcher_background_${theme}`;
    assert.ok(fs.existsSync(path.join(res, 'drawable', `${bg}.xml`)), `нет фона ${bg}`);
    for (const xml of [base, `${base}_round`]) {
      const text = fs.readFileSync(path.join(res, 'mipmap-anydpi-v26', `${xml}.xml`), 'utf8');
      assert.ok(text.includes(`@drawable/${bg}`) && text.includes(`@mipmap/${fg}`), xml);
    }
    for (const [dens, k] of Object.entries({ mdpi: 1, hdpi: 1.5, xhdpi: 2, xxhdpi: 3, xxxhdpi: 4 })) {
      for (const [file, size] of [[base, 48], [`${base}_round`, 48], [fg, 108]]) {
        const buf = fs.readFileSync(path.join(res, `mipmap-${dens}`, `${file}.png`));
        assert.deepStrictEqual([buf.readUInt32BE(16), buf.readUInt32BE(20)], [size * k, size * k], `${dens}/${file}`);
      }
    }
    assert.ok(manifest.includes(`@mipmap/${base}"`) && manifest.includes(`@mipmap/${base}_round"`));
  }
  assert.strictEqual(fs.readdirSync(res).filter((d) => d.startsWith('mipmap')).flatMap((d) => fs.readdirSync(path.join(res, d))).filter((f) => f.endsWith('.webp')).length, 0, 'старые webp мешают одноимённым png');
});

test('плагин: имена alias и список стилей совпадают с manifest и страницей', () => {
  assert.ok(plugin.includes('@CapacitorPlugin(name = "AppIcon")'));
  assert.ok(plugin.includes('{ "classic", "sunset", "mint" }'));
  assert.ok(plugin.includes('"com.typhorsyx.socialka.Icon"'));
  assert.ok(plugin.includes('DONT_KILL_APP'));
  assert.ok(plugin.indexOf('COMPONENT_ENABLED_STATE_ENABLED, PackageManager.DONT_KILL_APP') < plugin.indexOf('COMPONENT_ENABLED_STATE_DISABLED, PackageManager.DONT_KILL_APP'), 'новый значок включается раньше, чем выключаются старые');
  assert.ok(mainActivity.includes('registerPlugin(AppIconPlugin.class)'));
});
