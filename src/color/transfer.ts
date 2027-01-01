// White balance, ACEScct, sRGB and the no-LUT tone curve.
// Port of LoFi Logic's core/processor.py and core/kernels.py (GPL-3.0).

import { XYZ_D60_TO_ACESCG, type Mat3 } from './matrices';

export const BASE_KELVIN = 5500;

/** CIE daylight locus (no 1.4388/1.438 correction, like colour-science). */
function cieDaylightXy(t: number): [number, number] {
  const x = t <= 7000
    ? -4.607e9 / t ** 3 + 2.9678e6 / t ** 2 + 0.09911e3 / t + 0.244063
    : -2.0064e9 / t ** 3 + 1.9018e6 / t ** 2 + 0.24748e3 / t + 0.23704;
  return [x, -3 * x * x + 2.87 * x - 0.275];
}

/** Kang et al. 2002 Planckian approximation. */
function kangXy(t: number): [number, number] {
  const x = t <= 4000
    ? -0.2661239e9 / t ** 3 - 0.2343589e6 / t ** 2 + 0.8776956e3 / t + 0.17991
    : -3.0258469e9 / t ** 3 + 2.1070379e6 / t ** 2 + 0.2226347e3 / t + 0.24039;
  const y = t <= 2222
    ? -1.1063814 * x ** 3 - 1.3481102 * x ** 2 + 2.18555832 * x - 0.20219683
    : t <= 4000
      ? -0.9549476 * x ** 3 - 1.37418593 * x ** 2 + 2.09137015 * x - 0.16748867
      : 3.081758 * x ** 3 - 5.8733867 * x ** 2 + 3.75112997 * x - 0.37001483;
  return [x, y];
}

function planckianXyz(cct: number): [number, number, number] {
  const [x, y] = cct >= 4000 ? cieDaylightXy(cct) : kangXy(cct);
  return [x / y, 1, (1 - x - y) / y];
}

const apply3 = (m: Mat3, v: [number, number, number]): [number, number, number] => [
  m[0] * v[0] + m[1] * v[1] + m[2] * v[2],
  m[3] * v[0] + m[4] * v[1] + m[5] * v[2],
  m[6] * v[0] + m[7] * v[1] + m[8] * v[2],
];

/** Per-channel ACEScg gain to move white balance from baseK to targetK, G normalised to 1. */
export function kelvinToAcescgGain(targetK: number, baseK = BASE_KELVIN): [number, number, number] {
  const b = apply3(XYZ_D60_TO_ACESCG, planckianXyz(baseK));
  const t = apply3(XYZ_D60_TO_ACESCG, planckianXyz(targetK));
  const g = [b[0] / t[0], b[1] / t[1], b[2] / t[2]];
  return [g[0] / g[1], 1, g[2] / g[1]];
}

/** Green-magenta. Positive = magenta (less green). */
export const tintToAcescgGain = (tint: number): [number, number, number] => [1, 1 / (1 + tint * 0.018), 1];

export const acescctEncode = (v: number): number => {
  const x = Math.max(v, 1e-10);
  return x <= 0.0078125 ? 10.5402377416545 * x + 0.0729055341958355 : (Math.log2(x) + 9.72) / 17.52;
};

export const acescctDecode = (v: number): number =>
  v < 0.155251141552511 ? (v - 0.0729055341958355) / 10.5402377416545 : 2 ** (v * 17.52 - 9.72);

export const srgbOetf = (v: number): number => {
  const x = v < 0 ? 0 : v > 1 ? 1 : v;
  return x <= 0.0031308 ? 12.92 * x : 1.055 * x ** (1 / 2.4) - 0.055;
};

export const srgbEotf = (v: number): number => {
  const x = v < 0 ? 0 : v > 1 ? 1 : v;
  return x <= 0.04045 ? x / 12.92 : ((x + 0.055) / 1.055) ** 2.4;
};

/** Stops above 18% grey -> ACEScct, for the bloom/halation thresholds. */
export const stopsAboveMidGreyToAcescct = (stops: number): number =>
  (Math.log2(Math.max(0.18 * 2 ** stops, 1e-10)) + 9.72) / 17.52;

/** Profile tone curve as (in, out) pairs; used when no LUT is active. */
export const PROFILE_TONE_CURVE = [0, 0, 0.02, 0.02, 0.06, 0.1, 0.2, 0.42, 0.4, 0.7, 0.78, 0.95, 1, 1];

export const TONE_LUT = (() => {
  const n = 4096, xs: number[] = [], ys: number[] = [];
  for (let i = 0; i < PROFILE_TONE_CURVE.length; i += 2) { xs.push(PROFILE_TONE_CURVE[i]); ys.push(PROFILE_TONE_CURVE[i + 1]); }
  const lut = new Float32Array(n);
  for (let i = 0; i < n; i++) {
    const x = Math.fround(i / (n - 1));
    let k = 0;
    while (k < xs.length - 2 && x > xs[k + 1]) k++;
    lut[i] = ys[k] + ((ys[k + 1] - ys[k]) * (x - xs[k])) / (xs[k + 1] - xs[k]);
  }
  return lut;
})();

export const applyToneCurve = (x: number): number => {
  const n = TONE_LUT.length;
  let i = Math.trunc(x * (n - 1));
  i = i < 0 ? 0 : i > n - 1 ? n - 1 : i;
  return TONE_LUT[i];
};

/** Row-vector matrices (out = in @ M), as colour-science's RGB_to_RGB returns them, CAT02. */
export const ACESCG_TO_PROPHOTO: Mat3 = [
  0.8550006747245789, 0.05183567479252815, -0.007084489334374666,
  0.033093180507421494, 0.9368420243263245, 0.0018182897474616766,
  0.1120852530002594, 0.011281534098088741, 1.0055404901504517,
];
export const PROPHOTO_TO_LINSRGB: Mat3 = [
  2.036491632461548, -0.22571797668933868, -0.010545128956437111,
  -0.7375906705856323, 1.2231764793395996, -0.13487984240055084,
  -0.29925987124443054, 0.002725224709138274, 1.1452101469039917,
];
