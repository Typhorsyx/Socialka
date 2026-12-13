'use strict';

// Анимированные аватарки (GIF). Клиент присылает гифку как есть, сервер превращает её в два файла:
//  - still: первый кадр, обычный JPEG 192x192 (запасной вариант: старые клиенты, «уменьшить движение», сбой загрузки);
//  - anim: лёгкий анимированный WebP (до 160x160, обычно 20-150 КБ). Он плавный и чёткий, а весит в 5-10 раз меньше GIF.
// Библиотека sharp подключается лениво: если её нет, остальные функции аккаунтов работают как раньше, а гифки отклоняются.

const GIF_MAX_INPUT_BYTES = 8 * 1024 * 1024;
const ANIM_MAX_BYTES = 300 * 1024; // вместе с JPEG укладываемся в лимит документа Firestore (1 МБ) с большим запасом
const STILL_MAX_BYTES = 36 * 1024;
const STILL_SIDE = 192;
const MAX_FRAMES = 300;
const MAX_TOTAL_PIXELS = 48e6; // кадры x ширина x высота: ограничивает память при распаковке (~190 МБ в RGBA)
const BACKGROUND = '#26234f'; // как в client-side avatar.js: прозрачность GIF станет фоном приложения
// Ступени качества от лучшей к более лёгкой; берём первую, что влезла в лимит.
const ANIM_STEPS = [
  { side: 160, quality: 78 }, { side: 160, quality: 62 }, { side: 128, quality: 62 },
  { side: 128, quality: 48 }, { side: 96, quality: 42 }
];

class AvatarGifError extends Error {
  constructor(code) { super(code); this.code = code; }
}

let sharpModule;
function loadSharp() {
  if (sharpModule === undefined) {
    try {
      sharpModule = require('sharp');
      sharpModule.cache(false);
      sharpModule.concurrency(1);
    } catch { sharpModule = null; }
  }
  return sharpModule;
}

const isGif = (buffer) => Buffer.isBuffer(buffer) && buffer.length >= 14 && /^GIF8[79]a$/.test(buffer.toString('latin1', 0, 6));

// Конвертации идут по одной: на бесплатном Render мало памяти, а смену аватарки делают редко.
let tail = Promise.resolve();
function serialize(job) {
  const run = tail.then(job, job);
  tail = run.catch(() => {});
  return run;
}

async function convert(buffer) {
  const sharp = loadSharp();
  if (!sharp) throw new AvatarGifError('avatar-gif-unsupported');
  if (!isGif(buffer)) throw new AvatarGifError('avatar-invalid');
  if (buffer.length > GIF_MAX_INPUT_BYTES) throw new AvatarGifError('avatar-gif-too-big');
  const opts = { limitInputPixels: 16e6, failOn: 'error' };
  let meta;
  try { meta = await sharp(buffer, { ...opts, pages: -1 }).metadata(); } catch { throw new AvatarGifError('avatar-invalid'); }
  const width = meta.width || 0;
  const height = meta.pageHeight || meta.height || 0;
  const frames = meta.pages || 1;
  if (width < 16 || height < 16) throw new AvatarGifError('avatar-invalid');
  if (frames > MAX_FRAMES || frames * width * height > MAX_TOTAL_PIXELS) throw new AvatarGifError('avatar-too-heavy');

  let still = null;
  for (const quality of [86, 75, 62, 48]) {
    const out = await sharp(buffer, { ...opts, page: 0 })
      .resize(STILL_SIDE, STILL_SIDE, { fit: 'cover', position: 'centre' })
      .flatten({ background: BACKGROUND })
      .jpeg({ quality, mozjpeg: true })
      .toBuffer();
    if (out.length <= STILL_MAX_BYTES) { still = out; break; }
  }
  if (!still) throw new AvatarGifError('avatar-invalid');
  if (frames < 2) return { still, anim: null, frames: 1 };

  for (const step of ANIM_STEPS) {
    const out = await sharp(buffer, { ...opts, animated: true })
      .resize(step.side, step.side, { fit: 'cover', position: 'centre' })
      .flatten({ background: BACKGROUND })
      .webp({ quality: step.quality, effort: 4, loop: 0, smartSubsample: true })
      .toBuffer();
    if (out.length <= ANIM_MAX_BYTES) return { still, anim: out, frames };
  }
  throw new AvatarGifError('avatar-too-heavy');
}

const convertGif = (buffer) => serialize(() => convert(buffer));

module.exports = { convertGif, isGif, AvatarGifError, GIF_MAX_INPUT_BYTES, ANIM_MAX_BYTES };
