// Film effects on the CPU. Port of LoFi Logic's core/effects.py and core/kernels.py (GPL-3.0).

import { acescctEncode } from '../color/transfer';
import {
  bilateral1, cloneImg, discBlur, expBlur, gaussianBlur, getChannel, makeImg, median3,
  resizeArea, resizeLinear, setChannel, type Img,
} from './image';

/** Cosine vignette; red darkens a bit more and blue a bit less, so edges go slightly cool. */
export function applyVignette(img: Img, strength = 0.5, colorShift = 0.05, feather = 1): Img {
  if (strength <= 0) return img;
  const { width: w, height: h } = img;
  const out = makeImg(w, h);
  for (let y = 0; y < h; y++) {
    const yy = h > 1 ? -1 + (2 * y) / (h - 1) : -1;
    for (let x = 0; x < w; x++) {
      const xx = w > 1 ? -1 + (2 * x) / (w - 1) : -1;
      const rn = Math.min(1, Math.max(0, Math.sqrt(xx * xx + yy * yy) / Math.SQRT2));
      let fall = Math.max(0, 0.5 * (1 + Math.cos(Math.PI * rn)));
      if (feather !== 1) fall = fall ** feather;
      const dark = 1 - strength * (1 - fall), edge = 1 - fall;
      const o = (y * w + x) * 3;
      out.data[o] = Math.max(0, img.data[o] * (dark - colorShift * edge));
      out.data[o + 1] = Math.max(0, img.data[o + 1] * dark);
      out.data[o + 2] = Math.max(0, img.data[o + 2] * (dark + colorShift * 0.4 * edge));
    }
  }
  return out;
}

/** Bloom at 1/4 resolution, additive (the render runs it on linear ACEScg). */
export function applyBloom(img: Img, strength = 0.3, threshold = 0.6): Img {
  if (strength <= 0) return img;
  const { width: w, height: h } = img;
  const bw = Math.max(4, Math.floor(w / 4)), bh = Math.max(4, Math.floor(h / 4));
  const small = resizeArea(img, bw, bh);
  const src = makeImg(bw, bh);
  for (let i = 0; i < bw * bh; i++) {
    const r = small.data[i * 3], g = small.data[i * 3 + 1], b = small.data[i * 3 + 2];
    const luma = 0.2722 * r + 0.6741 * g + 0.0537 * b;
    const m = Math.min(1, Math.max(0, (acescctEncode(luma) - threshold) / Math.max(0.01, 1 - threshold)));
    src.data[i * 3] = r * m; src.data[i * 3 + 1] = g * m; src.data[i * 3 + 2] = b * m;
  }
  const sigma = Math.max(2, Math.floor(Math.max(bw, bh) / 5));
  const layer = resizeLinear(gaussianBlur(src, sigma), w, h);
  const out = makeImg(w, h);
  for (let i = 0; i < out.data.length; i++) out.data[i] = Math.max(0, img.data[i] + layer.data[i] * strength);
  return out;
}

// ---- chroma noise reduction (Lab) ----
const ACESCG_TO_XYZ_D60 = [0.6624541811, 0.1340042065, 0.1561876744, 0.2722287168, 0.6740817658, 0.0536895174, -0.0055746495, 0.0040607335, 1.0103391685];
const XYZ_D60_TO_ACESCG = [1.6410233797, -0.3248032942, -0.2364246952, -0.6636628587, 1.6153315917, 0.0167563477, 0.0117218943, -0.008284442, 0.9883948585];
const D60_WHITE = [0.95265, 1.0, 1.00883];
const DELTA3 = (6 / 29) ** 3, SLOPE = (29 / 6) ** 2 / 3;
const fLab = (t: number) => (t > DELTA3 ? Math.cbrt(Math.max(t, 0)) : SLOPE * t + 4 / 29);
const fLabInv = (t: number) => (t > 6 / 29 ? t ** 3 : (t - 4 / 29) / SLOPE);

export function cnrSigmaColor(sigma: number) { return Math.max(15, sigma * 3); }

/** Chroma NR: 3x3 despike clamp, then bilateral on a* and b* in Lab; L* untouched. ACEScg in and out. */
export function reduceColorNoise(img: Img, sigma = 0.7, despike: [number, number] = [0, 0]): Img {
  const n = img.width * img.height;
  const lab = makeImg(img.width, img.height);
  for (let i = 0; i < n; i++) {
    const p = i * 3, m = ACESCG_TO_XYZ_D60;
    const r = img.data[p], g = img.data[p + 1], b = img.data[p + 2];
    const X = Math.max(0, m[0] * r + m[1] * g + m[2] * b) / D60_WHITE[0];
    const Y = Math.max(0, m[3] * r + m[4] * g + m[5] * b) / D60_WHITE[1];
    const Z = Math.max(0, m[6] * r + m[7] * g + m[8] * b) / D60_WHITE[2];
    const fx = fLab(X), fy = fLab(Y), fz = fLab(Z);
    lab.data[p] = 116 * fy - 16; lab.data[p + 1] = 500 * (fx - fy); lab.data[p + 2] = 200 * (fy - fz);
  }
  const [thrGreen, thrOther] = despike;
  if (thrGreen > 0) {
    const a = getChannel(lab, 1), b = getChannel(lab, 2);
    const ma = median3(a), mb = median3(b);
    for (let i = 0; i < n; i++) {
      lab.data[i * 3 + 1] = Math.min(Math.max(a.data[i], ma.data[i] - thrGreen), ma.data[i] + thrOther);
      lab.data[i * 3 + 2] = Math.min(Math.max(b.data[i], mb.data[i] - thrOther), mb.data[i] + thrOther);
    }
  }
  if (sigma > 0) {
    let d = Math.max(5, Math.trunc(sigma) * 2 + 3);
    if (d % 2 === 0) d++;
    const sc = cnrSigmaColor(sigma);
    for (const ch of [1, 2]) setChannel(lab, ch, bilateral1(getChannel(lab, ch), d, sc, sigma));
  }
  const out = makeImg(img.width, img.height);
  for (let i = 0; i < n; i++) {
    const p = i * 3;
    const fy = (lab.data[p] + 16) / 116;
    const X = fLabInv(lab.data[p + 1] / 500 + fy) * D60_WHITE[0];
    const Y = fLabInv(fy) * D60_WHITE[1];
    const Z = fLabInv(fy - lab.data[p + 2] / 200) * D60_WHITE[2];
    const m = XYZ_D60_TO_ACESCG;
    out.data[p] = m[0] * X + m[1] * Y + m[2] * Z;
    out.data[p + 1] = m[3] * X + m[4] * Y + m[5] * Z;
    out.data[p + 2] = m[6] * X + m[7] * Y + m[8] * Z;
  }
  return out;
}

// ---- halation (baked in once at load) ----
/** (radius_mult, thresh_offset, weight, green_frac, blue_frac, kind) per scale. */
export const HALATION_SCALES: [number, number, number, number, number, 'disc' | 'exp'][] = [
  [1.0, 0.0, 1.0, 0.45, 0.12, 'disc'],
  [2.5, 0.1, 0.18, 0.28, 0.05, 'exp'],
  [5.0, 0.2, 0.07, 0.16, 0.02, 'exp'],
];

export function halationScaleTint(gf: number, bf: number, weight: number, warmthPct: number): [number, number, number] {
  const e = Math.max(warmthPct, 0) / 100;
  return [weight, weight * gf ** e, weight * bf ** e];
}

export function applyHalation(img: Img, threshold = 0.65, blurRadius = 8, strength = 0.5, warmthPct = 100): Img {
  const { width: w, height: h } = img;
  const n = w * h;
  const grayLog = new Float32Array(n);
  for (let i = 0; i < n; i++) grayLog[i] = acescctEncode(Math.max(img.data[i * 3], img.data[i * 3 + 1], img.data[i * 3 + 2]));
  const glow = new Float32Array(n * 3);
  for (const [rm, toff, weight, gf, bf, kind] of HALATION_SCALES) {
    const tint = halationScaleTint(gf, bf, weight, warmthPct);
    const thr = Math.min(threshold + toff, 0.98);
    const mask = makeImg(w, h, 1);
    for (let i = 0; i < n; i++) mask.data[i] = 1 / (1 + Math.exp(-20 * (grayLog[i] - thr)));
    const m = gaussianBlur(mask, 2);
    const hl = makeImg(w, h);
    for (let i = 0; i < n; i++) for (let c = 0; c < 3; c++) hl.data[i * 3 + c] = img.data[i * 3 + c] * m.data[i] * tint[c];
    const small = resizeArea(hl, Math.max(4, Math.floor(w / 2)), Math.max(4, Math.floor(h / 2)));
    const size = blurRadius * rm * 0.5;
    const blurred = kind === 'disc' ? discBlur(small, size) : expBlur(small, size);
    const up = resizeLinear(blurred, w, h);
    for (let i = 0; i < glow.length; i++) glow[i] += up.data[i];
  }
  const out = makeImg(w, h);
  for (let i = 0; i < glow.length; i++) out.data[i] = Math.max(0, img.data[i] + glow[i] * strength);
  return out;
}

// ---- post-LUT, display-referred ----
const CA_SAMPLES = 16;

function bilinearEdge(img: Img, x: number, y: number, out: number[]) {
  const { width: w, height: h } = img;
  x = Math.min(Math.max(x, 0), w - 1); y = Math.min(Math.max(y, 0), h - 1);
  const x0 = Math.floor(x), y0 = Math.floor(y), x1 = Math.min(x0 + 1, w - 1), y1 = Math.min(y0 + 1, h - 1);
  const fx = x - x0, fy = y - y0;
  for (let c = 0; c < 3; c++) {
    const a = img.data[(y0 * w + x0) * 3 + c], b = img.data[(y0 * w + x1) * 3 + c];
    const d = img.data[(y1 * w + x0) * 3 + c], e = img.data[(y1 * w + x1) * 3 + c];
    const t = a + (b - a) * fx, u = d + (e - d) * fx;
    out[c] = t + (u - t) * fy;
  }
}

/** Lateral CA over 16 wavelengths: red unshifted, blue magnified by (1 + scale). */
export function applyChromaticAberration(img: Img, scale: number): Img {
  if (scale <= 0) return cloneImg(img);
  const { width: w, height: h } = img;
  const cx = w * 0.5, cy = h * 0.5, s2 = 2 * 0.25 * 0.25;
  const bands = Array.from({ length: CA_SAMPLES }, (_, k) => {
    const t = Math.fround(k / (CA_SAMPLES - 1));
    return { sc: 1 / (1 + scale * t), wgt: [Math.exp(-(t ** 2) / s2), Math.exp(-((t - 0.5) ** 2) / s2), Math.exp(-((t - 1) ** 2) / s2)] };
  });
  const wsum = [0, 1, 2].map((c) => bands.reduce((s, b) => s + b.wgt[c], 0));
  const out = makeImg(w, h);
  const px = [0, 0, 0];
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
    const dx = x - cx, dy = y - cy, o = (y * w + x) * 3;
    for (const b of bands) {
      bilinearEdge(img, cx + dx * b.sc, cy + dy * b.sc, px);
      for (let c = 0; c < 3; c++) out.data[o + c] += px[c] * b.wgt[c];
    }
    for (let c = 0; c < 3; c++) out.data[o + c] /= wsum[c];
  }
  return out;
}

export function applyEdgeSoftness(img: Img, sigma: number, strength: number, start: number): Img {
  if (strength <= 0 || sigma <= 0) return cloneImg(img);
  const { width: w, height: h } = img;
  const blurred = gaussianBlur(img, sigma);
  const cx = w * 0.5, cy = h * 0.5, rmax = Math.max(Math.hypot(cx, cy), 1e-6);
  const out = makeImg(w, h);
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
    const r = Math.hypot(x - cx, y - cy) / rmax;
    const t = Math.min(1, Math.max(0, (r - start) / Math.max(1 - start, 1e-6)));
    const wb = t * t * (3 - 2 * t) * strength;
    const o = (y * w + x) * 3;
    for (let c = 0; c < 3; c++) out.data[o + c] = img.data[o + c] * (1 - wb) + blurred.data[o + c] * wb;
  }
  return out;
}

export const applySoftness = (img: Img, sigma = 0.5) => gaussianBlur(img, sigma);

export function applySharpen(img: Img, strength = 0.5, radius = 1): Img {
  const b = gaussianBlur(img, radius);
  const out = makeImg(img.width, img.height);
  for (let i = 0; i < out.data.length; i++) out.data[i] = img.data[i] + (img.data[i] - b.data[i]) * strength;
  return out;
}

/** Grain blend with luma-based highlight bias (kernels.apply_grain). */
export function applyGrain(img: Img, grain: Img, intensity = 1, highlightBias = 0, minGrain = 0.2): Img {
  const out = makeImg(img.width, img.height);
  for (let i = 0; i < out.data.length; i++) {
    const v = img.data[i];
    const delta = (2 * grain.data[i] - 1) * intensity;
    const weight = (1 - highlightBias) * (1 - v) + highlightBias * v;
    out.data[i] = Math.min(1, Math.max(0, v + delta * (minGrain + weight * (1 - minGrain))));
  }
  return out;
}

/** Tile grain textures over the frame with random picks and flips (processor._generate_grain_layer). */
export function makeGrainLayer(w: number, h: number, tiles: Img[], random: () => number = Math.random): Img {
  const out = makeImg(w, h);
  if (!tiles.length) { out.data.fill(0.5); return out; }
  const th = tiles[0].height, tw = tiles[0].width;
  for (let y = 0; y < h; y += th) for (let x = 0; x < w; x += tw) {
    const t = tiles[Math.floor(random() * tiles.length)];
    const fx = random() > 0.5, fy = random() > 0.5;
    for (let j = 0; j < Math.min(th, h - y); j++) for (let i = 0; i < Math.min(tw, w - x); i++) {
      const sx = fx ? t.width - 1 - i : i, sy = fy ? t.height - 1 - j : j;
      const s = (sy * t.width + sx) * 3, o = ((y + j) * w + x + i) * 3;
      out.data[o] = t.data[s]; out.data[o + 1] = t.data[s + 1]; out.data[o + 2] = t.data[s + 2];
    }
  }
  return out;
}
