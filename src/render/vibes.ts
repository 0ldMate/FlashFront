// Vibe (film recipe) settings and presets. Port of LoFi Logic's core/config.py (GPL-3.0).

export type VibeConfig = {
  enableHalation: boolean; enableChromaticAberration: boolean; enableSoftness: boolean;
  enableEdgeSoftness: boolean; enableGrain: boolean; enableSharpen: boolean; enableCnr: boolean;
  enableLut: boolean; enableVignette: boolean; enableBloom: boolean;
  halationThresholdStops: number; halationBlurRadius: number; halationStrengthPct: number; halationWarmthPct: number;
  caPixels: number; softnessSigma: number;
  edgeSoftnessStrengthPct: number; edgeSoftnessSigma: number; edgeSoftnessStartPct: number;
  grainStrengthPct: number; sharpenStrengthPct: number; sharpenRadius: number;
  cnrAmountPct: number; cnrDespikePct: number; cnrDespikeBiasPct: number;
  vignetteStrengthPct: number; vignetteColorPct: number; vignetteCurve: number;
  bloomStrengthPct: number; bloomThresholdStops: number;
  enableReverseAutoexposure: boolean; reverseAutoexposureTRef: number;
  enablePostAeExposureBoost: boolean; postAeExposureBoostEv: number; reverseAeStrength: number;
  baseExposureOffsetV2: number;
  /** '' for none, or a LUT id such as 'disposable'. */
  lut: string;
};

export type ImageAdjustments = { exposureEv: number; wbTemp: number; tint: number; pushPullEv: number };
export const defaultAdjustments = (): ImageAdjustments => ({ exposureEv: 0, wbTemp: 0, tint: 0, pushPullEv: 0 });

export const defaultVibe = (): VibeConfig => ({
  enableHalation: true, enableChromaticAberration: true, enableSoftness: true, enableEdgeSoftness: false,
  enableGrain: true, enableSharpen: true, enableCnr: true, enableLut: true, enableVignette: true, enableBloom: true,
  halationThresholdStops: 4.5, halationBlurRadius: 8, halationStrengthPct: 75, halationWarmthPct: 120,
  caPixels: 5, softnessSigma: 0.5,
  edgeSoftnessStrengthPct: 60, edgeSoftnessSigma: 3, edgeSoftnessStartPct: 40,
  grainStrengthPct: 50, sharpenStrengthPct: 50, sharpenRadius: 1,
  cnrAmountPct: 20, cnrDespikePct: 60, cnrDespikeBiasPct: 75,
  vignetteStrengthPct: 50, vignetteColorPct: 25, vignetteCurve: 0,
  bloomStrengthPct: 30, bloomThresholdStops: 3,
  enableReverseAutoexposure: false, reverseAutoexposureTRef: 1e-3,
  enablePostAeExposureBoost: false, postAeExposureBoostEv: 2, reverseAeStrength: 0.3,
  baseExposureOffsetV2: 2,
  lut: '',
});

type Preset = { name: string; enableCa: boolean; caPixels: number; softness: number; sharpnessPct: number; sharpenRadius: number; grainPct: number; vignettePct: number; vignetteCurve: number; bloomPct: number; lut: string; baseExposureOffsetV2?: number };

export const VIBE_PRESETS: Record<string, Preset> = {
  disposable: { name: 'Disposable', enableCa: true, caPixels: 8, softness: 0.5, sharpnessPct: 200, sharpenRadius: 0.5, grainPct: 120, vignettePct: 10, vignetteCurve: 66, bloomPct: 15, lut: 'disposable' },
  point_shoot: { name: 'Point & Shoot', enableCa: true, caPixels: 2, softness: 0.3, sharpnessPct: 50, sharpenRadius: 1, grainPct: 80, vignettePct: 10, vignetteCurve: 0, bloomPct: 10, lut: 'point_shoot' },
  rangefinder: { name: 'Rangefinder', enableCa: false, caPixels: 0, softness: 0.1, sharpnessPct: 80, sharpenRadius: 1, grainPct: 50, vignettePct: 5, vignetteCurve: 0, bloomPct: 5, lut: 'rangefinder' },
  monochrome: { name: 'Monochrome', enableCa: false, caPixels: 0, softness: 0.1, sharpnessPct: 80, sharpenRadius: 1, grainPct: 150, vignettePct: 20, vignetteCurve: 0, bloomPct: 5, lut: 'monochrome' },
  flashback_classic_v1: { name: 'Classic V1', enableCa: true, caPixels: 5, softness: 0.3, sharpnessPct: 80, sharpenRadius: 0.5, grainPct: 200, vignettePct: 10, vignetteCurve: 66, bloomPct: 3, lut: 'flashback_classic_v1', baseExposureOffsetV2: 0 },
};

/** Not a film look: the photo with no LUT, grain or other effects, where only the sliders apply. */
export const ORIGINAL_ID = 'original';

/** Everything the user can pick, in display order. */
export const LOOKS: { id: string; name: string }[] = [
  { id: ORIGINAL_ID, name: 'Original' },
  ...Object.entries(VIBE_PRESETS).map(([id, p]) => ({ id, name: p.name })),
];

/** LUT ids -> file names under assets/luts. */
export const FACTORY_LUTS: Record<string, string> = {
  disposable: 'disposable.cube',
  disposable_v1: 'disposable_V1.cube',
  flashback_classic_v1: 'V1.cube',
  point_shoot: 'pointandshoot.cube',
  rangefinder: 'rangefinder.cube',
  monochrome: 'monochrome.cube',
};

export function vibeFor(id: keyof typeof VIBE_PRESETS): VibeConfig {
  const p = VIBE_PRESETS[id];
  return {
    ...defaultVibe(),
    enableChromaticAberration: p.enableCa, caPixels: p.caPixels, softnessSigma: p.softness,
    sharpenStrengthPct: p.sharpnessPct, sharpenRadius: p.sharpenRadius, grainStrengthPct: p.grainPct,
    vignetteStrengthPct: p.vignettePct, vignetteCurve: p.vignetteCurve, bloomStrengthPct: p.bloomPct,
    lut: p.lut, baseExposureOffsetV2: p.baseExposureOffsetV2 ?? 2,
  };
}

// ---- unit conversions ----
export const pct = (v: number) => v / 100;
export const vignetteCurveToPower = (c: number) => 2 ** (-c / 50);
export const vignetteColorPctToShift = (p: number) => pct(p) * 0.2;
export const cnrPctToSigma = (p: number) => pct(p) * 20;
export function cnrDespikeThresholds(amountPct: number, biasPct: number): [number, number] {
  const amt = pct(amountPct);
  if (amt <= 0) return [0, 0];
  const green = 40 - amt * (40 - 4);
  const bias = Math.min(0.999, Math.max(0, pct(biasPct)));
  return [green, green / (1 - bias)];
}
export const caPixelsToScale = (px: number, longEdge: number) => (longEdge <= 0 ? 0 : px / (longEdge / 2));

export const GRAIN_HIGHLIGHT_BIAS = 0.3;
export const PUSH_PULL_RANGE_EV = 2;
export function grainHighlightBias(driver: number): number {
  if (!driver) return GRAIN_HIGHLIGHT_BIAS;
  const frac = Math.min(Math.abs(driver) / PUSH_PULL_RANGE_EV, 1);
  const target = driver < 0 ? 1 : 0;
  return GRAIN_HIGHLIGHT_BIAS + (target - GRAIN_HIGHLIGHT_BIAS) * frac;
}
