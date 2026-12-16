// JPEG export. jpeg-js returns a Node Buffer when `module` exists (it does under Metro), so it needs
// a Buffer global; React Native has none, so install the `buffer` package's.
import { Buffer } from 'buffer';
import { toRgba8, type Img } from './core';

const g = globalThis as { Buffer?: unknown };
if (typeof g.Buffer === 'undefined') g.Buffer = Buffer;
// eslint-disable-next-line @typescript-eslint/no-require-imports
const encode: (img: { data: Uint8Array; width: number; height: number }, quality: number) => { data: Uint8Array } = require('jpeg-js/lib/encoder');

export function encodeJpeg(img: Img, quality = 92): Uint8Array {
  const out = encode({ data: toRgba8(img), width: img.width, height: img.height }, quality).data;
  return new Uint8Array(out.buffer, out.byteOffset, out.byteLength);
}

/** 8-bit RGB pixels to JPEG, shrunk (box filter) so the long edge is at most maxEdge. */
export function encodeRgb8Jpeg(rgb: Uint8Array, width: number, height: number, maxEdge = 480, quality = 85): Uint8Array {
  const f = Math.max(1, Math.ceil(Math.max(width, height) / maxEdge));
  const w = Math.floor(width / f) || 1, h = Math.floor(height / f) || 1;
  const out = new Uint8Array(w * h * 4);
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
    let r = 0, g = 0, b = 0;
    for (let dy = 0; dy < f; dy++) for (let dx = 0; dx < f; dx++) {
      const i = ((y * f + dy) * width + x * f + dx) * 3;
      r += rgb[i]; g += rgb[i + 1]; b += rgb[i + 2];
    }
    const n = f * f, o = (y * w + x) * 4;
    out[o] = r / n; out[o + 1] = g / n; out[o + 2] = b / n; out[o + 3] = 255;
  }
  const d = encode({ data: out, width: w, height: h }, quality).data;
  return new Uint8Array(d.buffer, d.byteOffset, d.byteLength);
}
