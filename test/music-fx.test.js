'use strict';
// Запуск: node --test test/music-fx.test.js (эффекты музыки Web Audio: пресеты, граф, подключение в плеер и интерфейс)
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');
const fx = require('../public/music-fx.js');

const read = (file) => fs.readFileSync(path.join(__dirname, '..', file), 'utf8');

// Минимальный фальшивый AudioContext: запоминает соединения и значения параметров.
function fakeContext() {
  const made = [];
  const param = (value = 0) => ({ value, targets: [], setTargetAtTime(v) { this.targets.push(v); this.value = v; } });
  const node = (kind, extra = {}) => {
    const n = { kind, connections: [], disconnected: false, connect(to) { this.connections.push(to); return to; }, disconnect() { this.disconnected = true; }, ...extra };
    made.push(n);
    return n;
  };
  return {
    made,
    sampleRate: 8000,
    currentTime: 0,
    createGain: () => node('gain', { gain: param(1) }),
    createBiquadFilter: () => node('biquad', { type: '', frequency: param(), gain: param() }),
    createDynamicsCompressor: () => node('compressor', { threshold: param(), knee: param(), ratio: param(), attack: param(), release: param() }),
    createConvolver: () => node('convolver', { buffer: null }),
    createBuffer: (channels, length, rate) => {
      const data = Array.from({ length: channels }, () => new Float32Array(length));
      return { numberOfChannels: channels, length, sampleRate: rate, getChannelData: (c) => data[c] };
    }
  };
}

test('presets are valid and unknown ids fall back to off', () => {
  assert.deepStrictEqual(fx.MUSIC_FX_IDS, ['off', 'bass', 'bright', 'hall', 'night']);
  assert.strictEqual(fx.musicFxNormalize('bass'), 'bass');
  for (const bad of ['', 'nope', null, undefined, 5, '__proto__', 'toString']) assert.strictEqual(fx.musicFxNormalize(bad), 'off');
  for (const [id, p] of Object.entries(fx.MUSIC_FX_PRESETS)) {
    if (id === 'off') { assert.strictEqual(p, null); continue; }
    assert.ok(Math.abs(p.lowGain) <= 12 && Math.abs(p.highGain) <= 12, `${id}: shelf gain stays moderate`);
    assert.ok(p.trim > 0 && p.trim <= 1.5, `${id}: trim`);
    assert.ok(p.wet >= 0 && p.wet <= 0.6, `${id}: wet`);
    assert.ok(p.ratio >= 1 && p.ratio <= 20 && p.threshold <= 0 && p.threshold >= -100, `${id}: compressor`);
    assert.ok(p.lowFreq > 20 && p.highFreq < 16000, `${id}: frequencies`);
  }
});

test('reverb impulse is stereo, decays and is the same every time', () => {
  const ctx = fakeContext();
  const a = fx.musicFxImpulse(ctx, 1, 3);
  const b = fx.musicFxImpulse(ctx, 1, 3);
  assert.strictEqual(a.numberOfChannels, 2);
  assert.strictEqual(a.length, 8000);
  const left = a.getChannelData(0);
  assert.deepStrictEqual(Array.from(left.slice(0, 50)), Array.from(b.getChannelData(0).slice(0, 50)));
  assert.notDeepStrictEqual(Array.from(left.slice(0, 50)), Array.from(a.getChannelData(1).slice(0, 50)));
  const energy = (from, to) => left.slice(from, to).reduce((sum, x) => sum + x * x, 0);
  assert.ok(energy(0, 2000) > energy(6000, 8000) * 10, 'tail is quieter than the start');
});

test('effect is a bypass when off and crossfades when switched', () => {
  const ctx = fakeContext();
  const chain = fx.createMusicFx(ctx);
  const [input, output, dry, fxGain] = ctx.made;
  assert.strictEqual(chain.preset, 'off');
  assert.ok(input.connections.includes(dry) && dry.connections.includes(output), 'dry path is input -> output');
  assert.strictEqual(dry.gain.value, 1);
  assert.strictEqual(fxGain.gain.value, 0);
  assert.strictEqual(ctx.made.filter((n) => n.kind === 'convolver').length, 0, 'no reverb until needed');

  assert.strictEqual(chain.setPreset('bass'), 'bass');
  const biquads = ctx.made.filter((n) => n.kind === 'biquad');
  assert.strictEqual(biquads[0].type, 'lowshelf');
  assert.strictEqual(biquads[0].gain.value, fx.MUSIC_FX_PRESETS.bass.lowGain);
  assert.strictEqual(dry.gain.value, 0);
  assert.strictEqual(fxGain.gain.value, 1);
  assert.strictEqual(ctx.made.filter((n) => n.kind === 'convolver').length, 0, 'bass does not need reverb');

  assert.strictEqual(chain.setPreset('garbage'), 'off');
  assert.strictEqual(dry.gain.value, 1);
  assert.strictEqual(fxGain.gain.value, 0);
});

test('hall builds the reverb once and keeps it', () => {
  const ctx = fakeContext();
  const chain = fx.createMusicFx(ctx);
  chain.setPreset('hall');
  chain.setPreset('night');
  chain.setPreset('hall');
  const convolvers = ctx.made.filter((n) => n.kind === 'convolver');
  assert.strictEqual(convolvers.length, 1);
  assert.ok(convolvers[0].buffer && convolvers[0].buffer.numberOfChannels === 2);
  const wet = ctx.made.find((n) => n.kind === 'gain' && n.connections.includes(convolvers[0]));
  assert.strictEqual(wet.gain.value, fx.MUSIC_FX_PRESETS.hall.wet);
  chain.setPreset('night');
  assert.strictEqual(wet.gain.value, 0, 'reverb is silent for other presets');
});

test('destroy disconnects everything and later changes do nothing', () => {
  const ctx = fakeContext();
  const chain = fx.createMusicFx(ctx);
  chain.setPreset('hall');
  chain.destroy();
  assert.ok(ctx.made.every((n) => n.disconnected));
  assert.strictEqual(chain.setPreset('bass'), 'off');
});

test('player and interface are wired to the effect', () => {
  const music = read('public/music.js');
  assert.match(music, /node\.connect\(listen\.fx\.input\)/, 'remote music enters the effect');
  assert.match(music, /fx\.output\.connect\(gain\)/, 'effect feeds the listen volume');
  assert.match(music, /source\.connect\(monitorFx\.input\)/, 'own monitor uses the effect');
  assert.match(music, /source\.connect\(sendGain\)/, 'what is sent to others stays clean');
  assert.doesNotMatch(music, /monitorFx\.output\.connect\(sendGain\)/);
  assert.match(music, /MUSIC_FX_KEY/);
  const html = read('public/index.html');
  assert.ok(html.indexOf('/music-fx.js') !== -1 && html.indexOf('/music-fx.js') < html.indexOf('/music.js'), 'music-fx.js loads before music.js');
  const select = html.match(/<select id="music-fx"[\s\S]*?<\/select>/)[0];
  assert.deepStrictEqual(Array.from(select.matchAll(/option value="(\w+)"/g), (m) => m[1]), fx.MUSIC_FX_IDS);
});

test('every effect label is translated to Ukrainian and Russian', () => {
  const i18n = read('public/i18n.js');
  const html = read('public/index.html');
  const select = html.match(/<select id="music-fx"[\s\S]*?<\/select>/)[0];
  const labels = ['Sound effect', 'Sound effect (only for you)', ...Array.from(select.matchAll(/data-i18n>([^<]+)</g), (m) => m[1])];
  for (const label of labels) {
    const count = i18n.split(`    '${label}': '`).length - 1;
    assert.strictEqual(count, 2, `"${label}" needs exactly one uk and one ru translation`);
  }
});
