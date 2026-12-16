// Colour constants for the Flashback ONE35 V2, from LoFi Logic's core/processor.py (GPL-3.0).

export type Mat3 = [number, number, number, number, number, number, number, number, number];

export const mul3 = (a: Mat3, b: Mat3): Mat3 => {
  const o = new Array(9).fill(0) as Mat3;
  for (let r = 0; r < 3; r++)
    for (let c = 0; c < 3; c++)
      o[r * 3 + c] = a[r * 3] * b[c] + a[r * 3 + 1] * b[3 + c] + a[r * 3 + 2] * b[6 + c];
  return o;
};

/** Sensor black and white level (10-bit). */
export const SENSOR_BLACK = 64;
export const SENSOR_WHITE = 1023;
export const SENSOR_WIDTH = 4144;
export const SENSOR_HEIGHT = 3088;
/** Long edge of the half-size develop; effects are tuned to this pixel scale. */
export const WORKING_LONG_EDGE = 2072;

/** AsShotNeutral under D50. */
export const ASN_D50: [number, number, number] = [0.541, 1.0, 0.597];

/** ForwardMatrix1: (raw / ASN) -> XYZ_D50. */
export const FM1: Mat3 = [
  0.53086, 0.22116, 0.21219,
  0.0857, 0.9893, -0.075,
  0.04526, -0.37228, 1.15192,
];

export const BRADFORD_D50_TO_D60: Mat3 = [
  0.987224, -0.00611327, 0.0159533,
  -0.00759836, 1.00186, 0.00533002,
  0.00307257, -0.00509595, 1.08168,
];

export const XYZ_D60_TO_ACESCG: Mat3 = [
  1.6410233797, -0.3248032942, -0.2364246952,
  -0.6636628587, 1.6153315917, 0.0167563477,
  0.0117218943, -0.008284442, 0.9883948585,
];

export const ACESCG_TO_LINSRGB: Mat3 = [
  1.70505, -0.62179, -0.08326,
  -0.13026, 1.1408, -0.01055,
  -0.024, -0.12897, 1.15297,
];

export const XYZ_D50_TO_ACESCG = mul3(XYZ_D60_TO_ACESCG, BRADFORD_D50_TO_D60);
/** (raw / ASN) -> ACEScg, used after highlight recovery. */
export const FM1_WB_TO_ACESCG = mul3(XYZ_D50_TO_ACESCG, FM1);

/** Apply a 3x3 matrix in place to interleaved RGB floats. */
export function transformRgb(px: Float32Array, m: Mat3): Float32Array {
  for (let i = 0; i < px.length; i += 3) {
    const r = px[i], g = px[i + 1], b = px[i + 2];
    px[i] = m[0] * r + m[1] * g + m[2] * b;
    px[i + 1] = m[3] * r + m[4] * g + m[5] * b;
    px[i + 2] = m[6] * r + m[7] * g + m[8] * b;
  }
  return px;
}
