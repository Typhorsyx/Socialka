// Item 6: built-in Web Audio effects for the room music.
//
// The effect is a per-device choice (like the music volume): it sits in front of the volume gain on the LISTENING
// side, so everybody hears the music the way they like it and nothing is sent over the network. Voice never goes
// through it. Loaded as a classic script before music.js; also unit-tested in Node (test/music-fx.test.js).
'use strict';

const MUSIC_FX_KEY = 'socialka-music-fx';
const MUSIC_FX_FADE = 0.03; // seconds; crossfade when the effect is switched, so there is no click

// Every preset sets the same knobs, so switching is just moving them. "trim" keeps boosted presets from clipping,
// "wet" is the amount of reverb (0 = none). Frequencies in Hz, gains in dB.
const MUSIC_FX_PRESETS = {
  off: null,
  bass:   { lowGain: 8,  lowFreq: 100, highGain: 0, highFreq: 6000, threshold: -14, ratio: 3,  trim: 0.75, wet: 0 },
  bright: { lowGain: 0,  lowFreq: 100, highGain: 6, highFreq: 5000, threshold: -14, ratio: 2,  trim: 0.85, wet: 0 },
  hall:   { lowGain: 0,  lowFreq: 100, highGain: -2, highFreq: 6000, threshold: -12, ratio: 2, trim: 0.9,  wet: 0.35 },
  night:  { lowGain: -4, lowFreq: 120, highGain: 2, highFreq: 6000, threshold: -32, ratio: 10, trim: 1.2,  wet: 0 }
};
const MUSIC_FX_IDS = Object.keys(MUSIC_FX_PRESETS);

function musicFxNormalize(id) {
  return typeof id === 'string' && Object.prototype.hasOwnProperty.call(MUSIC_FX_PRESETS, id) ? id : 'off';
}

// Synthetic room: stereo noise with an exponential tail. A tiny seeded generator keeps it identical on every run.
function musicFxImpulse(ctx, seconds = 1.8, decay = 3) {
  const rate = ctx.sampleRate || 44100;
  const length = Math.max(1, Math.floor(rate * seconds));
  const buffer = ctx.createBuffer(2, length, rate);
  for (let channel = 0; channel < 2; channel += 1) {
    const data = buffer.getChannelData(channel);
    let seed = 12345 + channel * 7919;
    for (let i = 0; i < length; i += 1) {
      seed = (seed * 1664525 + 1013904223) >>> 0;
      const noise = (seed / 4294967296) * 2 - 1;
      data[i] = noise * Math.pow(1 - i / length, decay);
    }
  }
  return buffer;
}

// input -> dry -> output (effect off, exact bypass)
// input -> low -> high -> compressor -> trim -> [dry part + reverb] -> fx -> output
function createMusicFx(ctx) {
  const input = ctx.createGain();
  const output = ctx.createGain();
  const dry = ctx.createGain();
  const fx = ctx.createGain();
  const low = ctx.createBiquadFilter();
  const high = ctx.createBiquadFilter();
  const comp = ctx.createDynamicsCompressor();
  const trim = ctx.createGain();
  const wet = ctx.createGain();
  low.type = 'lowshelf';
  high.type = 'highshelf';
  comp.knee.value = 12;
  comp.attack.value = 0.005;
  comp.release.value = 0.25;
  dry.gain.value = 1;
  fx.gain.value = 0;
  wet.gain.value = 0;

  input.connect(dry);
  dry.connect(output);
  input.connect(low);
  low.connect(high);
  high.connect(comp);
  comp.connect(trim);
  trim.connect(fx);
  fx.connect(output);
  trim.connect(wet);

  const state = { preset: 'off', convolver: null, destroyed: false };

  const ramp = (param, value) => param.setTargetAtTime(value, ctx.currentTime, MUSIC_FX_FADE);

  // The reverb is built only when a preset needs it: a convolver costs CPU on phones.
  function ensureReverb() {
    if (state.convolver) return;
    const convolver = ctx.createConvolver();
    convolver.buffer = musicFxImpulse(ctx);
    wet.connect(convolver);
    convolver.connect(fx);
    state.convolver = convolver;
  }

  function setPreset(id) {
    if (state.destroyed) return 'off';
    const name = musicFxNormalize(id);
    const p = MUSIC_FX_PRESETS[name];
    state.preset = name;
    if (!p) {
      ramp(dry.gain, 1);
      ramp(fx.gain, 0);
      ramp(wet.gain, 0);
      return name;
    }
    if (p.wet > 0) ensureReverb();
    low.frequency.value = p.lowFreq;
    low.gain.value = p.lowGain;
    high.frequency.value = p.highFreq;
    high.gain.value = p.highGain;
    comp.threshold.value = p.threshold;
    comp.ratio.value = p.ratio;
    ramp(trim.gain, p.trim);
    ramp(wet.gain, p.wet);
    ramp(dry.gain, 0);
    ramp(fx.gain, 1);
    return name;
  }

  function destroy() {
    state.destroyed = true;
    for (const node of [input, output, dry, fx, low, high, comp, trim, wet, state.convolver]) {
      if (!node) continue;
      try { node.disconnect(); } catch { /* Already disconnected. */ }
    }
  }

  return { input, output, setPreset, destroy, get preset() { return state.preset; } };
}

if (typeof module !== 'undefined' && module.exports) {
  module.exports = { MUSIC_FX_KEY, MUSIC_FX_PRESETS, MUSIC_FX_IDS, musicFxNormalize, musicFxImpulse, createMusicFx };
}
