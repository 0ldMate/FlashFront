// Image buffers and the OpenCV-style filters the effects need, on the CPU.
// Each matches the cv2 call LoFi Logic uses (border handling, kernel sizes), so the
// parity tests can compare against the Python reference.

export type Img = { width: number; height: number; channels: number; data: Float32Array };

export const makeImg = (width: number, height: number, channels = 3, data?: Float32Array): Img => ({
  width, height, channels, data: data ?? new Float32Array(width * height * channels),
});
export const cloneImg = (a: Img): Img => ({ ...a, data: a.data.slice() });

/** Index for BORDER_REFLECT_101 (cv2's default): -1 -> 1, n -> n-2. */
export function reflect101(i: number, n: number): number {
  if (n === 1) return 0;
  while (i < 0 || i >= n) i = i < 0 ? -i : 2 * n - 2 - i;
  return i;
}
const replicate = (i: number, n: number) => (i < 0 ? 0 : i >= n ? n - 1 : i);

/** Separable correlation with kernels kx, ky (anchor at centre), BORDER_REFLECT_101. */
export function sepFilter(src: Img, kx: Float32Array | number[], ky: Float32Array | number[]): Img {
  const { width: w, height: h, channels: c } = src;
  const tmp = new Float32Array(src.data.length);
  const out = new Float32Array(src.data.length);
  const rx = (kx.length - 1) >> 1, ry = (ky.length - 1) >> 1;
  const xIdx = new Int32Array(w * kx.length);
  for (let x = 0; x < w; x++) for (let k = 0; k < kx.length; k++) xIdx[x * kx.length + k] = reflect101(x + k - rx, w);
  for (let y = 0; y < h; y++) {
    const row = y * w;
    for (let x = 0; x < w; x++) {
      for (let ch = 0; ch < c; ch++) {
        let s = 0;
        for (let k = 0; k < kx.length; k++) s += kx[k] * src.data[(row + xIdx[x * kx.length + k]) * c + ch];
        tmp[(row + x) * c + ch] = s;
      }
    }
  }
  for (let y = 0; y < h; y++) {
    for (let k = 0; k < ky.length; k++) {
      const sy = reflect101(y + k - ry, h);
      const wk = ky[k];
      const so = sy * w * c, oo = y * w * c;
      for (let i = 0; i < w * c; i++) out[oo + i] += wk * tmp[so + i];
    }
  }
  return { width: w, height: h, channels: c, data: out };
}

/** cv2.getGaussianKernel for float images: size round(8*sigma+1) | 1. */
export function gaussianKernel(sigma: number): Float32Array {
  const n = Math.max(1, Math.round(sigma * 8 + 1) | 1);
  const k = new Float32Array(n);
  const c = (n - 1) / 2;
  let sum = 0;
  for (let i = 0; i < n; i++) { const v = Math.exp(-((i - c) ** 2) / (2 * sigma * sigma)); k[i] = v; sum += v; }
  for (let i = 0; i < n; i++) k[i] /= sum;
  return k;
}

/** cv2.GaussianBlur(img, (0,0), sigma). */
export function gaussianBlur(src: Img, sigma: number): Img {
  if (sigma <= 0) return cloneImg(src);
  const k = gaussianKernel(sigma);
  return sepFilter(src, k, k);
}

/** Separable exp(-|x|/lam) blur (kernels.exp_blur). */
export function expBlur(src: Img, lam: number): Img {
  if (lam <= 0) return cloneImg(src);
  const r = Math.max(1, Math.round(lam * 4));
  const k = new Float32Array(2 * r + 1);
  let s = 0;
  for (let i = -r; i <= r; i++) { k[i + r] = Math.exp(-Math.abs(i) / lam); s += k[i + r]; }
  for (let i = 0; i < k.length; i++) k[i] /= s;
  return sepFilter(src, k, k);
}

/** Average within a disc of the given radius (kernels.disc_blur, cv2.filter2D). */
export function discBlur(src: Img, radius: number): Img {
  if (radius <= 0) return cloneImg(src);
  const r = Math.max(1, Math.round(radius));
  const offs: [number, number][] = [];
  for (let dy = -r; dy <= r; dy++) for (let dx = -r; dx <= r; dx++) if (dx * dx + dy * dy <= r * r) offs.push([dx, dy]);
  const wgt = 1 / offs.length;
  const { width: w, height: h, channels: c } = src;
  const out = new Float32Array(src.data.length);
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
    const o = (y * w + x) * c;
    for (const [dx, dy] of offs) {
      const s = (reflect101(y + dy, h) * w + reflect101(x + dx, w)) * c;
      for (let ch = 0; ch < c; ch++) out[o + ch] += src.data[s + ch] * wgt;
    }
  }
  return { width: w, height: h, channels: c, data: out };
}

/** cv2.resize INTER_LINEAR (half-pixel centres, edge clamp). */
export function resizeLinear(src: Img, dw: number, dh: number): Img {
  const { width: w, height: h, channels: c } = src;
  const out = new Float32Array(dw * dh * c);
  const sx = w / dw, sy = h / dh;
  const xs = new Int32Array(dw), xf = new Float32Array(dw);
  for (let x = 0; x < dw; x++) {
    let f = (x + 0.5) * sx - 0.5;
    let i = Math.floor(f); f -= i;
    if (i < 0) { i = 0; f = 0; }
    if (i >= w - 1) { i = w - 1; f = 0; }
    xs[x] = i; xf[x] = f;
  }
  for (let y = 0; y < dh; y++) {
    let fy = (y + 0.5) * sy - 0.5;
    let iy = Math.floor(fy); fy -= iy;
    if (iy < 0) { iy = 0; fy = 0; }
    if (iy >= h - 1) { iy = h - 1; fy = 0; }
    const iy1 = Math.min(iy + 1, h - 1);
    for (let x = 0; x < dw; x++) {
      const x0 = xs[x], x1 = Math.min(x0 + 1, w - 1), fx = xf[x];
      for (let ch = 0; ch < c; ch++) {
        const a = src.data[(iy * w + x0) * c + ch], b = src.data[(iy * w + x1) * c + ch];
        const d = src.data[(iy1 * w + x0) * c + ch], e = src.data[(iy1 * w + x1) * c + ch];
        const top = a + (b - a) * fx, bot = d + (e - d) * fx;
        out[(y * dw + x) * c + ch] = top + (bot - top) * fy;
      }
    }
  }
  return { width: dw, height: dh, channels: c, data: out };
}

/** Area-weighted downscale (cv2.resize INTER_AREA when shrinking). */
export function resizeArea(src: Img, dw: number, dh: number): Img {
  const { width: w, height: h, channels: c } = src;
  const tabs = (n: number, dn: number) => {
    const scale = n / dn;
    const t: { d: number; s: number; a: number }[][] = [];
    for (let d = 0; d < dn; d++) {
      const f0 = d * scale, f1 = f0 + scale;
      const row: { d: number; s: number; a: number }[] = [];
      for (let s = Math.floor(f0); s < Math.ceil(f1 - 1e-9) && s < n; s++) {
        const a = Math.min(f1, s + 1) - Math.max(f0, s);
        if (a > 1e-9) row.push({ d, s, a: a / scale });
      }
      t.push(row);
    }
    return t;
  };
  const tx = tabs(w, dw), ty = tabs(h, dh);
  const out = new Float32Array(dw * dh * c);
  for (let y = 0; y < dh; y++) for (const ey of ty[y]) for (let x = 0; x < dw; x++) for (const ex of tx[x]) {
    const wgt = ey.a * ex.a;
    const so = (ey.s * w + ex.s) * c, oo = (y * dw + x) * c;
    for (let ch = 0; ch < c; ch++) out[oo + ch] += src.data[so + ch] * wgt;
  }
  return { width: dw, height: dh, channels: c, data: out };
}

/** 3x3 median per channel, BORDER_REPLICATE (cv2.medianBlur). */
export function median3(src: Img): Img {
  const { width: w, height: h, channels: c } = src;
  const out = new Float32Array(src.data.length);
  const v = new Float32Array(9);
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) for (let ch = 0; ch < c; ch++) {
    let k = 0;
    for (let dy = -1; dy <= 1; dy++) for (let dx = -1; dx <= 1; dx++)
      v[k++] = src.data[(replicate(y + dy, h) * w + replicate(x + dx, w)) * c + ch];
    v.sort();
    out[(y * w + x) * c + ch] = v[4];
  }
  return { width: w, height: h, channels: c, data: out };
}

/** cv2.bilateralFilter for a single-channel float image, including its exp lookup table. */
export function bilateral1(src: Img, d: number, sigmaColor: number, sigmaSpace: number): Img {
  const { width: w, height: h } = src;
  let min = Infinity, max = -Infinity;
  for (const v of src.data) { if (v < min) min = v; if (v > max) max = v; }
  if (Math.abs(max - min) < 1.1920929e-7) return cloneImg(src);
  const radius = d <= 0 ? Math.round(sigmaSpace * 1.5) : d >> 1;
  const gc = -0.5 / (sigmaColor * sigmaColor), gs = -0.5 / (sigmaSpace * sigmaSpace);
  const bins = 4096;
  const scaleIndex = bins / (max - min);
  const lut = new Float32Array(bins + 2);
  for (let i = 0; i < bins + 2; i++) { const v = i / scaleIndex; lut[i] = Math.exp(v * v * gc); }
  const offs: number[][] = [];
  for (let i = -radius; i <= radius; i++) for (let j = -radius; j <= radius; j++) {
    const r = Math.sqrt(i * i + j * j);
    if (r > radius) continue;
    offs.push([i, j, Math.exp(r * r * gs)]);
  }
  const out = new Float32Array(w * h);
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
    const v0 = src.data[y * w + x];
    let sum = 0, wsum = 0;
    for (const [i, j, sw] of offs) {
      const v = src.data[reflect101(y + i, h) * w + reflect101(x + j, w)];
      let a = Math.abs(v - v0) * scaleIndex;
      const idx = Math.floor(a); a -= idx;
      const wv = sw * (lut[idx] + a * (lut[idx + 1] - lut[idx]));
      sum += v * wv; wsum += wv;
    }
    out[y * w + x] = sum / wsum;
  }
  return { width: w, height: h, channels: 1, data: out };
}

export function getChannel(img: Img, ch: number): Img {
  const n = img.width * img.height;
  const out = new Float32Array(n);
  for (let i = 0; i < n; i++) out[i] = img.data[i * img.channels + ch];
  return { width: img.width, height: img.height, channels: 1, data: out };
}

export function setChannel(img: Img, ch: number, src: Img) {
  const n = img.width * img.height;
  for (let i = 0; i < n; i++) img.data[i * img.channels + ch] = src.data[i];
}
