// Develop a Flashback ONE35 V2 DNG into a linear ACEScg image at half size.
// Port of the V2 path in LoFi Logic's core/processor.py (GPL-3.0):
//   half-size 2x2 binning (no demosaic) -> black/white normalise ->
//   highlight recovery ("inpaint opposed") -> FM1 -> ACEScg.

import { ASN_D50, FM1_WB_TO_ACESCG, SENSOR_BLACK, SENSOR_WHITE, transformRgb } from '../color/matrices';
import { findCfa, findCfaLayout, readDngInfo, TiffReader, type CfaImage } from './tiff';

export type RgbImage = { width: number; height: number; data: Float32Array };

/** Unpack DNG bit-packed samples (MSB-first, as the DNG spec requires) into 16-bit values. */
export function unpackSamples(cfa: CfaImage): Uint16Array {
  const n = cfa.width * cfa.height;
  const out = new Uint16Array(n);
  const src = cfa.data;
  const bits = cfa.bitsPerSample;
  if (bits === 16) {
    // Uncompressed 16-bit strips follow the file's byte order; the camera writes packed 10-bit,
    // so this path only serves other DNGs, which are little-endian in practice.
    for (let i = 0; i < n; i++) out[i] = src[2 * i] | (src[2 * i + 1] << 8);
    return out;
  }
  if (bits === 10) {
    // 4 samples in 5 bytes.
    let s = 0;
    for (let i = 0; i + 3 < n; i += 4, s += 5) {
      const b0 = src[s], b1 = src[s + 1], b2 = src[s + 2], b3 = src[s + 3], b4 = src[s + 4];
      out[i] = (b0 << 2) | (b1 >> 6);
      out[i + 1] = ((b1 & 0x3f) << 4) | (b2 >> 4);
      out[i + 2] = ((b2 & 0x0f) << 6) | (b3 >> 2);
      out[i + 3] = ((b3 & 0x03) << 8) | b4;
    }
    return out;
  }
  // Generic MSB-first bit reader for anything else.
  let bitPos = 0;
  for (let i = 0; i < n; i++) {
    let v = 0;
    for (let k = 0; k < bits; k++, bitPos++) v = (v << 1) | ((src[bitPos >> 3] >> (7 - (bitPos & 7))) & 1);
    out[i] = v;
  }
  return out;
}

/** 2x2 binning: one RGB pixel per CFA quad, greens averaged, normalised to [0, 1]. */
export function halfSize(cfa: CfaImage, samples: Uint16Array, black = SENSOR_BLACK, white = cfa.whiteLevel ?? SENSOR_WHITE): RgbImage {
  const w = cfa.width >> 1, h = cfa.height >> 1;
  const out = new Float32Array(w * h * 3);
  const scale = 1 / (white - black);
  const pat = cfa.cfaPattern; // index 0..3 -> colour 0..2 for (0,0),(0,1),(1,0),(1,1)
  const norm = (v: number) => {
    const x = (v - black) * scale;
    return x < 0 ? 0 : x > 1 ? 1 : x;
  };
  for (let y = 0; y < h; y++) {
    const r0 = 2 * y * cfa.width, r1 = r0 + cfa.width;
    for (let x = 0; x < w; x++) {
      const q = [samples[r0 + 2 * x], samples[r0 + 2 * x + 1], samples[r1 + 2 * x], samples[r1 + 2 * x + 1]];
      let r = 0, g = 0, b = 0;
      for (let k = 0; k < 4; k++) {
        const v = norm(q[k]);
        if (pat[k] === 0) r = v;
        else if (pat[k] === 2) b = v;
        else g += v * 0.5;
      }
      const o = (y * w + x) * 3;
      out[o] = r; out[o + 1] = g; out[o + 2] = b;
    }
  }
  return { width: w, height: h, data: out };
}

/** Dilate a binary mask with a square (2r+1)x(2r+1) kernel, separably. */
function dilate(mask: Uint8Array, w: number, h: number, r: number): Uint8Array {
  const tmp = new Uint8Array(w * h);
  const out = new Uint8Array(w * h);
  for (let y = 0; y < h; y++) {
    // Running count of set pixels in the horizontal window.
    let count = 0;
    const row = y * w;
    for (let x = 0; x <= Math.min(r, w - 1); x++) count += mask[row + x];
    for (let x = 0; x < w; x++) {
      tmp[row + x] = count > 0 ? 1 : 0;
      const add = x + r + 1, drop = x - r;
      if (add < w) count += mask[row + add];
      if (drop >= 0) count -= mask[row + drop];
    }
  }
  for (let x = 0; x < w; x++) {
    let count = 0;
    for (let y = 0; y <= Math.min(r, h - 1); y++) count += tmp[y * w + x];
    for (let y = 0; y < h; y++) {
      out[y * w + x] = count > 0 ? 1 : 0;
      const add = y + r + 1, drop = y - r;
      if (add < h) count += tmp[add * w + x];
      if (drop >= 0) count -= tmp[drop * w + x];
    }
  }
  return out;
}

/**
 * Highlight recovery in raw space before white balance (darktable "inpaint opposed").
 * Returns white-balanced raw (raw / ASN). A clipped channel becomes the cube of the mean
 * cube root of the other two, plus a chroma offset sampled next to the clipped areas.
 */
export function recoverHighlights(img: RgbImage, asn = ASN_D50, threshold = 0.95): RgbImage {
  const { width: w, height: h, data: raw } = img;
  const n = w * h;
  const wb = new Float32Array(raw.length);
  const inv = asn.map((a) => 1 / a);
  const clipped = new Uint8Array(n * 3);
  const any = new Uint8Array(n);
  let anyClipped = false;
  for (let i = 0; i < n; i++) {
    for (let c = 0; c < 3; c++) {
      const v = raw[i * 3 + c];
      wb[i * 3 + c] = v * inv[c];
      if (v >= threshold) { clipped[i * 3 + c] = 1; any[i] = 1; anyClipped = true; }
    }
  }
  if (!anyClipped) return { width: w, height: h, data: wb };

  const refavg = new Float32Array(raw.length);
  for (let i = 0; i < n; i++) {
    const R = Math.cbrt(Math.max(0, wb[i * 3]));
    const G = Math.cbrt(Math.max(0, wb[i * 3 + 1]));
    const B = Math.cbrt(Math.max(0, wb[i * 3 + 2]));
    refavg[i * 3] = ((G + B) * 0.5) ** 3;
    refavg[i * 3 + 1] = ((R + B) * 0.5) ** 3;
    refavg[i * 3 + 2] = ((R + G) * 0.5) ** 3;
  }

  const near = dilate(any, w, h, 7); // 15x15
  const chroma = [0, 0, 0];
  for (let c = 0; c < 3; c++) {
    let sum = 0, cnt = 0;
    for (let i = 0; i < n; i++) {
      if (near[i] && !clipped[i * 3 + c]) { sum += wb[i * 3 + c] - refavg[i * 3 + c]; cnt++; }
    }
    if (cnt > 30) chroma[c] = sum / cnt;
  }

  for (let i = 0; i < n; i++) {
    for (let c = 0; c < 3; c++) {
      const k = i * 3 + c;
      if (clipped[k]) wb[k] = Math.max(wb[k], refavg[k] + chroma[c]);
    }
  }
  return { width: w, height: h, data: wb };
}

export type DevelopResult = {
  image: RgbImage; // linear ACEScg
  isFlashback: boolean;
  exposureSeconds?: number;
};

/** DNG bytes -> linear ACEScg at half size. */
export function developDng(bytes: Uint8Array, opts: { highlightRecovery?: boolean } = {}): DevelopResult {
  const r = new TiffReader(bytes);
  const info = readDngInfo(r);
  const cfa = findCfa(r);
  if (!cfa) throw new Error('No CFA image in this DNG');
  const half = halfSize(cfa, unpackSamples(cfa));
  const wb = opts.highlightRecovery === false
    ? { ...half, data: half.data.map((v, i) => v / ASN_D50[i % 3]) }
    : recoverHighlights(half);
  transformRgb(wb.data, FM1_WB_TO_ACESCG);
  return {
    image: wb,
    isFlashback: (info.make ?? '').toLowerCase() === 'flashback',
    exposureSeconds: info.exposureSeconds,
  };
}

/** One CFA sample by index, straight from the packed strip (no full unpack). */
function sampleAt(cfa: CfaImage, i: number): number {
  const src = cfa.data;
  switch (cfa.bitsPerSample) {
    case 16: return src[2 * i] | (src[2 * i + 1] << 8);
    case 10: {
      const s = (i >> 2) * 5;
      switch (i & 3) {
        case 0: return (src[s] << 2) | (src[s + 1] >> 6);
        case 1: return ((src[s + 1] & 0x3f) << 4) | (src[s + 2] >> 4);
        case 2: return ((src[s + 2] & 0x0f) << 6) | (src[s + 3] >> 2);
        default: return ((src[s + 3] & 0x03) << 8) | src[s + 4];
      }
    }
    default: {
      let v = 0;
      for (let k = 0, b = i * cfa.bitsPerSample; k < cfa.bitsPerSample; k++, b++) v = (v << 1) | ((src[b >> 3] >> (7 - (b & 7))) & 1);
      return v;
    }
  }
}

/** Random access to a file, so a thumbnail can read just the rows it samples. */
export type ByteSource = { size: number; read(offset: number, length: number): Uint8Array };

export const bytesSource = (b: Uint8Array): ByteSource => ({ size: b.length, read: (o, l) => b.subarray(o, o + l) });

/**
 * A quick, small develop for thumbnails: the same pipeline as developDng, but reading only every
 * n-th CFA quad (and, from a ByteSource, only those rows of the file), so the long edge is about
 * maxEdge. Far faster than developing, or even loading, the whole frame.
 */
export function developDngSmall(input: Uint8Array | ByteSource, maxEdge = 420): DevelopResult {
  const src = input instanceof Uint8Array ? bytesSource(input) : input;
  // The header and IFDs sit before the raw strip in camera files; read up to 1 MB of it.
  const head = src.read(0, Math.min(src.size, 1 << 20));
  const r = new TiffReader(head);
  const info = readDngInfo(r);
  const lay = findCfaLayout(r);
  if (!lay) throw new Error('No CFA image in this DNG');
  const { width, height, bitsPerSample: bits, offset, cfaPattern: pat } = lay;
  if (offset + Math.ceil((width * height * bits) / 8) > src.size) throw new Error('Raw strip truncated');
  const rowBytes = (width * bits) / 8;
  const rowAligned = Number.isInteger(rowBytes) && (bits !== 10 || width % 4 === 0);
  const qw = width >> 1, qh = height >> 1;
  const step = Math.max(1, Math.floor(Math.max(qw, qh) / maxEdge));
  const w = Math.floor(qw / step), h = Math.floor(qh / step);
  const black = SENSOR_BLACK, white = lay.whiteLevel ?? SENSOR_WHITE, scale = 1 / (white - black);
  const out = new Float32Array(w * h * 3);
  // Whole file in memory, or rows that don't start on a byte boundary: sample from the full strip.
  const whole = !rowAligned || input instanceof Uint8Array
    ? { ...lay, data: src.read(offset, Math.ceil((width * height * bits) / 8)) } as CfaImage : null;
  for (let y = 0; y < h; y++) {
    const row0 = 2 * y * step;
    // Two CFA rows per quad row: read just those (or index into the whole strip).
    const chunk = whole ?? { ...lay, data: src.read(offset + row0 * rowBytes, 2 * rowBytes) } as CfaImage;
    const r0 = whole ? row0 * width : 0, r1 = r0 + width;
    for (let x = 0; x < w; x++) {
      const c0 = 2 * x * step;
      const idx = [r0 + c0, r0 + c0 + 1, r1 + c0, r1 + c0 + 1];
      let R = 0, G = 0, B = 0;
      for (let k = 0; k < 4; k++) {
        let v = (sampleAt(chunk, idx[k]) - black) * scale;
        v = v < 0 ? 0 : v > 1 ? 1 : v;
        if (pat[k] === 0) R = v; else if (pat[k] === 2) B = v; else G += v * 0.5;
      }
      const o = (y * w + x) * 3;
      out[o] = R; out[o + 1] = G; out[o + 2] = B;
    }
  }
  const wb = recoverHighlights({ width: w, height: h, data: out });
  transformRgb(wb.data, FM1_WB_TO_ACESCG);
  return { image: wb, isFlashback: (info.make ?? '').toLowerCase() === 'flashback', exposureSeconds: info.exposureSeconds };
}
