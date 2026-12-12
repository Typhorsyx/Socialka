// Screen sharing: pure helpers (no DOM, no WebRTC objects), so they can be unit-tested in Node
// (test/screen-core.test.js) and are also loaded as a classic script in the browser before app.js.
'use strict';

// Two ways to spend the upload: "detail" keeps text, code and slides sharp (resolution first, frame rate second),
// "motion" keeps video and games fluid (frame rate first). In a full mesh every viewer gets its own copy of the
// picture, so one total budget is split between everybody who is watching.
const SCREEN_PROFILES = {
  detail: {
    contentHint: 'detail',
    totalKbps: 6000,      // everything the sharer uploads for the picture, split between the viewers
    perPeerMaxKbps: 3500, // one viewer never gets more than this
    minKbps: 500,
    capture: { width: 2560, height: 1440, fps: 30 },
    // from the best picture down; the first tier that fits the per-viewer bitrate wins
    tiers: [
      { kbps: 2800, height: 1440, fps: 30 },
      { kbps: 1200, height: 1080, fps: 30 },
      { kbps: 700, height: 1080, fps: 15 },
      { kbps: 0, height: 720, fps: 15 }
    ]
  },
  motion: {
    contentHint: 'motion',
    totalKbps: 8000,
    perPeerMaxKbps: 6000,
    minKbps: 700,
    capture: { width: 1920, height: 1080, fps: 60 },
    tiers: [
      { kbps: 3500, height: 1080, fps: 60 },
      { kbps: 2200, height: 1080, fps: 30 },
      { kbps: 1300, height: 720, fps: 30 },
      { kbps: 0, height: 540, fps: 30 }
    ]
  }
};
const SCREEN_DEFAULT_MODE = 'detail';

function screenNormalizeMode(mode) {
  return Object.prototype.hasOwnProperty.call(SCREEN_PROFILES, mode) ? mode : SCREEN_DEFAULT_MODE;
}

// What to send to each viewer. Returns null when nobody is watching (nothing is sent at all).
function planScreenEncoding({ mode, watchers, sourceHeight }) {
  const profile = SCREEN_PROFILES[screenNormalizeMode(mode)];
  const count = Math.floor(Number(watchers));
  if (!(count > 0)) return null;
  const perPeer = Math.min(profile.perPeerMaxKbps, Math.max(profile.minKbps, profile.totalKbps / count));
  const tier = profile.tiers.find((item) => perPeer >= item.kbps) || profile.tiers[profile.tiers.length - 1];
  const height = Number(sourceHeight) > 0 ? Number(sourceHeight) : tier.height;
  // scaleResolutionDownBy must be 1 or more; never upscale a small window.
  const scaleDown = Math.max(1, Math.round(height / tier.height * 100) / 100);
  return { maxBitrate: Math.round(perPeer * 1000), maxFramerate: tier.fps, scaleDown, tierHeight: tier.height };
}

// VP9 compresses screen content best, VP8 is the safe fallback, H.264 helps Safari and some phones.
// Everything else (AV1 is too heavy to encode once per viewer; RED/FEC only add to the SDP) is left out.
const SCREEN_CODEC_RANK = { 'video/vp9': 0, 'video/vp8': 1, 'video/h264': 2, 'video/rtx': 3 };

function orderVideoCodecs(codecs) {
  if (!Array.isArray(codecs)) return [];
  const ranked = codecs
    .map((codec, index) => ({ codec, index, rank: SCREEN_CODEC_RANK[String(codec?.mimeType || '').toLowerCase()] }))
    .filter((item) => item.rank !== undefined)
    .sort((a, b) => a.rank - b.rank || a.index - b.index)
    .map((item) => item.codec);
  // Only RTX left means nothing useful: keep the browser's own order then.
  return ranked.some((codec) => String(codec.mimeType).toLowerCase() !== 'video/rtx') ? ranked : codecs;
}

// Chrome reads the initial send bitrate from the other side's SDP (x-google-start-bitrate), so a viewer asks the
// sharer to start high instead of crawling up from ~300 kbps, which makes the first seconds of a share blurry.
// The values are only a hint; the real bitrate still follows the network estimate and the caps set per sender.
function mungeVideoSection(lines, { startKbps = 1000 } = {}) {
  const result = lines.slice();
  const payloads = [];
  for (const line of result) {
    const match = line.match(/^a=rtpmap:(\d+) (?:VP8|VP9|H264|AV1)\/90000/i);
    if (match) payloads.push(match[1]);
  }
  const param = `x-google-start-bitrate=${Math.round(startKbps)}`;
  for (const payload of payloads) {
    const fmtpIndex = result.findIndex((line) => line.startsWith(`a=fmtp:${payload} `));
    if (fmtpIndex < 0) {
      const rtpmapIndex = result.findIndex((line) => line.startsWith(`a=rtpmap:${payload} `));
      result.splice(rtpmapIndex + 1, 0, `a=fmtp:${payload} ${param}`);
    } else if (!/x-google-start-bitrate=/i.test(result[fmtpIndex])) {
      result[fmtpIndex] = `${result[fmtpIndex]};${param}`;
    }
  }
  return result;
}

function formatScreenBitrate(bitsPerSecond) {
  if (!Number.isFinite(bitsPerSecond) || bitsPerSecond <= 0) return '—';
  return bitsPerSecond >= 1e6 ? `${(bitsPerSecond / 1e6).toFixed(1)} Mbps` : `${Math.round(bitsPerSecond / 1000)} kbps`;
}

if (typeof module !== 'undefined' && module.exports) {
  module.exports = { SCREEN_PROFILES, SCREEN_DEFAULT_MODE, screenNormalizeMode, planScreenEncoding, orderVideoCodecs, mungeVideoSection, formatScreenBitrate };
}
