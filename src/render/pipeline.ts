// Render a developed ACEScg intermediate to display sRGB.
// Port of FlashbackProcessor._render in LoFi Logic's core/processor.py (GPL-3.0), CPU path.

import { lutTetrahedral, lutTrilinear, type Lut3d } from '../color/lut';
import { WORKING_LONG_EDGE } from '../color/matrices';
import {
  acescctEncode, ACESCG_TO_PROPHOTO, applyToneCurve, BASE_KELVIN, kelvinToAcescgGain,
  PROPHOTO_TO_LINSRGB, srgbEotf, srgbOetf, stopsAboveMidGreyToAcescct, tintToAcescgGain,
} from '../color/transfer';
import {
  applyBloom, applyChromaticAberration, applyEdgeSoftness, applyGrain, applyHalation, applySharpen,
  applySoftness, applyVignette, reduceColorNoise,
} from './effects';
import { makeImg, type Img } from './image';
import type { Frame, GpuRenderer } from '../gpu/renderer';
import {
  caPixelsToScale, cnrDespikeThresholds, cnrPctToSigma, grainHighlightBias, pct,
  vignetteColorPctToShift, vignetteCurveToPower, type ImageAdjustments, type VibeConfig,
} from './vibes';

export const spatialScale = (img: Img) => Math.max(img.width, img.height) / WORKING_LONG_EDGE;

/** Halation is slow and doesn't depend on the sliders, so it's baked into the intermediate once at load. */
export function bakeHalation(img: Img, v: VibeConfig): Img {
  if (!(v.enableHalation && v.halationStrengthPct > 0)) return img;
  return applyHalation(img, stopsAboveMidGreyToAcescct(v.halationThresholdStops),
    v.halationBlurRadius * spatialScale(img), pct(v.halationStrengthPct), v.halationWarmthPct);
}

export type RenderInput = {
  intermediate: Img; // linear ACEScg, halation baked in
  vibe: VibeConfig;
  adjustments: ImageAdjustments;
  lut?: Lut3d | null;
  /** Grain layer the same size as the image, from makeGrainLayer; none = no grain. */
  grainLayer?: Img | null;
  /** exposure seconds from the DNG, for reverse-AE */
  exposureSeconds?: number;
  lutInterpolation?: 'tetrahedral' | 'trilinear';
};

/** Exposure, WB, tint and the pre-LUT EV shifts as one linear RGB gain. */
export function gains(inp: Pick<RenderInput, 'vibe' | 'adjustments' | 'exposureSeconds'>) {
  const { vibe: v, adjustments: a } = inp;

  const f = v.reverseAeStrength;
  const revGain = v.enableReverseAutoexposure && inp.exposureSeconds && inp.exposureSeconds > 0
    ? v.reverseAutoexposureTRef / inp.exposureSeconds : 1;
  const revEv = revGain > 0 ? Math.log2(revGain) : 0;
  const boostEv = v.enablePostAeExposureBoost ? v.postAeExposureBoostEv : 0;
  const preLutEv = f * revEv + f * boostEv + a.pushPullEv;

  const wb = kelvinToAcescgGain(BASE_KELVIN + a.wbTemp);
  const tint = tintToAcescgGain(a.tint);
  const ev = 2 ** (a.exposureEv + v.baseExposureOffsetV2 + preLutEv);
  const gain = [wb[0] * tint[0] * ev, wb[1] * tint[1] * ev, wb[2] * tint[2] * ev].map(Math.fround);
  return { gain, preLutEv, grainDriver: f * revEv + a.pushPullEv };
}

/** `gains` applied to the image. */
export function prepare(inp: RenderInput) {
  const { gain, preLutEv, grainDriver } = gains(inp);
  let img = inp.intermediate;
  if (gain.some((g) => Math.abs(g - 1) > 1e-8)) {
    const g = makeImg(img.width, img.height);
    for (let i = 0; i < g.data.length; i++) g.data[i] = img.data[i] * gain[i % 3];
    img = g;
  }
  return { gained: img, preLutEv, grainDriver };
}

/** Undo the pre-LUT shifts (so they change character, not brightness) and clip. In place. */
export function finish(disp: Img, preLutEv: number): Img {
  const post = 2 ** -preLutEv;
  for (let i = 0; i < disp.data.length; i++) {
    let x = disp.data[i];
    if (Math.abs(post - 1) > 1e-8) x = srgbOetf(Math.min(1, Math.max(0, srgbEotf(x) * post)));
    disp.data[i] = x < 0 ? 0 : x > 1 ? 1 : x;
  }
  return disp;
}

export function render(inp: RenderInput): Img {
  const { vibe: v } = inp;
  const scale = spatialScale(inp.intermediate);
  const { gained, preLutEv, grainDriver } = prepare(inp);
  let img = gained;
  const useLut = v.enableLut && !!v.lut && !!inp.lut;

  // Linear, before the LUT: vignette -> bloom -> CNR (CNR only with a LUT).
  if (v.enableVignette && v.vignetteStrengthPct > 0)
    img = applyVignette(img, Math.min(1, pct(v.vignetteStrengthPct)), vignetteColorPctToShift(v.vignetteColorPct), vignetteCurveToPower(v.vignetteCurve));
  if (v.enableBloom && v.bloomStrengthPct > 0)
    img = applyBloom(img, pct(v.bloomStrengthPct), stopsAboveMidGreyToAcescct(v.bloomThresholdStops));
  if (useLut && v.enableCnr && (v.cnrAmountPct > 0 || v.cnrDespikePct > 0))
    img = reduceColorNoise(img, v.cnrAmountPct > 0 ? cnrPctToSigma(v.cnrAmountPct) : 0, cnrDespikeThresholds(v.cnrDespikePct, v.cnrDespikeBiasPct));

  // The look: ACEScct -> LUT, or the profile tone curve in ProPhoto without one.
  const n = img.width * img.height;
  let disp = makeImg(img.width, img.height);
  if (useLut) {
    const apply = inp.lutInterpolation === 'trilinear' ? lutTrilinear : lutTetrahedral;
    const rgb: [number, number, number] = [0, 0, 0];
    for (let i = 0; i < n; i++) {
      for (let c = 0; c < 3; c++) rgb[c] = acescctEncode(Math.max(img.data[i * 3 + c], 1e-10));
      apply(inp.lut!, rgb, disp.data, i * 3);
    }
  } else {
    const m = ACESCG_TO_PROPHOTO, k = PROPHOTO_TO_LINSRGB;
    for (let i = 0; i < n; i++) {
      const r = img.data[i * 3], g = img.data[i * 3 + 1], b = img.data[i * 3 + 2];
      const clip = (x: number) => (x < 0 ? 0 : x > 1 ? 1 : x);
      const pr = applyToneCurve(clip(r * m[0] + g * m[3] + b * m[6]));
      const pg = applyToneCurve(clip(r * m[1] + g * m[4] + b * m[7]));
      const pb = applyToneCurve(clip(r * m[2] + g * m[5] + b * m[8]));
      disp.data[i * 3] = srgbOetf(clip(pr * k[0] + pg * k[3] + pb * k[6]));
      disp.data[i * 3 + 1] = srgbOetf(clip(pr * k[1] + pg * k[4] + pb * k[7]));
      disp.data[i * 3 + 2] = srgbOetf(clip(pr * k[2] + pg * k[5] + pb * k[8]));
    }
  }

  // Display-referred: CA -> edge softness -> softness -> grain -> sharpen.
  if (v.enableChromaticAberration && v.caPixels > 0)
    disp = applyChromaticAberration(disp, caPixelsToScale(v.caPixels * scale, Math.max(disp.width, disp.height)));
  if (v.enableEdgeSoftness && v.edgeSoftnessStrengthPct > 0 && v.edgeSoftnessSigma > 0)
    disp = applyEdgeSoftness(disp, v.edgeSoftnessSigma * scale, pct(v.edgeSoftnessStrengthPct), pct(v.edgeSoftnessStartPct));
  if (v.enableSoftness && v.softnessSigma > 0) disp = applySoftness(disp, v.softnessSigma * scale);
  if (v.enableGrain && v.grainStrengthPct > 0 && inp.grainLayer)
    disp = applyGrain(disp, inp.grainLayer, pct(v.grainStrengthPct), grainHighlightBias(grainDriver));
  if (v.enableSharpen && v.sharpenStrengthPct > 0) disp = applySharpen(disp, pct(v.sharpenStrengthPct), v.sharpenRadius * scale);

  return finish(disp, preLutEv);
}

/** GPU path (LUT vibes): the same chain on WebGPU. Without a LUT, falls back to the CPU render. */
export async function renderGpu(inp: RenderInput, gpu: GpuRenderer): Promise<Img> {
  const { vibe: v } = inp;
  if (!(v.enableLut && v.lut && inp.lut)) return render(inp);
  const { gained, preLutEv, grainDriver } = prepare(inp);
  gpu.setLut(inp.lut);
  const disp = await gpu.renderLut(gained, v, spatialScale(inp.intermediate), inp.grainLayer ?? null, grainDriver);
  return finish(disp, preLutEv);
}

/**
 * On-screen preview: render on the GPU and keep the result there for `gpu.present(frame, target,
 * preLutEv)`. Vibes without a LUT render on the CPU and are uploaded (already finished, so preLutEv
 * is 0). Call `gpu.release()` once the frame has been presented.
 */
export function renderGpuFrame(inp: RenderInput, gpu: GpuRenderer): { frame: Frame; preLutEv: number } {
  const { vibe: v } = inp;
  if (!(v.enableLut && v.lut && inp.lut)) return { frame: gpu.upload(render(inp)), preLutEv: 0 };
  const { gained, preLutEv, grainDriver } = prepare(inp);
  gpu.setLut(inp.lut);
  return { frame: gpu.renderLutFrame(gained, v, spatialScale(inp.intermediate), inp.grainLayer ?? null, grainDriver), preLutEv };
}
